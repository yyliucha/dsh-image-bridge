// 最小 cordis ctx 桩:effect 收集回调供显式触发,scope/inject 提供 runtime 服务。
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
      effects.push(callback)
      return () => {
        const index = effects.indexOf(callback)
        if (index >= 0) effects.splice(index, 1)
      }
    },
    disposeEffects: () => {
      // effect 回调自身返回清理函数
      for (const callback of effects.splice(0)) {
        const cleanup = callback()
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
