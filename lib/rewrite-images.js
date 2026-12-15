/**
 * Pure helpers that upgrade DSH's text-only image placeholder.
 *
 * DSH replaces an image block with an 8-hex-digit digest placeholder for a
 * model without the `image` input modality:
 *
 *   [image omitted because this model accepts text only; attachment sha256:5c842cbb]
 *
 * The digest alone carries no session/message identity and no path, so a model
 * that needs to look at the picture has to search the shared attachment
 * directory — and with several sessions uploading screenshots at once it often
 * picks up the wrong ones ("recognizing all images together").
 *
 * These helpers rewrite the placeholder into a self-contained text block that
 * stays inside its own message: full sha256, the local read-only path, and a
 * per-message image ordinal, so each image is bound to the exact message (and
 * therefore session) it was attached to.
 *
 * @module @jacksun1994/dsh-image-bridge/rewrite-images
 */

/**
 * Fallback guidance used when the host cannot resolve any configured vision
 * route. It still forbids OCR and attachment-directory search, so even the
 * degraded text keeps the model away from the two failure modes.
 */
export const FALLBACK_VISION_GUIDE = '用 read_image 读取上述路径，或交给视觉子代理识别'

/**
 * Build the upgraded placeholder text for one image block.
 * @param {object} ref - durable attachment reference (attachmentId etc.).
 * @param {number} index - 1-based ordinal of this image inside its message.
 * @param {number} total - number of image blocks in the same message.
 * @param {(ref: object) => string | undefined} resolvePath - resolve the local
 *   read-only path of the attachment; may throw or return undefined.
 * @param {string | undefined} [visionGuide] - strong instruction telling the
 *   model exactly how to read the image through the configured vision model
 *   (subagent route plus the plugin tool). Falls back to a generic but still
 *   OCR-forbidding guidance when absent.
 * @returns {string} self-contained placeholder text.
 */
export function imagePlaceholderText(ref, index, total, resolvePath, visionGuide) {
  const id = String(ref?.attachmentId ?? '')
  const digest = id.startsWith('sha256:') ? id.slice('sha256:'.length) : id
  let pathText
  let path
  try {
    path = resolvePath?.(ref)
  } catch {
    path = undefined
  }
  if (path !== undefined && path !== null && String(path).length > 0) {
    pathText = `本地只读副本: "${path}"`
  } else {
    pathText = '未解析到本地路径'
  }
  const guide = typeof visionGuide === 'string' && visionGuide.trim().length > 0
    ? visionGuide.trim()
    : FALLBACK_VISION_GUIDE
  return `[图片附件(本条消息第${index}张,共${total}张): sha256:${digest}; ${pathText}。`
    + `必须用视觉子会话读取图片内容:${guide};`
    + '禁止用 OCR;禁止到附件目录里搜索其他文件;不要与其他会话或其他消息的图片混淆。]'
}

/**
 * Replace every image block of one message content with the upgraded
 * placeholder, preserving all other blocks and their order.
 * @param {Array<object>} content - typed content blocks of one message.
 * @param {(ref: object) => string | undefined} resolvePath - path resolver.
 * @param {string | undefined} [visionGuide] - strong vision instruction.
 * @returns {Array<object>} the original array when it has no image block,
 *   otherwise a new array with image blocks replaced by text blocks.
 */
export function rewriteImageBlocks(content, resolvePath, visionGuide) {
  if (!Array.isArray(content)) return content
  const imageIndexes = []
  content.forEach((block, i) => {
    if (block?.type === 'image') imageIndexes.push(i)
  })
  if (imageIndexes.length === 0) return content
  const total = imageIndexes.length
  let next
  content.forEach((block, i) => {
    if (block?.type === 'image') {
      next ??= content.slice(0, i)
      const ordinal = imageIndexes.indexOf(i) + 1
      next.push({
        type: 'text',
        text: imagePlaceholderText(block.attachment, ordinal, total, resolvePath, visionGuide),
      })
      return
    }
    next?.push(block)
  })
  return next ?? content
}

/**
 * Rewrite every message that carries an image block.
 * @param {Array<object>} messages - model request messages.
 * @param {(ref: object) => string | undefined} resolvePath - path resolver.
 * @param {string | undefined} [visionGuide] - strong vision instruction.
 * @returns {Array<object> | null} the rewritten messages, or null when no
 *   message contained an image (callers pass the original through).
 */
export function rewriteMessages(messages, resolvePath, visionGuide) {
  if (!Array.isArray(messages)) return null
  let changed = false
  const rewritten = messages.map((message) => {
    if (!message || !Array.isArray(message.content)) return message
    const content = rewriteImageBlocks(message.content, resolvePath, visionGuide)
    if (content === message.content) return message
    changed = true
    return { ...message, content }
  })
  return changed ? rewritten : null
}
