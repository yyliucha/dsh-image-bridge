import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  imagePlaceholderText,
  rewriteImageBlocks,
  rewriteMessages,
} from '../lib/rewrite-images.js'

const ref = {
  attachmentId: 'sha256:5c842cbbaaf990b9e5c0913bcce91732d5e93ec9cef142629f4a62aa4a308cc2',
  mediaType: 'image/png',
  width: 1440,
  height: 960,
  bytes: 141561,
  name: 'image.png',
}

const pathResolver = () => 'C:\\Users\\Administrator\\.dsh\\attachments\\v1\\objects\\5c\\5c842cbb'

test('placeholder carries full sha256, path and ordinal', () => {
  const text = imagePlaceholderText(ref, 1, 1, pathResolver)
  assert.match(text, /sha256:5c842cbbaaf990b9e5c0913bcce91732d5e93ec9cef142629f4a62aa4a308cc2/)
  assert.match(text, /本地只读副本: "C:\\Users\\Administrator/)
  assert.match(text, /第1张,共1张/)
  assert.match(text, /read_image/)
})

test('placeholder without resolver notes the missing path', () => {
  const text = imagePlaceholderText(ref, 2, 3, () => undefined)
  assert.match(text, /第2张,共3张/)
  assert.match(text, /未解析到本地路径/)
})

test('throwing resolver degrades to digest-only text', () => {
  const text = imagePlaceholderText(ref, 1, 1, () => { throw new Error('boom') })
  assert.match(text, /未解析到本地路径/)
})

test('rewriteImageBlocks returns the same array when no image block exists', () => {
  const content = [{ type: 'text', text: 'hello' }]
  assert.equal(rewriteImageBlocks(content, pathResolver), content)
})

test('rewriteImageBlocks numbers multiple images and preserves other blocks', () => {
  const content = [
    { type: 'text', text: '先看这两张' },
    { type: 'image', attachment: ref },
    { type: 'text', text: '中间说明' },
    { type: 'image', attachment: { ...ref, attachmentId: 'sha256:' + 'b'.repeat(64) } },
  ]
  const out = rewriteImageBlocks(content, pathResolver)
  assert.notEqual(out, content)
  assert.equal(out.length, 4)
  assert.equal(out[0].type, 'text')
  assert.equal(out[1].type, 'text')
  assert.match(out[1].text, /第1张,共2张/)
  assert.equal(out[2].type, 'text')
  assert.equal(out[3].type, 'text')
  assert.match(out[3].text, /第2张,共2张/)
  assert.match(out[3].text, /b{64}/)
})

test('rewriteImageBlocks does not mutate the original message', () => {
  const content = [{ type: 'image', attachment: ref }]
  Object.freeze(content)
  Object.freeze(content[0])
  const out = rewriteImageBlocks(content, pathResolver)
  assert.equal(out[0].type, 'text')
  assert.equal(content[0].type, 'image')
})

test('rewriteMessages returns null when no message has an image', () => {
  const messages = [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]
  assert.equal(rewriteMessages(messages, pathResolver), null)
})

test('rewriteMessages rewrites only messages that carry images', () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: '第一问' }] },
    { role: 'user', content: [{ type: 'image', attachment: ref }] },
    { role: 'assistant', content: [{ type: 'text', text: '回答' }] },
  ]
  const out = rewriteMessages(messages, pathResolver)
  assert.notEqual(out, null)
  assert.equal(out[0], messages[0])
  assert.equal(out[1].content[0].type, 'text')
  assert.match(out[1].content[0].text, /第1张,共1张/)
  assert.equal(out[2], messages[2])
})

test('rewriteMessages survives malformed messages', () => {
  const messages = [null, { role: 'user' }, { role: 'user', content: null }]
  assert.equal(rewriteMessages(messages, pathResolver), null)
})
