// rc.5 / 0.3.0-rc.2 时序回归测试:agent-loop 先 prepareCall(此时 adapter 尚未被插件惰性
// patch)再调 preparedCall.stream(options)。prepared 快照里的 modelInfo 是
// prepareCall 时捕获的 text-only 值;插件必须在 streamWithRegistration 层
// 修正该快照,否则白名单模型的图片块会被运行时投影降级成摘要文本。
//
// 对照安装版(dsh 0.2.2-rc.5 / DSH NEXT 2.0.24-next)与 npm 发布包
// (dsh 0.3.0-rc.2)调用链(两条版本线一致):
//   dsh-agent-loop agent.ts: preparedCall = llm.prepareCall(config, signal)
//     -> LlmRuntime.prepareCall -> registration.adapter.prepareCall(...)
//     -> normalizeModelInfo(adapterCall.model) 存入冻结快照
//   dsh-agent-loop agent.ts: preparedCall.stream(request)
//     -> LlmRuntime.streamWithRegistration(options, { registration, config,
//        modelInfo, dispatch }) -> adapterStream 按 prepared.modelInfo 决定
//        是否把图片块降级(projectImagesForTextModel)
import assert from 'node:assert/strict'
import { createHook } from './smoke-stub-context.js'

const mod = await import('../index.js')
assert.equal(mod.name, 'image-bridge')

// ---- 桩 adapter:listing 降级后的 DeepSeek 适配器(text-only) ----
const calls = []
const adapter = {
  prepareCall: async (provider, model) => {
    calls.push(['adapter.prepareCall', provider, model])
    // rc.5 DeepSeek adapter.prepareCall 返回 { model: modelInfo(connection, ...), stream }
    return {
      model: { provider, id: model, name: 'DeepSeek-V4.1-Flash', inputModalities: ['text'], context: { contextWindow: 65536 } },
      stream: async function* (options) {
        calls.push(['adapterCall.stream', options.model, options.messages])
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }
  },
  request: async function* () {
    yield { type: 'finish', reason: { kind: 'stop' } }
  },
}
const originalAdapterPrepare = adapter.prepareCall
const originalAdapterRequest = adapter.request

const runtime = {
  registration: () => ({ adapter, provider: { id: 'deepseek-official' }, retryPolicy: {} }),
  // adapter 真实能力查询:text-only(被清单降级)
  resolveModelInfoFor: async (_registration, _model) => ({ inputModalities: ['text'] }),
  resolveModelInfo: async (provider, model) => ({ provider, id: model, name: model, inputModalities: ['text'] }),
  streamWithRegistration: async function* (options, prepared) {
    calls.push(['streamWithRegistration', options.provider, options.model, options.messages, prepared?.modelInfo?.inputModalities])
    yield { type: 'finish', reason: { kind: 'stop' } }
  },
}
runtime.streamWithRegistration = runtime.streamWithRegistration.bind(runtime)
const boundStream = runtime.streamWithRegistration

// ---- rc.5 LlmRuntime.prepareCall 的简化复刻 ----
async function runtimePrepareCall(config) {
  const adapterCall = await runtime.registration(config.provider).adapter.prepareCall(config.provider, config.model)
  const modelInfo = adapterCall.model // rc.5: normalizeModelInfo(adapterCall.model)
  return {
    config,
    stream: (options) => runtime.streamWithRegistration(options, {
      registration: runtime.registration(config.provider),
      config,
      modelInfo,
      dispatch: (opts) => adapterCall.stream(opts),
    }),
  }
}

const ctx = createHook(runtime)
mod.apply(ctx, { visionModels: ['deepseek-flash'] })

const imageBlock = { type: 'image', attachment: { attachmentId: 'sha256:' + 'a'.repeat(64) } }

// 1) 白名单 flash:第一次 prepareCall 在插件惰性 patch 之前发生(真实时序),
//    prepared 快照是 text-only;stream 时插件必须把快照修正为含 image。
const prepared = await runtimePrepareCall({ provider: 'deepseek-official', model: 'deepseek-flash' })
for await (const _c of prepared.stream({ provider: 'deepseek-official', model: 'deepseek-flash', messages: [{ role: 'user', content: [imageBlock] }] })) { /* drain */ }
const flashStream = calls.find((c) => c[0] === 'streamWithRegistration' && c[2] === 'deepseek-flash')
assert.deepEqual(flashStream[4], ['text', 'image'], 'prepared snapshot corrected to claim image (rc.5 projection reads prepared.modelInfo)')
assert.deepEqual(flashStream[3][0].content[0], imageBlock, 'whitelisted prepared route keeps the image block untouched')
assert.notEqual(adapter.prepareCall, originalAdapterPrepare, 'adapter.prepareCall patched during first whitelisted stream')

// 2) 第二次 prepareCall:adapter.prepareCall 已被 patch,快照直接含 image
const prepared2 = await runtimePrepareCall({ provider: 'deepseek-official', model: 'deepseek-flash' })
assert.deepEqual(prepared2.config, { provider: 'deepseek-official', model: 'deepseek-flash' })
// prepared2.stream 触发前先看 adapter.prepareCall 的返回(被 patch 后含 image)
for await (const _c of prepared2.stream({ provider: 'deepseek-official', model: 'deepseek-flash', messages: [{ role: 'user', content: [imageBlock] }] })) { /* drain */ }
const flashStream2 = calls.filter((c) => c[0] === 'streamWithRegistration' && c[2] === 'deepseek-flash').at(-1)
assert.deepEqual(flashStream2[4], ['text', 'image'], 'subsequent prepared snapshots also claim image')
assert.deepEqual(flashStream2[3][0].content[0], imageBlock)

// 3) 非白名单 pro 的 prepared 路径:图片块改写为带路径占位文本,
//    且插件不得碰非白名单的 prepared 快照
const preparedPro = await runtimePrepareCall({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })
for await (const _c of preparedPro.stream({ provider: 'deepseek-official', model: 'deepseek-v4-pro', messages: [{ role: 'user', content: [{ ...imageBlock }] }] })) { /* drain */ }
const proStream = calls.find((c) => c[0] === 'streamWithRegistration' && c[2] === 'deepseek-v4-pro')
assert.deepEqual(proStream[4], ['text'], 'non-whitelisted prepared snapshot stays text-only')
assert.equal(proStream[3][0].content[0].type, 'text')
assert.match(proStream[3][0].content[0].text, /图片附件/)

// 4) 清理:dispose 还原所有 patch
ctx.disposeEffects()
assert.equal(runtime.resolveModelInfo !== undefined && typeof runtime.resolveModelInfo, 'function')
assert.equal(runtime.streamWithRegistration, boundStream, 'streamWithRegistration restored')
assert.equal(adapter.prepareCall, originalAdapterPrepare, 'adapter.prepareCall restored')
assert.equal(adapter.request, originalAdapterRequest, 'adapter.request restored')
console.log('prepared-path OK: rc.5 agent-loop timing covered, snapshot corrected, non-whitelisted route untouched')
