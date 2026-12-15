import assert from 'node:assert/strict'
import { test } from 'node:test'
import { detectMediaType } from '../lib/image-probe.js'

function bytesOf(hex) {
  return new Uint8Array(hex.match(/../g).map((pair) => parseInt(pair, 16)))
}

test('detects png by its 8-byte signature', () => {
  const png = bytesOf('89504e470d0a1a0a0000000d49484452')
  assert.equal(detectMediaType(png), 'image/png')
})

test('rejects a truncated png signature', () => {
  assert.equal(detectMediaType(bytesOf('89504e470d')), undefined)
})

test('detects jpeg by its SOI marker', () => {
  const jpeg = bytesOf('ffd8ffe000104a464946000101')
  assert.equal(detectMediaType(jpeg), 'image/jpeg')
})

test('detects gif87a and gif89a', () => {
  assert.equal(detectMediaType(new TextEncoder().encode('GIF87a....')), 'image/gif')
  assert.equal(detectMediaType(new TextEncoder().encode('GIF89a....')), 'image/gif')
})

test('detects webp by the RIFF/WEBP header', () => {
  const webp = new Uint8Array([...new TextEncoder().encode('RIFF'), 0, 0, 0, 0, ...new TextEncoder().encode('WEBPVP8 ')])
  assert.equal(detectMediaType(webp), 'image/webp')
})

test('returns undefined for unknown or too-short input', () => {
  assert.equal(detectMediaType(new TextEncoder().encode('hello')), undefined)
  assert.equal(detectMediaType(new Uint8Array(0)), undefined)
  assert.equal(detectMediaType(new Uint8Array(3)), undefined)
  assert.equal(detectMediaType('not-bytes'), undefined)
})
