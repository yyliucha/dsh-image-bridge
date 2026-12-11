/**
 * Host half of image passthrough with per-message image binding.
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
 * Models that really read images (image modality present, e.g. vision
 * subagents) are untouched and still receive real image content.
 *
 * The image file still lands in the attachment store, so a follow-up vision
 * subagent can read it by the path written in the placeholder.
 *
 * @module @jacksun1994/dsh-image-bridge
 */

import { rewriteMessages } from './lib/rewrite-images.js'

/** Loader-facing plugin name (also the bundle row id). */
export const name = 'image-bridge'

/**
 * Wrap `llm.resolveModelInfo` and `llm.streamWithRegistration`.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 */
export function apply(ctx) {
  ctx.inject(['llm'], (scope) => {
    const llm = scope.get('llm')
    if (!llm || typeof llm !== 'object') {
      ctx.logger?.warn?.('image-bridge: llm service is unavailable; image bridge is inactive')
      return
    }

    // ---- 1. Text-only models report no image modality, so a prompt that
    // carries an image is admitted (existing bridge behavior). ----
    const originalResolve = llm.resolveModelInfo
    if (typeof originalResolve !== 'function') {
      ctx.logger?.warn?.('image-bridge: llm.resolveModelInfo is unavailable; image prompts will be rejected')
    } else {
      const patchedResolve = async function resolveModelInfo(provider, model, signal) {
        const info = await originalResolve.call(this, provider, model, signal)
        if (info !== undefined && info !== null && Array.isArray(info.inputModalities) && !info.inputModalities.includes('image')) {
          return { ...info, inputModalities: undefined }
        }
        return info
      }
      llm.resolveModelInfo = patchedResolve
      ctx.effect(() => {
        ctx.logger?.info?.('image-bridge: text-only models now accept image attachments')
        return () => {
          if (llm.resolveModelInfo === patchedResolve) llm.resolveModelInfo = originalResolve
        }
      }, 'image-bridge: restore resolveModelInfo')
    }

    // ---- 2. Upgrade the text-only image placeholder before the request is
    // built. Every model call flows through `streamWithRegistration`, so
    // patching it covers both plain and prepared (dispatch) paths. ----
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

    const patchedStream = async function* streamWithRegistration(options, prepared) {
      let rewritten = options
      try {
        const messages = options?.messages
        const hasImage = Array.isArray(messages) && messages.some((message) =>
          Array.isArray(message?.content) && message.content.some((block) => block?.type === 'image'))
        if (hasImage && !(await supportsImage(this, options.provider, options.model))) {
          const next = rewriteMessages(messages, resolvePath)
          if (next !== null) rewritten = { ...options, messages: next }
        }
      } catch (error) {
        ctx.logger?.warn?.('image-bridge: placeholder upgrade failed; using the DSH default placeholder', error)
      }
      yield* originalStream.call(this, rewritten, prepared)
    }
    llm.streamWithRegistration = patchedStream
    ctx.effect(() => {
      ctx.logger?.info?.('image-bridge: image placeholders now carry full sha256, local path and per-message ordinal')
      return () => {
        if (llm.streamWithRegistration === patchedStream) llm.streamWithRegistration = originalStream
      }
    }, 'image-bridge: restore streamWithRegistration')
  })
}
