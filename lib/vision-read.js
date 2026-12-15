/**
 * Core of the `vision_read_image` tool: read a local image file, hand its
 * bytes back to the attachment service (which decodes, normalizes and stores
 * them content-addressed), and run one vision request on the whitelisted
 * vision model. The model-facing result is plain text.
 *
 * This makes "read the image" a deterministic tool call instead of a
 * subagent delegation the main model may or may not perform, while reusing
 * the exact LLM pipeline (admission, projection, adapter encoding) the plugin
 * already restores for whitelisted vision routes.
 *
 * @module @jacksun1994/dsh-image-bridge/vision-read
 */

import { detectMediaType } from './image-probe.js'

/** Default task given to the vision model when the caller passes no prompt. */
export const DEFAULT_VISION_PROMPT = '请逐字整理图片中的文字内容(表格保持行列结构);若图中没有文字,请描述图片内容与布局'

/**
 * Assemble the one-shot vision request messages.
 * @param {object} ref - durable image reference returned by `saveImage`.
 * @param {string} promptText - task text for the vision model.
 * @returns {Array<object>} request messages with the image and task blocks.
 */
export function buildVisionMessages(ref, promptText) {
  return [{
    role: 'user',
    content: [
      { type: 'image', attachment: ref },
      { type: 'text', text: promptText },
    ],
  }]
}

/**
 * Drain one LLM stream into plain text. Text deltas are joined in order;
 * a terminal `finish` with an error kind raises so the tool reports a
 * failure instead of empty text.
 * @param {AsyncIterable<object>} stream - `llm.streamWithRegistration` output.
 * @returns {Promise<string>} the joined visible text.
 */
export async function collectVisionText(stream) {
  let text = ''
  let sawDelta = false
  for await (const chunk of stream) {
    if (chunk?.type === 'text-delta') {
      text += chunk.text ?? ''
      sawDelta = true
    } else if (chunk?.type === 'block-end' && chunk.block?.type === 'text' && !sawDelta) {
      text += chunk.block.text ?? ''
    } else if (chunk?.type === 'finish' && chunk.reason?.kind === 'error') {
      const failure = chunk.reason.failure ?? {}
      const message = failure.message ?? failure.code ?? 'unknown failure'
      throw new Error(`视觉模型请求失败: ${message}`)
    }
  }
  return text
}

/**
 * Run the complete vision read.
 * @param {object} services - injected dependencies:
 *   - `readFile(path, options)` - byte reader (defaults to node:fs/promises).
 *   - `resolveRoutes()` - resolves configured whitelist entries to
 *     provider/model pairs (returns a Promise).
 *   - `attachments` - the mounted attachment store (`saveImage` used).
 *   - `llm` - the LLM runtime (`streamWithRegistration` used).
 * @param {{ path?: unknown, prompt?: unknown }} args - tool arguments.
 * @param {{ signal?: AbortSignal }} [exec] - tool execution context.
 * @returns {Promise<{ text: string }>} the vision model's plain-text answer.
 */
export async function readVisionImage(services, args, exec) {
  const path = String(args?.path ?? '').trim()
  if (path.length === 0) {
    throw new Error('vision_read_image 需要 path 参数(图片本地路径;图片占位符中已给出)')
  }
  const promptText = typeof args?.prompt === 'string' && args.prompt.trim().length > 0
    ? args.prompt.trim()
    : DEFAULT_VISION_PROMPT

  const readFile = services?.readFile
  if (typeof readFile !== 'function') throw new Error('文件读取能力不可用')
  const data = new Uint8Array(await readFile(path, { signal: exec?.signal }))
  const mediaType = detectMediaType(data)
  if (mediaType === undefined) {
    throw new Error(`无法识别的图片格式: ${path}(仅支持 png/jpeg/webp/gif)`)
  }

  const attachments = services?.attachments
  if (!attachments || typeof attachments.saveImage !== 'function') {
    throw new Error('附件服务不可用,无法投递图片给视觉模型')
  }
  const ref = await attachments.saveImage({ data, mediaType })

  const resolveRoutes = services?.resolveRoutes
  const routes = typeof resolveRoutes === 'function' ? await resolveRoutes() : []
  const route = (Array.isArray(routes) ? routes : []).find((candidate) => candidate?.provider && candidate?.model)
  if (route === undefined) {
    throw new Error('未找到可用的视觉模型(provider/model);请检查插件 visionModels 配置并确认该模型已在提供商清单中')
  }

  const llm = services?.llm
  if (!llm || typeof llm.streamWithRegistration !== 'function') {
    throw new Error('LLM 服务不可用,无法执行视觉请求')
  }
  const messages = buildVisionMessages(ref, promptText)
  const stream = llm.streamWithRegistration({
    provider: route.provider,
    model: route.model,
    messages,
    signal: exec?.signal,
  })
  const text = (await collectVisionText(stream)).trim()
  return { text: text.length > 0 ? text : '(视觉模型未返回文字内容)' }
}
