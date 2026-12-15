# @jacksun1994/dsh-image-bridge

让**纯文本模型**（例如 `deepseek-v4-pro`）也能接收图片附件：图片照常落盘，模型收到的占位符自带**完整 sha256、本地只读路径、消息内序号**，图片与所属会话/消息一一绑定，视觉子代理（如 `deepseek-flash`）按路径精确识别，不会串图。

0.3.0 起新增**视觉白名单**：把被官方模型清单降级的视觉模型（典型 `deepseek-flash`）的图像输入能力**恢复回来**——子会话不再报「模型不支持图像输入 / cannot read … does not declare image input」，`read_image` 可用，发图直通模型。

0.4.0 起新增**自动视觉读图（零声明）**：纯文本主模型收到图片后，**不需要用户任何提示/skill/preset**，插件自己把主模型引向视觉识别：

1. **占位符强指令**：每条带图消息自动注入「必须用 `subagent` 开 `deepseek-flash` 子会话、令其用 `read_image` 读取上述路径并逐字整理；禁止 OCR、禁止搜附件目录」的指令（provider/model 从 `visionModels` 配置动态解析，写死即失效的事不再发生）；
2. **子代理模型清单暴露视觉能力**：`llm.listModels`（即 `list_subagent_models` 工具的数据源）对白名单模型补上 `inputModalities: ['text','image']` 并在描述里标注「支持图像输入(视觉模型)」，主 agent 自己就能发现 flash 是视觉模型；
3. **`vision_read_image` 原生工具**：插件注册一个确定性的读图工具，传占位符里的本地路径即可由白名单视觉模型直接识别并返回纯文本——把「读图」从「靠 agent 自觉开子会话」变成一个明确可调用的动作，进一步规避 OCR 退化。

**兼容版本**：0.3.2 起声明 `engines.dsh >=0.2.2-rc.5 <0.4.0-0`。0.2.x 侧对照 DSH NEXT 2.0.24-next 安装版、0.3.x 侧对照 `@deepseek-ai/dsh-*@0.3.0-rc.2` 发布包逐项核实：`resolveModelInfo` / `streamWithRegistration` / 适配器 `prepareCall`·`request` / `attachments.imageHostPath` 两条版本线签名一致，0.3.0-rc.2 的受理闸、请求投影、图片编码判定均与 0.2.2-rc.5 相同（`read_image` 的拒绝错误码在 0.3.x 改名为 `MODEL_DOES_NOT_SUPPORT_IMAGES`，闸门逻辑不变）。范围外的 DSH 安装会被版本兼容检查拦下（需要显式版本豁免，不建议）。

## 它解决什么

### 问题一：纯文本模型发图被拒

DSH 在 `SessionController.prompt` 里检查当前模型的 `inputModalities`：模型没有声明 `image` 时，带图片的 prompt 会直接被拒（提示「当前模型不支持图片，请切换支持图片的模型」），附件不会落盘。

本插件把**纯文本模型**的 `inputModalities` 报告为 `undefined`（"不声明"）：

- `SessionController.prompt` 的校验看到 `undefined` → 不拦 → 附件正常受理、落盘；
- 白名单内的视觉模型则报告 `['text', 'image']`（见问题三）。

### 问题二：多会话发图时"把所有的图片一起识别"

DSH 对纯文本模型的内置降级占位符只有 8 位摘要、没有路径、没有会话/消息信息：

```
[image omitted because this model accepts text only; attachment sha256:5c842cbb]
```

而所有会话的图片都落在同一个全局目录 `~/.dsh/attachments/v1/objects/`。模型想看图时只能拿着 8 位摘要去这个目录里搜——几个会话同时传截图时，很容易把别的会话、别的轮次的图也搜出来，一起交给视觉子代理识别，于是分不清"这个问题对应哪张图"。

本插件在请求发往模型前，把占位符升级为自带完整身份的文本块（仍在该图片所属的消息内），并**自动附上视觉读图强指令**（0.4.0 起）：

