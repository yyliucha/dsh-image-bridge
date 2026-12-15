import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildVisionMessages,
  collectVisionText,
  DEFAULT_VISION_PROMPT,
  readVisionImage,
} from '../lib/vision-read.js'

test('buildVisionMessages places the image and the task in one user message', () => {
  const ref = { attachmentId: 'sha256:' + 'a'.repeat(64) }
  const messages = buildVisionMessages(ref, '整理文字')
  assert.equal(messages.length, 1)
  assert.equal(messages[0].role, 'user')
  assert.deepEqual(messages[0].content[0], { type: 'image', attachment: ref })
  assert.deepEqual(messages[0].content[1], { type: 'text', text: '整理文字' })
})

test('collectVisionText joins text deltas in order', async () => {
  const stream = (async function* () {
    yield { type: 'text-delta', index: 0, text: '你好' }
    yield { type: 'text-delta', index: 0, text: '，世界' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
  assert.equal(await collectVisionText(stream), '你好，世界')
})

test('collectVisionText falls back to completed text blocks when no delta arrives', async () => {
  const stream = (async function* () {
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '整块文字' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
  assert.equal(await collectVisionText(stream), '整块文字')
})

test('collectVisionText raises on an error finish', async () => {
  const stream = (async function* () {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: 'rate limited', code: 'RATE_LIMIT' } } }
  })()
  await assert.rejects(() => collectVisionText(stream), /rate limited/)
})

test('readVisionImage runs the full saveImage + vision stream flow', async () => {
  const calls = []
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  const ref = { attachmentId: 'sha256:' + 'b'.repeat(64), mediaType: 'image/png' }
  const services = {
    readFile: async (path) => {
      calls.push(['readFile', path])
      return png
    },
    resolveRoutes: async () => [{ provider: 'deepseek-official', model: 'deepseek-flash' }],
    attachments: {
      saveImage: async (input) => {
        calls.push(['saveImage', input.mediaType])
        return ref
      },
    },
    llm: {
      streamWithRegistration: async function* (options) {
        calls.push(['stream', options.provider, options.model, options.messages, options.signal])
        yield { type: 'text-delta', index: 0, text: '识别结果' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  const result = await readVisionImage(services, { path: 'C:\\img.png' }, {})
  assert.deepEqual(result, { text: '识别结果' })
  assert.equal(calls[0][0], 'readFile')
  assert.equal(calls[1][0], 'saveImage')
  const streamCall = calls[2]
  assert.equal(streamCall[1], 'deepseek-official')
  assert.equal(streamCall[2], 'deepseek-flash')
  assert.equal(streamCall[3][0].content[0].type, 'image')
  assert.equal(streamCall[3][0].content[1].text, DEFAULT_VISION_PROMPT)
})

test('readVisionImage passes the caller prompt through', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  let sentText
  const services = {
    readFile: async () => png,
    resolveRoutes: async () => [{ provider: 'p', model: 'm' }],
    attachments: { saveImage: async () => ({ attachmentId: 'sha256:' + 'c'.repeat(64) }) },
    llm: {
      streamWithRegistration: async function* (options) {
        sentText = options.messages[0].content[1].text
        yield { type: 'text-delta', index: 0, text: 'ok' }
      },
    },
  }
  await readVisionImage(services, { path: 'x.png', prompt: '只描述布局' }, {})
  assert.equal(sentText, '只描述布局')
})

test('readVisionImage rejects missing path, unknown format, and missing services', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  const base = {
    readFile: async () => png,
    resolveRoutes: async () => [{ provider: 'p', model: 'm' }],
    attachments: { saveImage: async () => ({}) },
    llm: { streamWithRegistration: async function* () {} },
  }
  await assert.rejects(() => readVisionImage(base, {}, {}), /path/)
  await assert.rejects(() => readVisionImage({ ...base, readFile: async () => new TextEncoder().encode('nope') }, { path: 'x.bin' }, {}), /无法识别的图片格式/)
  await assert.rejects(() => readVisionImage({ ...base, attachments: undefined }, { path: 'x.png' }, {}), /附件服务不可用/)
  await assert.rejects(() => readVisionImage({ ...base, resolveRoutes: async () => [] }, { path: 'x.png' }, {}), /未找到可用的视觉模型/)
})
