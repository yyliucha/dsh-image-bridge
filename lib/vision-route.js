/**
 * Vision route helpers: turn the configured `visionModels` whitelist into
 * concrete provider/model pairs and build the strong instruction text that
 * the image placeholder injects into the main model's context.
 *
 * The configured entry may be a bare model id (`deepseek-flash`) or a scoped
 * route (`deepseek-official/deepseek-flash`). Bare ids are resolved against
 * the registered providers at runtime, so the placeholder can always name the
 * exact provider the subagent tool must be given.
 *
 * @module @jacksun1994/dsh-image-bridge/vision-route
 */

/**
 * Split one whitelist entry into a provider/model pair. Entries may be a bare
 * model id or `provider/model`.
 * @param {unknown} entry - one configured whitelist entry.
 * @returns {{ provider: string | undefined, model: string } | null} the pair,
 *   or null when the entry carries no usable model id.
 */
export function splitRoute(entry) {
  const text = String(entry ?? '').trim()
  if (text.length === 0) return null
  const slash = text.lastIndexOf('/')
  if (slash > 0 && slash < text.length - 1) {
    const provider = text.slice(0, slash).trim()
    const model = text.slice(slash + 1).trim()
    if (provider.length === 0 || model.length === 0 || model.includes('/')) return null
    return { provider, model }
  }
  // A slash that cannot form a provider/model pair makes the entry unusable.
  if (slash !== -1) return null
  return { provider: undefined, model: text }
}

/**
 * Resolve every whitelist entry to a provider/model pair. Entries that already
 * name a provider pass through; bare model ids are matched against the models
 * each registered provider advertises.
 * @param {object} runtime - the `llm` service (patched or original; only ids
 *   are read here).
 * @param {string[]} entries - normalized whitelist entries.
 * @returns {Promise<Array<{ provider: string | undefined, model: string }>>}
 *   resolved routes in configuration order. Entries no provider advertises
 *   keep `provider` undefined (the guide then names a fallback instruction).
 */
export async function resolveVisionRoutes(runtime, entries) {
  const routes = entries.map(splitRoute).filter(Boolean)
  const providers = typeof runtime?.listProviders === 'function' ? runtime.listProviders() : []
  const modelsByProvider = new Map()
  const resolveOne = async (route) => {
    if (route.provider !== undefined) return route
    for (const provider of providers) {
      const providerId = String(provider?.id ?? '')
      if (providerId.length === 0) continue
      let models = modelsByProvider.get(providerId)
      if (models === undefined) {
        try {
          models = await runtime.listModels(providerId)
        } catch {
          models = []
        }
        if (!Array.isArray(models)) models = []
        modelsByProvider.set(providerId, models)
      }
      if (models.some((model) => model?.id === route.model)) {
        return { provider: providerId, model: route.model }
      }
    }
    return route
  }
  return Promise.all(routes.map(resolveOne))
}

/**
 * Build the strong instruction injected into every image placeholder.
 * @param {Array<{ provider: string | undefined, model: string }>} routes -
 *   resolved vision routes (see {@link resolveVisionRoutes}).
 * @param {string | undefined} [toolName] - plugin tool name offered as the
 *   direct alternative to opening a subagent.
 * @returns {string | undefined} the instruction text, or undefined when no
 *   route carries a model id.
 */
export function buildVisionGuide(routes, toolName = 'vision_read_image') {
  const valid = (Array.isArray(routes) ? routes : []).filter((route) => route?.model)
  if (valid.length === 0) return undefined
  const choices = valid.map((route) => (route.provider
    ? `provider=${route.provider}、model=${route.model}`
    : `model=${route.model}(provider 用 list_subagent_models 查询)`))
  const list = choices.join(';或 ')
  const direct = toolName === undefined || toolName === ''
    ? ''
    : `;本插件注册的 ${toolName} 工具可直接读取上述路径(同样由视觉模型完成识别)`
  return `用 subagent 工具开子会话(${list}),令子会话用 read_image 读取上述路径并逐字整理内容${direct}`
}
