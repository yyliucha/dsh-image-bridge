/**
 * Vision whitelist helpers: restore the image input modality that DSH's
 * built-in model catalog declares for a model, but the official `/models`
 * listing silently drops when it omits the `input_modalities` field.
 *
 * Background (verified against DSH NEXT 2.0.24-next):
 *
 * - The built-in DeepSeek catalog declares `deepseek-flash` with
 *   `inputModalities: ['text', 'image']` (`dsh-llm-deepseek` models.ts).
 * - The official listing decoder defaults a missing `input_modalities` to
 *   `['text']` (`listing.ts`), and listing facts REPLACE the built-in entry
 *   (`listed-catalog.ts`), so `deepseek-flash` runs as text-only.
 * - `read_image` then refuses with `IMAGE_UNSUPPORTED_MODEL` (DSH 0.2.x,
 *   renamed to `MODEL_DOES_NOT_SUPPORT_IMAGES` in DSH 0.3.x) because its
 *   route gate requires the resolved model to declare `image` input.
 *
 * These pure helpers decide which routes get their image modality restored
 * and perform the small data transformations the host patch needs.
 *
 * @module @jacksun1994/dsh-image-bridge/vision-whitelist
 */

/**
 * Suffix appended to a whitelisted model's description so that capability
 * listings which render only id/name/description expose the image input the
 * plugin restores. Kept stable: presence check keeps re-claims idempotent.
 */
export const VISION_DESC_TAG = '支持图像输入(视觉模型)'

/**
 * Normalize a configured whitelist: strings only, trimmed, empties dropped.
 * Entries are `model` ids, optionally scoped as `provider/model`.
 * @param {unknown} entries - the configured array or anything else.
 * @returns {string[]} normalized entries.
 */
export function normalizeWhitelist(entries) {
  if (!Array.isArray(entries)) return []
  return entries
    .filter((entry) => typeof entry === 'string' && entry.trim().length > 0)
    .map((entry) => entry.trim())
}

/**
 * Whether the given route is whitelisted for vision restoration.
 * @param {string[]} whitelist - normalized entries.
 * @param {string | undefined} provider - provider id.
 * @param {string | undefined} model - model id.
 * @returns {boolean} true when `model` or `provider/model` is listed.
 */
export function isVisionWhitelisted(whitelist, provider, model) {
  const id = String(model ?? '')
  const prov = String(provider ?? '')
  if (id.length === 0) return false
  return whitelist.includes(id) || whitelist.includes(`${prov}/${id}`)
}

/**
 * True when the model info explicitly declares text-only input; `undefined`
 * means unknown and is deliberately left alone.
 * @param {object | undefined | null} info - resolved model info.
 * @returns {boolean} the route explicitly excludes image input.
 */
export function declaresTextOnly(info) {
  return Array.isArray(info?.inputModalities) && !info.inputModalities.includes('image')
}

/**
 * Copy of a model info that claims image input. Used for whitelisted routes.
 * Besides the modality list, the copy appends a short vision tag to the model
 * description so model-facing listings that render only id/name/description
 * (such as the `list_subagent_models` tool output) visibly expose the image
 * capability the main model cannot otherwise discover.
 * @template T
 * @param {T} info - resolved model info.
 * @returns {T} the same info when absent, otherwise a copy claiming image.
 */
export function withVisionClaim(info) {
  if (info === undefined || info === null) return info
  const next = { ...info }
  const mods = Array.isArray(info.inputModalities) ? info.inputModalities : ['text']
  if (!mods.includes('image')) next.inputModalities = [...mods, 'image']
  const description = typeof info.description === 'string' && info.description.length > 0
    ? info.description
    : ''
  if (!description.includes(VISION_DESC_TAG)) {
    next.description = description.length > 0
      ? `${description} ${VISION_DESC_TAG}`
      : VISION_DESC_TAG
  }
  return next
}

/**
 * Claim image input on one catalog entry when it names the given model.
 * @template T
 * @param {T} entry - one `connection.models` entry.
 * @param {string} modelId - the model id to claim for.
 * @returns {T} the original entry when unrelated or already image-capable,
 *   otherwise a copy with `image` added to its inputModalities.
 */
export function claimImageOnEntry(entry, modelId) {
  if (entry === null || entry === undefined || entry.id !== modelId) return entry
  const mods = Array.isArray(entry.inputModalities) ? entry.inputModalities : ['text']
  if (mods.includes('image')) return entry
  return { ...entry, inputModalities: [...mods, 'image'] }
}

/**
 * Replace a models array with entries claiming image input for one model.
 * The original array is never mutated; unchanged arrays are returned as-is.
 * @param {Array<object> | undefined} models - `connection.models`.
 * @param {string} modelId - the model id to claim for.
 * @returns the original array when nothing changed, otherwise a new array.
 */
export function claimImageOnModels(models, modelId) {
  if (!Array.isArray(models)) return models
  let changed = false
  const next = models.map((entry) => {
    const claimed = claimImageOnEntry(entry, modelId)
    if (claimed !== entry) changed = true
    return claimed
  })
  return changed ? next : models
}
