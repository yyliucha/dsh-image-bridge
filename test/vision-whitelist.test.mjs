import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  claimImageOnEntry,
  claimImageOnModels,
  declaresTextOnly,
  isVisionWhitelisted,
  normalizeWhitelist,
  VISION_DESC_TAG,
  withVisionClaim,
} from '../lib/vision-whitelist.js'

test('normalizeWhitelist keeps trimmed non-empty strings only', () => {
  assert.deepEqual(normalizeWhitelist(['deepseek-flash', '  x ', '', null, 42]), ['deepseek-flash', 'x'])
  assert.deepEqual(normalizeWhitelist(undefined), [])
  assert.deepEqual(normalizeWhitelist('deepseek-flash'), [])
})

test('isVisionWhitelisted matches bare model id and provider/model', () => {
  const whitelist = ['deepseek-flash', 'other/x']
  assert.equal(isVisionWhitelisted(whitelist, 'deepseek-official', 'deepseek-flash'), true)
  assert.equal(isVisionWhitelisted(whitelist, 'other', 'x'), true)
  assert.equal(isVisionWhitelisted(whitelist, 'deepseek-official', 'deepseek-v4-pro'), false)
  assert.equal(isVisionWhitelisted(whitelist, 'deepseek-official', ''), false)
})

test('declaresTextOnly is true only for an explicit text-only declaration', () => {
  assert.equal(declaresTextOnly({ inputModalities: ['text'] }), true)
  assert.equal(declaresTextOnly({ inputModalities: ['text', 'image'] }), false)
  assert.equal(declaresTextOnly({ inputModalities: undefined }), false)
  assert.equal(declaresTextOnly({}), false)
  assert.equal(declaresTextOnly(undefined), false)
})

test('withVisionClaim copies the info and claims image input', () => {
  const info = { provider: 'p', id: 'm', name: 'M', inputModalities: ['text'] }
  const claimed = withVisionClaim(info)
  assert.notEqual(claimed, info)
  assert.deepEqual(claimed.inputModalities, ['text', 'image'])
  assert.equal(claimed.name, 'M')
  assert.equal(withVisionClaim(undefined), undefined)
  assert.equal(withVisionClaim(null), null)
})

test('withVisionClaim tags the description so listings expose the capability', () => {
  const untagged = withVisionClaim({ id: 'm', inputModalities: ['text'] })
  assert.equal(untagged.description, VISION_DESC_TAG)

  const tagged = withVisionClaim({ id: 'm', inputModalities: ['text'], description: '快速模型' })
  assert.equal(tagged.description, `快速模型 ${VISION_DESC_TAG}`)

  // idempotent: an existing tag is not appended twice
  const again = withVisionClaim(tagged)
  assert.deepEqual(again, tagged)
  assert.equal(again.description, `快速模型 ${VISION_DESC_TAG}`)

  // already-capable entries keep their modalities untouched
  const capable = withVisionClaim({ id: 'm', inputModalities: ['text', 'image'] })
  assert.deepEqual(capable.inputModalities, ['text', 'image'])
  assert.equal(capable.description, VISION_DESC_TAG)
})

test('claimImageOnEntry only touches the named model and preserves capable entries', () => {
  const entry = { id: 'deepseek-flash', inputModalities: ['text'] }
  const claimed = claimImageOnEntry(entry, 'deepseek-flash')
  assert.notEqual(claimed, entry)
  assert.deepEqual(claimed.inputModalities, ['text', 'image'])
  assert.equal(claimImageOnEntry(entry, 'deepseek-v4-pro'), entry)
  assert.equal(claimImageOnEntry({ id: 'm', inputModalities: ['text', 'image'] }, 'm').inputModalities.length, 2)
  assert.equal(claimImageOnEntry(undefined, 'm'), undefined)
})

test('claimImageOnModels builds a new array and never mutates the original', () => {
  const models = [
    { id: 'a', inputModalities: ['text'] },
    { id: 'deepseek-flash', inputModalities: ['text'] },
  ]
  const out = claimImageOnModels(models, 'deepseek-flash')
  assert.notEqual(out, models)
  assert.deepEqual(out[0], models[0])
  assert.deepEqual(out[1].inputModalities, ['text', 'image'])
  assert.deepEqual(models[1].inputModalities, ['text'])
  // unchanged when no entry matches or already capable
  assert.equal(claimImageOnModels(models, 'absent'), models)
  assert.equal(claimImageOnModels(undefined, 'm'), undefined)
})
