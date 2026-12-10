# @jacksun1994/dsh-image-passthrough

让**纯文本模型**（例如 `deepseek-v4-pro`）也能接收图片附件：图片照常落盘，模型收到 DSH 内置的文本占位（含附件 sha256 摘要），随后可用视觉子代理（如 `deepseek-flash`）读取该文件识别。

## 它解决什么

DSH 在 `SessionController.prompt` 里检查当前模型的 `inputModalities`：模型没有声明 `image` 时，带图片的 prompt 会直接被拒（提示「当前模型不支持图片，请切换支持图片的模型」），附件不会落盘。

但 DSH 的请求构造其实**已经内置降级**：模型只接受文本时，图片会被替换为

```
[image omitted because this model accepts text only; attachment sha256:1a2b3c4d]
```

只是永远走不到——校验先拦截了。

本插件把**纯文本模型**的 `inputModalities` 报告为 `undefined`（"不声明"）：

- `SessionController.prompt` 的校验看到 `undefined` → 不拦 → 附件正常受理、落盘；
- 请求构造看到"不支持图片" → 走既有降级 → 模型收到文本占位 + sha 摘要；
- 真正支持图片的模型（`deepseek-flash`）不受影响。

于是「贴图 → 发送」可以在 pro 会话里完成，再由主模型用 sha 摘要定位文件，交给视觉子代理识别。

## 安装

```powershell
# 本地开发安装（源码目录，改动即时生效）
plugin_manager install_bundle target: F:\dsh\plugins\dsh-image-passthrough

# 或 npm 版本
plugin_manager install_bundle target: @jacksun1994/dsh-image-passthrough@0.1.0
```

装完无需重启宿主（宿主半边热更）；若界面无变化，执行「应用 → 重新加载界面」。

## 用法

1. 在 pro 会话里直接拖入/粘贴图片，点发送——不再被"当前模型不支持图片"拦住；
2. 模型收到的消息里会出现 `attachment sha256:<前 8 位>` 占位；
3. 用附带的脚本把摘要还原成文件路径：

   ```powershell
   node scripts/find-attachment.mjs 1a2b3c4d
   # → C:\Users\<you>\.dsh\attachments\v1\objects\1a\1a2b3c4d...
   ```

4. 之后让视觉子代理（`subagent` 指定 `deepseek-flash`）用 `read_image` 读取该路径即可识别图片内容。

## 注意

- 插件只改 `llm.resolveModelInfo` 对外的能力报告，不动核心代码；DSH 升级后继续生效。
- 纯 host 半边，没有界面改动。
- 若 DSH 未来移除图片降级逻辑，纯文本模型会真正收到 image 内容并可能报错——届时本插件应停用。
- 模型选择器可能因此把纯文本模型也标成"可发图"，这是预期行为（发送链路已改为"受理 + 降级"）。

## 许可

MIT