```
[图片附件(本条消息第1张,共1张): sha256:5c842cbb…（完整64位）; 本地只读副本: "C:\Users\…\.dsh\attachments\v1\objects\5c\5c842cbb…"。必须用视觉子会话读取图片内容:用 subagent 工具开子会话(provider=deepseek-official、model=deepseek-flash),令子会话用 read_image 读取上述路径并逐字整理内容;本插件注册的 vision_read_image 工具可直接读取上述路径(同样由视觉模型完成识别);禁止用 OCR;禁止到附件目录里搜索其他文件;不要与其他会话或其他消息的图片混淆。]
```

效果：

- **图片与消息天然绑定**：文本块就在它所属的消息里，会话 A 的模型只会看到会话 A 的图路径；
- **模型不用再搜全局目录**：精确路径直接给出，串图从机制上根除；
- **多图消息可区分**：带"本条消息第 N 张（共 M 张）"序号；
- **自动读图**：指令带明确动作、provider、模型名与禁止项，用户零声明，主模型不再退化到 OCR；
- **界面与历史不变**：会话里存的仍是图片块，缩略图照常显示；只有发往模型的请求文本被增强。

### 问题三：deepseek-flash 子会话报"模型不支持图像输入"、read_image 全部失败（0.3.0 修复）

**根因（对照 DSH NEXT 2.0.24-next 安装版核实）**：

1. DSH 内置目录声明 `deepseek-flash` 为 `inputModalities: ['text','image']`；
2. 但官方 `GET /models` 清单若不返回 `input_modalities` 字段，DSH 的清单解码器按**缺省 `['text']`** 处理，并用清单事实**覆盖**内置声明 → 运行时 `deepseek-flash` 变成纯文本模型；
3. 于是 `read_image` 工具的路由闸（`assertImageCapableRoute`）每次都抛 `IMAGE_UNSUPPORTED_MODEL`（DSH 0.2.x；0.3.x 起改名为 `MODEL_DOES_NOT_SUPPORT_IMAGES`，闸门不变；`cannot read …: model … does not declare image input`），子会话只能转 OCR 等备用方案。

**修复（视觉白名单 `visionModels`，默认 `['deepseek-flash']`）**，对白名单模型端到端恢复图像输入：

- `llm.resolveModelInfo` 报告 `['text','image']` → 发图受理、`read_image` 放行；
- 占位符改写跳过 → 图片块原样进入请求；
- DeepSeek 适配器的 `prepareCall` 返回补上 `image` 模态 → 运行时请求投影不再把图片降级成 8 位摘要；
- 适配器 `request` 收到 `connection.models` 里补上 `image` 的条目 → 请求编码器正常编码图片而不是抛 `UNSUPPORTED_CONTENT`。

白名单外的模型行为与 0.2.x 完全一致；若某天 DSH 修复了清单覆盖问题（或官方清单开始声明 `input_modalities`），白名单自动不起作用、零副作用。

### 问题四：主模型不会自动读图，退回 OCR（0.4.0 修复）

**根因**：插件此前只恢复 flash 的视觉能力，但「开不开 flash 子会话」全靠主模型自觉；主模型判断「哪个子代理能看图」依赖 `list_subagent_models` 的输出，而该输出对 `deepseek-flash` 只显示模型名与推理档位、**不含 image 能力**；占位符里只有模糊建议，主模型不执行，退回 tesseract/OCR。

**修复（三保险，均内置于插件）**：

1. **占位符强指令**：`imagePlaceholderText` 注入明确动作（subagent 开子会话）、动态解析出的 provider/model、`read_image` 步骤与禁止项（禁 OCR、禁搜附件目录）；
2. **清单暴露能力**：patch `llm.listModels`，白名单模型在 `list_subagent_models` 输出里带 image 模态与「支持图像输入(视觉模型)」描述标注，主 agent 可自主发现并选择视觉子会话；
3. **`vision_read_image` 原生工具**：经 typert 工具注册机制挂载，内部复用插件已恢复的 flash 视觉链路（`attachments.saveImage` 入库 → `streamWithRegistration` 直发图片 → 聚合纯文本返回），主 agent 一个工具调用即可读图。

