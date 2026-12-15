/**
 * Minimal image media-type detection from magic bytes, used by the
 * `vision_read_image` tool to hand a local image file back to the attachment
 * service (`saveImage`), which performs the authoritative decode and
 * dimension probe itself.
 *
 * Only the four raster types the DSH attachment vocabulary accepts are
 * recognized: PNG, JPEG, GIF, WebP.
 *
 * @module @jacksun1994/dsh-image-bridge/image-probe
 */

/** ASCII bytes of one string, for header comparison. */
function ascii(text) {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff
  return out
}

/** Whether `data` starts with the given ASCII signature. */
function hasSignature(data, text, offset = 0) {
  const sig = ascii(text)
  if (data.length < offset + sig.length) return false
  for (let i = 0; i < sig.length; i += 1) {
    if (data[offset + i] !== sig[i]) return false
  }
  return true
}

/**
 * Detect the image media type from the file header.
 * @param {Uint8Array} data - the complete encoded image bytes.
 * @returns {'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | undefined}
 *   the detected media type, or undefined when the header is unrecognized.
 */
export function detectMediaType(data) {
  if (!(data instanceof Uint8Array) || data.length < 4) return undefined
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    return data.length >= 8 && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a
      ? 'image/png'
      : undefined
  }
  // JPEG: FF D8
  if (data[0] === 0xff && data[1] === 0xd8) return 'image/jpeg'
  // GIF87a / GIF89a
  if (hasSignature(data, 'GIF87a') || hasSignature(data, 'GIF89a')) return 'image/gif'
  // WebP: "RIFF" + size + "WEBP"
  if (data.length >= 12 && hasSignature(data, 'RIFF') && hasSignature(data, 'WEBP', 8)) return 'image/webp'
  return undefined
}
