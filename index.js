/**
 * Host half of image passthrough with per-message image binding, plus a
 * vision whitelist that restores image input for models whose capability the
 * official model listing silently drops.
 *
 * DSH refuses a prompt that carries an image when the selected model does not
 * declare the `image` input modality (`SessionController.prompt` throws
 * `session/attachment-invalid` with reason `MODEL_DOES_NOT_SUPPORT_IMAGES`
 * before the attachment is even admitted). The request builder already
 * degrades image parts to a text placeholder, but that placeholder carries
 * only an 8-hex-digit sha256 prefix — no path, no session/message identity:
 *
 *   [image omitted because this model accepts text only; attachment sha256:5c842cbb]
 *
 * With several sessions uploading screenshots into the shared attachment
 * store, a model that needs to look at a picture has to search the shared
 * directory and easily picks up images from other sessions or other turns
 * ("recognizing all images together").
 *
 * This plugin therefore:
 * 1. narrows the reported modalities of text-only models to `undefined` so
 *    the prompt is accepted (the existing bridge behavior), and
 * 2. upgrades the text-only placeholder into a self-contained text block that
 *    stays inside its own message: full sha256, the local read-only path, and
 *    a per-message ordinal. Each image is thereby bound to the exact message
 *    (and session) it was attached to, and the model reads the given path
 *    instead of searching the attachment directory.
 *
 * Vision whitelist (0.3.0+):
 *
 * DSH's built-in DeepSeek catalog declares `deepseek-flash` with
 * `inputModalities: ['text', 'image']`, but the official `GET /models`
 * listing omits `input_modalities` and the listing decoder then defaults it
 * to `['text']`, REPLACING the built-in entry. The model runs as text-only:
 * its images are degraded and `read_image` refuses every call with
 * `IMAGE_UNSUPPORTED_MODEL` (DSH 0.2.x) / `MODEL_DOES_NOT_SUPPORT_IMAGES`
 * (DSH 0.3.x; the error code was renamed, the gate is unchanged). For each
 * whitelisted model id this plugin
 * restores the `image` modality end to end:
 *
 * - `llm.resolveModelInfo` reports `['text', 'image']`, which admits image
 *   prompts and unlocks the `read_image` route gate;
 * - the placeholder rewrite is skipped, so image blocks reach the adapter;
 * - the DeepSeek adapter's `prepareCall` result is patched so the runtime
 *   request projection keeps the image blocks (instead of substituting the
 *   default digest-only placeholder), and its `request` receives a
 *   `connection.models` entry claiming image input so `prepareImages` encodes
 *   them instead of throwing `UNSUPPORTED_CONTENT`.
 *
 * Prepared-call timing (0.3.1): in DSH 2.0.24+ the agent loop resolves
 * `llm.prepareCall` BEFORE the request stream runs, so the prepared snapshot
 * may carry the text-only model info captured before this plugin's lazy
 * adapter patch took effect. The runtime projection reads that snapshot's
 * `modelInfo`; `streamWithRegistration` therefore corrects it for whitelisted
 * routes, so image blocks survive on the prepared path too.
 *
 * Models outside the whitelist keep the existing text-only bridge behavior,
 * and models that already declare image input are never touched.
 *
 * @module @jacksun1994/dsh-image-bridge
 */

import z from '@deepseek-ai/schemastery'
import { rewriteMessages } from './lib/rewrite-images.js'
import {
  claimImageOnModels,
  declaresTextOnly,
  isVisionWhitelisted,
  normalizeWhitelist,
  withVisionClaim,
} from './lib/vision-whitelist.js'

/** Loader-facing plugin name (also the bundle row id). */
export const name = 'image-bridge'

/** Configuration: model ids (or `provider/model`) whose image input is restored. */
export const Config = z.object({
  visionModels: z.array(z.string()).default(['deepseek-flash']),
})

/**
 * Wrap `llm.resolveModelInfo` and `llm.streamWithRegistration`, and patch the
 * DeepSeek adapter lazily for whitelisted vision routes.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {import('@deepseek-ai/schemastery').Infer<typeof Config>} config - plugin configuration.
 */
