// 最小 cordis ctx 桩:inject 回调立即执行,effect 回调立即运行并收集其 cleanup
// (与 cordis 语义一致),scope/inject 提供 runtime 服务。
export function createHook(runtime, options = {}) {
  const effects = []
  const ctx = {
    inject: (names, callback) => {
      const scope = {
        get: (name) => (name === 'llm' ? runtime : options[name]),
      }
      callback(scope)
    },
    effect: (callback, _label) => {
      const cleanup = callback()
      effects.push(cleanup)
      return () => {
        const index = effects.indexOf(cleanup)
        if (index >= 0) effects.splice(index, 1)
      }
    },
    disposeEffects: () => {
      // 按注册逆序执行 cleanup(与 cordis 一致)
      for (const cleanup of effects.splice(0).reverse()) {
        if (typeof cleanup === 'function') cleanup()
      }
    },
    logger: {
      info: () => {},
      warn: () => {},
    },
  }
  return ctx
}