## 配置

插件设置页可改 `visionModels`（默认 `['deepseek-flash']`）：

- 元素是模型 id（如 `deepseek-flash`），或 `provider/模型 id` 形式限定提供方；
- 只在 DSH 把该模型降级成纯文本时才起作用；模型本来声明了 `image` 时本插件不碰它。

## 安装

```powershell
# 本地开发安装（源码目录，改动即时生效）
plugin_manager install_bundle target: F:\dsh\plugins\dsh-image-bridge

# 或 npm 版本
plugin_manager install_bundle target: @jacksun1994/dsh-image-bridge@0.4.1
```

装完无需重启宿主（宿主半边热更）；若界面无变化，执行「应用 → 重新加载界面」。

## 用法

1. 在 pro 会话里直接拖入/粘贴图片，点发送——不再被"当前模型不支持图片"拦住；
2. 模型收到的消息里会出现带**完整 sha256 + 本地路径 + 序号 + 读图强指令**的图片占位文本；
3. **无需任何额外声明**：模型按占位符指令自动开 `deepseek-flash` 子会话读图（或直接调用 `vision_read_image` 工具），返回图片文字，全程不碰 OCR；
4. 在 **flash 子会话**里直接发图或调 `read_image`——0.3.0 起不再报"模型不支持图像输入"，图片直达模型。

## 附带的查找脚本

`scripts/find-attachment.mjs <sha256前缀>` 仍可用于把摘要还原成文件路径（按前缀匹配、取最新）。占位符已自带路径后，正常流程不再需要它，保留作为兜底工具。

## 注意

- 插件只改 `llm` 服务对外行为（`resolveModelInfo` 的模态报告、`listModels` 的视觉标注、请求流 `streamWithRegistration` 的占位符增强）以及白名单模型对应的 DeepSeek 适配器两个方法（`prepareCall`、`request`），均带检测与优雅降级：接口变化时插件自动回到 DSH 内置行为，不影响发消息。
- 0.3.1 修复：DSH 2.0.24+ 的 agent 循环在请求发流**之前**就完成 `prepareCall`，prepared 快照里存的是补丁生效前的纯文本模态，运行时投影会据此把白名单模型的图片降级成摘要；0.3.1 在 `streamWithRegistration` 层修正该快照，白名单发图在 prepared 与 plain 两条路径上都直达模型。
- 0.3.2 声明兼容 DSH 0.3.0-rc.2（对照发布包源码核实，依赖 API 两条版本线一致），`engines.dsh` 收紧为 `<0.4.0-0`，避免未来大版本盲目放行。
- 0.4.0 自动读图三保险：占位符强指令、`listModels` 视觉标注、`vision_read_image` 工具。占位符中的 provider 按「注册的提供商清单里广告该模型的第一个 provider」动态解析（带 `provider/model` 的配置项直接用）；解析失败时占位符降级为让模型自查 `list_subagent_models`，禁止项仍然保留。`vision_read_image` 会把图片重新提交给附件服务入库（内容寻址，同一张图通常命中已有对象、不产生重复存储）。
- 注意：npm 上另有一个**无 scope 的同名市场插件** `dsh-image-bridge`（描述为「Read images through a dedicated vision subagent…」），与本包（`@jacksun1994/dsh-image-bridge`）无关；它在 DSH 0.3.x 上要用其 0.2.7+（engines 放宽到 `<0.4.0-0`），或直接换装本包。
- 白名单视觉恢复假设官方 API 确实支持该模型的图像输入（`deepseek-flash` 官方文档已声明原生多模态）；若某个白名单模型实际不支持图像，带图请求会得到 API 侧报错——把它从 `visionModels` 里移除即可回到占位符模式。
- 模型选择器可能因此把纯文本模型也标成"可发图"，这是预期行为（发送链路已改为"受理 + 占位符增强"）。
- 若 DSH 未来移除图片降级逻辑，纯文本模型会真正收到 image 内容并可能报错——届时本插件应停用。

## 许可

MIT
