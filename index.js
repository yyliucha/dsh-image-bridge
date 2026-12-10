/**
 * Host half of image passthrough.
 *
 * DSH refuses a prompt that carries an image when the selected model does not
 * declare the `image` input modality (`SessionController.prompt` throws
 * `session/attachment-invalid` with reason `MODEL_DOES_NOT_SUPPORT_IMAGES`
 * before the attachment is even admitted). That check keys off
 * `llm.resolveModelInfo(provider, model)` and skips models whose
 * `inputModalities` is absent — while the request builder already degrades
 * image parts to a text placeholder (`[image omitted because this model
 * accepts text only; attachment sha256:…]`).
 *
 * This plugin narrows the reported modalities of text-only models to
 * `undefined` so the prompt is accepted and the existing degradation applies.
 * Models that really read images (image modality present) are untouched.
 *
 * The image file still lands in the attachment store, so a follow-up vision
 * subagent can read it by its sha256 digest — see scripts/find-attachment.mjs.
 *
 * @module @jacksun1994/dsh-image-passthrough
 */

/** Loader-facing plugin name (also the bundle row id). */
export const name = 'image-passthrough'

/**
 * Wrap `llm.resolveModelInfo` so text-only models report no image modality.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 */
export function apply(ctx) {
  ctx.inject(['llm'], (scope) => {
    const llm = scope.get('llm')
    const original = llm?.resolveModelInfo
    if (typeof original !== 'function') {
      ctx.logger?.warn?.('image-passthrough: llm.resolveModelInfo is unavailable; image passthrough is inactive')
      return
    }
    const patched = async function resolveModelInfo(provider, model, signal) {
      const info = await original.call(this, provider, model, signal)
      if (info !== undefined && info !== null && Array.isArray(info.inputModalities) && !info.inputModalities.includes('image')) {
        return { ...info, inputModalities: undefined }
      }
      return info
    }
    llm.resolveModelInfo = patched
    ctx.effect(() => {
      ctx.logger?.info?.('image-passthrough: text-only models now accept image attachments (degraded to a text placeholder)')
      return () => {
        if (llm.resolveModelInfo === patched) llm.resolveModelInfo = original
      }
    }, 'image-passthrough: restore resolveModelInfo')
  })
}
