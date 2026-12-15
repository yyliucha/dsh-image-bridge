import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildVisionGuide,
  resolveVisionRoutes,
  splitRoute,
} from '../lib/vision-route.js'

test('splitRoute handles bare model ids and provider/model entries', () => {
  assert.deepEqual(splitRoute('deepseek-flash'), { provider: undefined, model: 'deepseek-flash' })
  assert.deepEqual(splitRoute('deepseek-official/deepseek-flash'), { provider: 'deepseek-official', model: 'deepseek-flash' })
  assert.deepEqual(splitRoute('  deepseek-flash  '), { provider: undefined, model: 'deepseek-flash' })
  assert.equal(splitRoute(''), null)
  assert.equal(splitRoute('   '), null)
  assert.equal(splitRoute(' / '), null)
  assert.equal(splitRoute(null), null)
  assert.deepEqual(splitRoute(42), { provider: undefined, model: '42' })
})

test('buildVisionGuide names the subagent route and the plugin tool', () => {
  const guide = buildVisionGuide([{ provider: 'deepseek-official', model: 'deepseek-flash' }])
  assert.ok(guide, 'guide produced')
  assert.match(guide, /subagent 工具开子会话/)
  assert.match(guide, /provider=deepseek-official、model=deepseek-flash/)
  assert.match(guide, /read_image 读取上述路径/)
  assert.match(guide, /vision_read_image/)
})

test('buildVisionGuide lists several routes and degrades missing providers', () => {
  const guide = buildVisionGuide([
    { provider: 'p1', model: 'm1' },
    { provider: undefined, model: 'm2' },
  ])
  assert.match(guide, /provider=p1、model=m1/)
  assert.match(guide, /model=m2\(provider 用 list_subagent_models 查询\)/)
})

test('buildVisionGuide returns undefined for empty routes and can omit the tool', () => {
  assert.equal(buildVisionGuide([]), undefined)
  assert.equal(buildVisionGuide(undefined), undefined)
  assert.equal(buildVisionGuide([null, {}]), undefined)
  const guide = buildVisionGuide([{ provider: 'p', model: 'm' }], '')
  assert.equal(guide.includes('vision_read_image'), false)
})

test('resolveVisionRoutes keeps scoped entries and resolves bare ids', async () => {
  const runtime = {
    listProviders: () => [
      { id: 'deepseek-official', name: 'DeepSeek' },
      { id: 'other', name: 'Other' },
    ],
    listModels: async (provider) => {
      if (provider === 'deepseek-official') {
        return [
          { provider, id: 'deepseek-flash', name: 'Flash' },
          { provider, id: 'deepseek-v4-pro', name: 'Pro' },
        ]
      }
      return [{ provider, id: 'x', name: 'X' }]
    },
  }
  const routes = await resolveVisionRoutes(runtime, ['deepseek-flash', 'deepseek-official/deepseek-v4-pro', 'missing'])
  assert.deepEqual(routes, [
    { provider: 'deepseek-official', model: 'deepseek-flash' },
    { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
    { provider: undefined, model: 'missing' },
  ])
})

test('resolveVisionRoutes survives a failing listModels and missing runtime parts', async () => {
  const runtime = {
    listProviders: () => [{ id: 'p' }],
    listModels: async () => { throw new Error('boom') },
  }
  const routes = await resolveVisionRoutes(runtime, ['m'])
  assert.deepEqual(routes, [{ provider: undefined, model: 'm' }])
  const empty = await resolveVisionRoutes(undefined, ['m'])
  assert.deepEqual(empty, [{ provider: undefined, model: 'm' }])
  assert.deepEqual(await resolveVisionRoutes(undefined, []), [])
})