export function apply(ctx, config) {
  const whitelist = normalizeWhitelist(config?.visionModels)

  ctx.inject(['llm'], (scope) => {
    const llm = scope.get('llm')
    if (!llm || typeof llm !== 'object') {
      ctx.logger?.warn?.('image-bridge: llm service is unavailable; image bridge is inactive')
      return
    }

    // ---- 1. Text-only models report no image modality, so a prompt that
    // carries an image is admitted (existing bridge behavior). Whitelisted
    // vision models report image input so `read_image` and image admission
    // both accept them. ----
    const originalResolve = llm.resolveModelInfo
    if (typeof originalResolve !== 'function') {
      ctx.logger?.warn?.('image-bridge: llm.resolveModelInfo is unavailable; image prompts will be rejected')
    } else {
      const patchedResolve = async function resolveModelInfo(provider, model, signal) {
        const info = await originalResolve.call(this, provider, model, signal)
        if (info === undefined || info === null) return info
        if (isVisionWhitelisted(whitelist, provider, model)) {
          // Restore the image modality the built-in catalog declares.
          if (declaresTextOnly(info)) return withVisionClaim(info)
          return info
        }
        // Existing bridge behavior: text-only models read as "unknown", which
        // admits the prompt; the request rewrite below supplies the path.
        if (declaresTextOnly(info)) return { ...info, inputModalities: undefined }
        return info
      }
      llm.resolveModelInfo = patchedResolve
      ctx.effect(() => {
        ctx.logger?.info?.('image-bridge: model modalities patched (vision whitelist: ' + whitelist.join(', ') + ')')
        return () => {
          if (llm.resolveModelInfo === patchedResolve) llm.resolveModelInfo = originalResolve
        }
      }, 'image-bridge: restore resolveModelInfo')
    }

    // ---- 2. Upgrade the text-only image placeholder before the request is
    // built. Every model call flows through `streamWithRegistration`, so
    // patching it covers both plain and prepared (dispatch) paths. Whitelisted
    // vision routes skip the rewrite so real image blocks reach the adapter.
    const originalStream = llm.streamWithRegistration
    if (typeof originalStream !== 'function') {
      ctx.logger?.warn?.('image-bridge: llm.streamWithRegistration is unavailable; placeholder upgrade is inactive')
      return
    }

    // provider/model -> whether the route really accepts image input.
    // `resolveModelInfoFor` is untouched by the patch above, so this reads the
    // adapter's true modalities.
    const supportsImageCache = new Map()
    const supportsImage = async (runtime, provider, model) => {
      const key = `${provider}\u0000${model}`
      if (supportsImageCache.has(key)) return supportsImageCache.get(key)
      const promise = (async () => {
        try {
          if (typeof runtime.resolveModelInfoFor === 'function' && typeof runtime.registration === 'function') {
            const registration = runtime.registration(provider)
            const info = await runtime.resolveModelInfoFor(registration, model)
            return Boolean(info && Array.isArray(info.inputModalities) && info.inputModalities.includes('image'))
          }
        } catch {
          // fall through: treat as text-only-safe -> skip rewrite, DSH default applies
        }
        return true
      })()
      supportsImageCache.set(key, promise)
      return promise
    }

    const resolvePath = (ref) => {
      try {
        const attachments = scope.get('attachments')
        if (attachments && typeof attachments.imageHostPath === 'function') {
          const path = attachments.imageHostPath(ref)
          if (path !== undefined && path !== null) return String(path)
        }
      } catch {
        // no attachments provider mounted: fall back to digest-only text
      }
      return undefined
    }

    // ---- 3. Lazy, idempotent DeepSeek adapter patches for whitelisted
    // vision routes. The runtime request projection reads the model info from
    // `adapter.prepareCall`, and the provider request encoder reads the model
    // entry from `connection.models`; both need the image modality restored
    // or image blocks never reach the API. ----
    const patchedAdapters = new Map() // adapter -> original functions
    const patchAdapterForVision = (runtime, provider, model) => {
      if (!isVisionWhitelisted(whitelist, provider, model)) return
      let registration
      try {
        registration = runtime.registration(provider)
      } catch (error) {
        ctx.logger?.warn?.('image-bridge: no adapter registered for provider "' + provider + '"', error)
        return
      }
      const adapter = registration?.adapter
      if (!adapter || typeof adapter !== 'object' || patchedAdapters.has(adapter)) return
      const originals = {}

      if (typeof adapter.prepareCall === 'function') {
        const originalPrepare = adapter.prepareCall
        originals.prepareCall = originalPrepare
        adapter.prepareCall = async function prepareCall(prepareProvider, prepareModel, signal) {
          const call = await originalPrepare.call(this, prepareProvider, prepareModel, signal)
          try {
            if (isVisionWhitelisted(whitelist, prepareProvider, prepareModel)
              && call && declaresTextOnly(call.model)) {
              return { ...call, model: withVisionClaim(call.model) }
            }
          } catch (error) {
            ctx.logger?.warn?.('image-bridge: adapter.prepareCall vision patch failed', error)
          }
          return call
        }
      }

      if (typeof adapter.request === 'function') {
        const originalRequest = adapter.request
        originals.request = originalRequest
        adapter.request = async function* request(options, connection, signal, activity) {
          let nextConnection = connection
          try {
            if (isVisionWhitelisted(whitelist, options?.provider, options?.model)
              && connection && typeof connection === 'object') {
              const models = claimImageOnModels(connection.models, options.model)
              if (models !== connection.models) nextConnection = { ...connection, models }
            }
          } catch (error) {
            ctx.logger?.warn?.('image-bridge: adapter.request vision patch failed', error)
          }
          yield* originalRequest.call(this, options, nextConnection, signal, activity)
        }
      }

      if (Object.keys(originals).length > 0) patchedAdapters.set(adapter, originals)
    }

    const patchedStream = async function* streamWithRegistration(options, prepared) {
      let rewritten = options
      let nextPrepared = prepared
      try {
        if (isVisionWhitelisted(whitelist, options?.provider, options?.model)) {
          // Whitelisted vision route: keep image blocks, restore the adapter
          // facts so the blocks survive projection and encoding.
          patchAdapterForVision(this, options.provider, options.model)
          // DSH 2.0.24+ (dsh-llm 0.2.2-rc.5): the agent loop prepares the call
          // BEFORE this hook runs, so a prepared snapshot may still carry the
          // text-only modelInfo captured before the adapter was patched. The
          // runtime request projection reads `prepared.modelInfo`; correct
          // that snapshot here instead of letting the image blocks degrade.
          if (prepared && declaresTextOnly(prepared.modelInfo)) {
            nextPrepared = { ...prepared, modelInfo: withVisionClaim(prepared.modelInfo) }
          }
        } else {
          const messages = options?.messages
          const hasImage = Array.isArray(messages) && messages.some((message) =>
            Array.isArray(message?.content) && message.content.some((block) => block?.type === 'image'))
          if (hasImage && !(await supportsImage(this, options.provider, options.model))) {
            const next = rewriteMessages(messages, resolvePath)
            if (next !== null) rewritten = { ...options, messages: next }
          }
        }
      } catch (error) {
        ctx.logger?.warn?.('image-bridge: placeholder upgrade failed; using the DSH default placeholder', error)
      }
      yield* originalStream.call(this, rewritten, nextPrepared)
    }
    llm.streamWithRegistration = patchedStream
    ctx.effect(() => {
      ctx.logger?.info?.('image-bridge: image placeholders now carry full sha256, local path and per-message ordinal; vision whitelist: ' + whitelist.join(', '))
      return () => {
        if (llm.streamWithRegistration === patchedStream) llm.streamWithRegistration = originalStream
        for (const [adapter, originals] of patchedAdapters) {
          if (originals.prepareCall !== undefined && adapter.prepareCall !== originals.prepareCall) adapter.prepareCall = originals.prepareCall
          if (originals.request !== undefined && adapter.request !== originals.request) adapter.request = originals.request
        }
        patchedAdapters.clear()
      }
    }, 'image-bridge: restore streamWithRegistration and adapter patches')
  })
}
