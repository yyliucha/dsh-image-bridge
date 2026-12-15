// 宿主侧加载冒烟测试:import 插件,校验导出,并用桩 llm 跑一遍 apply 的主要分支。
import assert from 'node:assert/strict'
import { createHook } from './smoke-stub-context.js'

const mod = await import('../index.js')
assert.equal(mod.name, 'image-bridge')
assert.equal(typeof mod.apply, 'function')
assert.ok(mod.Config, 'Config schema exported')
assert.equal(mod.VISION_READ_TOOL, 'vision_read_image')

// 桩 runtime:registration / resolveModelInfoFor / streamWithRegistration / resolveModelInfo
// + listProviders / listModels(视觉路由解析与清单 patch 用)
const calls = []
const originalResolve = async (provider, model) => {
  calls.push(['resolve', provider, model])
  if (model === 'deepseek-flash') return { provider, id: model, name: 'DeepSeek-V4.1-Flash', inputModalities: ['text'] }
  return { provider, id: model, name: model, inputModalities: ['text'] }
}
const originalStream = async function* streamWithRegistration(options, prepared) {
  calls.push(['stream', options.provider, options.model, options.messages])
  yield { type: 'finish', reason: { kind: 'stop' } }
}
const adapter = {
  prepareCall: async (provider, model) => {
    calls.push(['adapter.prepareCall', provider, model])
    return { model: { provider, id: model, name: model, inputModalities: ['text'] }, stream: () => [] }
  },
  request: async function* request(options, connection) {
    calls.push(['adapter.request', options.model, connection.models.map((m) => ({ ...m }))])
    yield { done: true }
  },
}
const originalPrepareCall = adapter.prepareCall
const originalRequest = adapter.request
const runtime = {
  resolveModelInfo: originalResolve,
  resolveModelInfoFor: async (_registration, model) => ({ inputModalities: ['text'] }),
  registration: () => ({ adapter, retryPolicy: {} }),
  streamWithRegistration: originalStream,
  listProviders: () => [{ id: 'deepseek-official', name: 'DeepSeek' }],
  listModels: async (provider) => [
    { provider, id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', inputModalities: ['text'] },
    { provider, id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', description: '复杂推理', inputModalities: ['text'] },
  ],
}
runtime.streamWithRegistration = originalStream.bind(runtime)
const boundStream = runtime.streamWithRegistration
const originalRuntimeListModels = runtime.listModels

let registeredTool = null
let unregisterCalls = 0
const fakeTools = {
  register: (definition) => {
    registeredTool = definition
    return () => { unregisterCalls += 1 }
  },
}

const ctx = createHook(runtime, { tools: fakeTools })
const config = { visionModels: ['deepseek-flash'] }
mod.apply(ctx, config)

// 0) 工具已在 apply 时注册(effect 立即执行)
assert.ok(registeredTool, 'vision_read_image tool registered')
assert.equal(registeredTool.name, 'vision_read_image')

// 1) resolveModelInfo:白名单模型恢复 image;非白名单变 undefined
const flashInfo = await runtime.resolveModelInfo('deepseek-official', 'deepseek-flash')
assert.deepEqual(flashInfo.inputModalities, ['text', 'image'])
const proInfo = await runtime.resolveModelInfo('deepseek-official', 'deepseek-v4-pro')
assert.equal(proInfo.inputModalities, undefined)

// 1b) listModels:白名单模型在清单里补 image 与视觉标注;其他模型不动
const listed = await runtime.listModels('deepseek-official')
const listedFlash = listed.find((entry) => entry.id === 'deepseek-flash')
const listedPro = listed.find((entry) => entry.id === 'deepseek-v4-pro')
assert.deepEqual(listedFlash.inputModalities, ['text', 'image'])
assert.match(listedFlash.description, /视觉模型/)
assert.deepEqual(listedPro.inputModalities, ['text'])
assert.equal(listedPro.description, '复杂推理')

// 2) streamWithRegistration:白名单模型不改写图片块(原样直传),且惰性 patch adapter
const imageBlock = { type: 'image', attachment: { attachmentId: 'sha256:' + 'a'.repeat(64) } }
const messages = [{ role: 'user', content: [imageBlock] }]
for await (const _chunk of runtime.streamWithRegistration({ provider: 'deepseek-official', model: 'deepseek-flash', messages })) { /* drain */ }
const flashStreamCall = calls.find((c) => c[0] === 'stream' && c[1] === 'deepseek-official' && c[2] === 'deepseek-flash')
assert.deepEqual(flashStreamCall[3][0].content[0], imageBlock, 'whitelisted route keeps the image block untouched')

// 3) 非白名单模型:图片块被改写为带路径与强指令的占位符
const textOnlyMessages = [{ role: 'user', content: [imageBlock] }]
for await (const _chunk of runtime.streamWithRegistration({ provider: 'deepseek-official', model: 'deepseek-v4-pro', messages: textOnlyMessages })) { /* drain */ }
const proStreamCall = calls.find((c) => c[0] === 'stream' && c[2] === 'deepseek-v4-pro')
assert.equal(proStreamCall[3][0].content[0].type, 'text')
const placeholder = proStreamCall[3][0].content[0].text
assert.match(placeholder, /图片附件/)
assert.match(placeholder, /provider=deepseek-official、model=deepseek-flash/, 'placeholder names the exact subagent route')
assert.match(placeholder, /vision_read_image/, 'placeholder points at the plugin tool')
assert.match(placeholder, /禁止用 OCR/, 'placeholder forbids OCR')

// 4) adapter 深链:prepareCall 与 request 已被替换,且行为正确
assert.notEqual(adapter.prepareCall, originalPrepareCall, 'adapter.prepareCall patched on whitelisted route')
assert.notEqual(adapter.request, originalRequest, 'adapter.request patched on whitelisted route')
const preparedFlash = await adapter.prepareCall('deepseek-official', 'deepseek-flash')
assert.deepEqual(preparedFlash.model.inputModalities, ['text', 'image'], 'prepareCall claims image for whitelisted model')
const preparedPro = await adapter.prepareCall('deepseek-official', 'deepseek-v4-pro')
assert.deepEqual(preparedPro.model.inputModalities, ['text'], 'prepareCall leaves other models alone')
const connection = { models: [{ id: 'deepseek-flash', inputModalities: ['text'] }, { id: 'deepseek-v4-pro', inputModalities: ['text'] }] }
for await (const _chunk of adapter.request({ provider: 'deepseek-official', model: 'deepseek-flash' }, connection)) { /* drain */ }
const requestCall = calls.find((c) => c[0] === 'adapter.request')
assert.deepEqual(requestCall[2][0].inputModalities, ['text', 'image'], 'request passes a connection whose flash entry claims image')
assert.deepEqual(requestCall[2][1].inputModalities, ['text'], 'request leaves other entries alone')

// 5) 清理:ctx.effect 的 cleanup 还原所有 patch 并注销工具
ctx.disposeEffects()
assert.equal(runtime.resolveModelInfo, originalResolve, 'resolveModelInfo restored')
assert.equal(runtime.listModels, originalRuntimeListModels, 'listModels restored')
assert.equal(runtime.streamWithRegistration, boundStream, 'streamWithRegistration restored')
assert.equal(adapter.prepareCall, originalPrepareCall, 'adapter.prepareCall restored')
assert.equal(adapter.request, originalRequest, 'adapter.request restored')
assert.equal(unregisterCalls, 1, 'vision_read_image tool unregistered on dispose')
console.log('smoke OK: apply/restore verified, whitelist + text-only branches both correct, listing and tool registered')
