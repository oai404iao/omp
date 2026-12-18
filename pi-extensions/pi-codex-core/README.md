<a id="pi-codex-core"></a>

# @oai404iao/pi-codex-core

为 Pi 的精确模型 profile 提供 Codex Responses 引擎：Standard/Lite 请求格式、SSE/WebSocket、连接预热、安全续传、原生压缩，以及状态诊断和 `/service_tier` 命令。

适合只需要传输/压缩增强，或想自己组合工具的用户。**core 不注册 `apply_patch`、`web_search` 或 `image_generation`。** 需要这些工具时另加 [tools](https://github.com/oai404iao/omp/tree/main/pi-extensions/pi-codex-tools#readme)。本地看图使用 Pi 原生 `read`。

要求 Node.js ≥22.19.0、Pi ≥1.5.2；仅验证 Pi 1.5.2。

## 安装与加载

验证本仓库源码时，在仓库根目录安装锁定依赖，再加载本包：

```bash
pnpm install --frozen-lockfile --ignore-scripts
pi -e ./pi-extensions/pi-codex-core
```

`-e` 只作用于本次调用，不保存设置。长期加载本地工作树可使用：

```bash
pi install /absolute/path/to/omp/pi-extensions/pi-codex-core
```

重启 Pi 或执行 `/reload`。本地路径不会复制包，也不会替你安装工作区依赖。注册表预发行版可用 `pi install npm:@oai404iao/pi-codex-core@next`，但它与本工作树不一定相同；源码修改不会自动发布。

core 只依赖共享 runtime 和传输库，不依赖 tools 或兼容外观包。兼容的重复安装通过 broker 去重；各入口需兼容 broker ABI v5。不要与不支持 broker 的旧单体混装。

## 开始使用

1. 在 Pi 执行 `/login openai`，选择 API key 或 ChatGPT OAuth。
2. 通过 `/model` 选择 Pi 已有且有明确 profile 的模型。
3. 用 `/codex` 配置模型和全局设置，用 `/codex doctor` 检查实际 profile、传输与能力。

插件不注册替代模型，也不根据模型名猜能力。未知/禁用 profile 使用 Pi 原生实现。`openai` 是维护中的 OpenAI provider；`openai-codex` 只是冻结的弃用兼容入口，每会话提示一次迁移，不自动搬运凭据或改写会话。

### 命令

| 命令 | 用途 |
| --- | --- |
| `/codex` | 编辑全局设置、模型 `enabled` 和 `extends`，查看高级配置与诊断 |
| `/codex doctor` 或 `/codex status` | 查看配置路径、诊断、认证状态、模型 profile 哈希和活动工具 |
| `/service_tier` | 打开档位选择器，默认选中当前档位。用 ↑↓ 选择，Enter 确认，Esc 取消 |
| `/compact` | Pi 原生命令；压缩由当前 profile 与 checkpoint 状态决定 |

各功能包共享 `/codex`。确认保存后，当前会话的下次请求使用新设置，无需 `/reload`。`/image-gen` 属于 tools。

### 服务档位

`/codex` 修改 `config.json` 中的 `service_tier` 默认值，不会清除当前会话已有的覆盖。省略或设为 `null` 时，请求省略该字段。选择器提供 `auto`、`default`、`flex`、`priority`、`ultrafast` 和 `unset`。`unset` 省略请求字段，`auto` 和 `default` 会发送对应值。

`/service_tier` 只保存当前会话的选择，支持 resume、`/reload`、分支、fork 和 clone。子代理的每次新请求都跟随主代理当前的档位。扩展在启用的 Responses shim 中发送档位，实际可用性由服务端按模型、端点和账号决定。

## 配置

core 和其他 Codex 包共用：

```text
<agentDir>/extensions/pi-codex/config.json
<agentDir>/extensions/pi-codex/models.json
```

agent 目录规则、全部字段及迁移表见 [runtime 配置说明](https://github.com/oai404iao/omp/tree/main/pi-extensions/pi-codex-runtime#configuration)。不要另建 `pi-codex-core` 配置目录。Pi 自己的 `models.json` 才定义 provider 的 API、base URL、认证和真实模型。

### 常用全局项

| 字段 | 默认值 | 作用 |
| --- | --- | --- |
| `enabled` | `true` | 是否启用引擎与压缩；仍可用 `/codex` 和 `/service_tier` |
| `webSocketEnabled` | `true` | `false` 强制 SSE 并禁用全部 WS 预热，不改模型 profile |
| `service_tier` | `null` | 未设置会话覆盖时的 Responses 默认档位 |
| `codexRequestExtensions` | `true` | 可选 Codex 身份/元数据，不控制格式、传输或原生压缩 |
| `endpoint_config` | `[]` | 按 Pi 认证解析后的 provider/base URL 声明允许的模式、传输和能力 |

要全局只用 SSE：

```json
{
  "$schema": "https://unpkg.com/@oai404iao/pi-codex-runtime/config.schema.json",
  "webSocketEnabled": false,
  "service_tier": null
}
```

要只调整一个模型，在插件 `models.json` 覆盖精确 ID：

```json
{
  "$schema": "https://unpkg.com/@oai404iao/pi-codex-runtime/models.schema.json",
  "version": 1,
  "models": [
    {
      "id": "openai/gpt-6-astra",
      "responses": {
        "mode": "standard",
        "transport": "sse",
        "websocketPrewarm": false,
        "reasoningSummary": "none"
      },
      "compaction": "pi"
    }
  ]
}
```

同 ID 深度覆盖，`extends` 可继承其他 profile，数组整体替换。provider shim 只支持 Pi `openai-responses` 和 `openai-codex-responses` API。Responses 格式、请求增强、传输和压缩是独立选项；不要用其中一个开关代替另一个。

端点声明是能力白名单，不是探测、路由或实现选择器。缺省列表继承 profile，`[]` 拒绝能力。明确的 unsupported 响应仅记录为当前会话/端点的暂时拒绝；失败仍返回错误，不自动换模式、凭据或模型。通用 404、认证失败、限流和连接错误不会误记为能力缺失。修改配置后 `/reload` 清除暂时拒绝记录。

### 默认模型差异

| profile | 引擎默认行为 |
| --- | --- |
| `openai/gpt-6.1-sol` | 继承 `openai/gpt-5.6-sol`：Lite、auto WS/SSE、预热、Responses 原生压缩，`priority` 费用倍率为 2 |
| `openai/gpt-6-astra`、`gpt-6-sol`、`gpt-6-luna` | 独立的 Standard SSE；原生压缩、预热和远程工具默认关闭 |
| 旧 `openai-codex/...` | 单独保留其冻结兼容 profile，不因相似名称获得现代 profile 的能力 |

custom patch 和 standalone web/image 的 profile 配置只有在相应 tools 能力已加载时才有工具实现。以上默认值不证明账号可访问 Lite、预留端点或指定档位，也不验证实际费用。
GPT-6.2 的默认值和生效条件见 [runtime 内置兼容性默认值](https://github.com/oai404iao/omp/tree/main/pi-extensions/pi-codex-runtime#内置兼容性默认值)。

### GPT-6 思考等级

在同一会话用 Pi `/thinking` 切换，无需另开会话或执行插件命令。模型明确声明
`compat.supportsMidConvoEffort:true` 时，Standard/Lite 按
[Codex 的追加式协议](https://github.com/openai/codex/blob/0585dcb5dbb276a78909fa8fd0b36310f16973f9/codex-rs/core/src/session/reasoning_effort.rs)
在请求 `input` 中追加 `configuration_update`，不是改写已有提示词或每轮替换顶层 effort。
例如 low → high → high → off 对支持 Off 的模型只产生 low、high、none 三次配置。
顶层 `reasoning.effort` 保持当前可见上下文最早已记录的值，已有输入前缀不变，便于 SSE 缓存和 WS 续传。

每条回复保存实际 provider effort 到 Pi 的 `providerThinkingLevel`；恢复、分支和 fork 只从当前
有效上下文重放，不读取废弃分支或使用全局切换状态。压缩后按保留下来的回复元数据建立基线；
没有旧元数据时从当前选择开始，不猜测旧会话的等级。相同有效等级不重复追加。

等级仍服从 Pi 的 `thinkingLevelMap`。维护中的 `openai` GPT-6 Astra、6.1 Sol 支持
`low/medium/high/xhigh/max`；Sol、Luna 另有 `off`（映射为 `none`）。不支持的请求由 Pi 钳制。
不把 Codex 的 UI 别名（如 ultra）直接当成已验证的 wire effort，也不改用户模型配置。

没有明确能力标记的模型继续使用请求级 effort。Pi 官方 OpenAI 路由的 ChatGPT OAuth
不接受 `configuration_update`，仍使用请求级切换；不会遇错后暗中探测、换账号或换协议。
空历史的启动预热保留原稳定前缀；预热后首次请求的等级若已改变，可能放弃该次推测续传。

## 传输、预热与续传

| `responses.transport` | 行为 |
| --- | --- |
| `sse` | 只用 HTTP 流 |
| `websocket` | 复用 WS；请求是上一逻辑请求的精确前缀扩展时，安全使用 `previous_response_id` 增量 |
| `websocket-cached` | 兼容别名，与 websocket 使用相同的安全续传规则 |
| `auto` | 优先 WS 并重试暂时 WS 错误。HTTP 426 升级拒绝可使当前会话改用 SSE；在收到任何响应文本帧之前遇到 WS 1009（消息过大），只为本次请求改用 SSE |

两种回退都要求端点允许 SSE；其他请求错误、输出或上下文限制和连接故障不会自动换传输。流内的 `error` 和 `response.failed` 优先采用有效的错误内层 `Retry-After`，其次才用事件外层的值。普通模型请求遇到带有效等待提示的可重试 WS 错误时，在 OMP 内等足服务端要求（可取消），然后将错误交给 Pi 按自己的策略重试。OMP 在这条路径不自行重发；Pi 的退避时间另算。SSE 和原生压缩沿用各自的重试策略。

启用 `responses.websocketPrewarm` 后，每次会话启动（含 resume/fork）后台安排一次 `generate:false` 最佳努力预热，不阻塞初始化。只发送稳定的 developer/工具前缀，**不发送恢复的聊天历史或待发用户消息**。首个真实请求会消费尚未结束的启动预热句柄；预热超时/失败不会在每条消息上反复重试。

当 Pi 原生 `codemode` 或 `tool_search` 处于 active 状态时，core 跳过推测式 WS 预热，因为 Pi 不公开最终的 `prepareLoadout` 工具投影。这个按内置名称的保护不覆盖任意第三方同类 hook。

## 原生压缩与历史会话

`compaction:"responses"` 只通过当前 SSE/WS 的 Responses `compaction_trigger` 生成原生 checkpoint。旧 unary `/responses/compact` 客户端已移除，`responses-compact` 旧配置必须迁移。

原生 checkpoint 是不透明状态，不是可单独发送的文字摘要。v4 用 checkpoint 替换压缩前的模型上下文，原始会话/UI 历史仍保存。checkpoint 中额外保留的用户历史有大小预算；图片必须完整放得下，不截断图片内容。回放检查原 provider、model、API 和有效 profile；不兼容时保留 checkpoint 并拒绝继续，绝不拿占位文本假装摘要。

- 改为 `compaction:"pi"` 只改变以后如何生成摘要，不丢弃兼容的原生 checkpoint。
- 仅从 Responses 生成策略改成 Pi，或关闭可选 Codex 元数据，可保持符合保护规则的回放；旧精确 `:wire-off` 缓存后缀会规范化。
- 少数旧内置 profile 哈希有经过审查的迁移白名单；自定义、旧覆盖、未知或后来再次变更的 profile 不能绕过检查。
- 旧 checkpoint 若被其他 context handler 改变边界，会停止而非猜测或恢复已过滤内容。在原模型执行 `/compact` 迁移；重压缩失败保留原 checkpoint。
- 旧扩展不能回放 v4。含原生压缩的会话按敏感数据管理，不要手工改 JSON 重新标记 provider/model。

**与 codemode/tool-search 同时使用：** 没有原生 checkpoint 时，压缩可退回 Pi 文本摘要；已有 checkpoint 时保留并拒绝重压缩。禁用两个编排工具后在原模型重试 `/compact`，或回到 checkpoint 之前的分支。

## 请求与集成契约

- **身份与认证：** 请求遵循 Codex `5a314017` 的 developer 前缀和线程范围确定性 ID；Lite 仅在需要时加入 `additional_tools`。SSE/WS 使用相同的身份/执行元数据快照，WS 保留传输专用字段。Pi 认证、刷新、有效 base URL 及显式 header 抑制始终优先。zstd 仅用于已验证官方路由且已有准备好的 OAuth 凭据。
- **关闭可选增强：** `codexRequestExtensions:false` 保留 Standard/Lite、工具/回放和原生压缩，只停生成可选元数据并隔离 WS 缓存。Lite 的必要信号、namespace、`reasoning.context` 和禁 hosted/并行限制仍在，不会静默降级。
- **采样：** Standard OpenAI Responses 按“Pi 模型默认值 → 钳制后的 Pi thinking level 覆盖 → 请求 `samplingParams`”逐键合并。thinking-level 键用 Pi 名称，不用 provider effort 名称。不能覆盖 envelope、工具、认证、身份、缓存或协议控制；`max_output_tokens` 必须受支持且为有限正数，最小发送 16。ChatGPT 订阅请求忽略 temperature 和输出 token 上限；Lite 只合并 temperature。旧 `openai-codex` 采样行为不变。
- **原始事件：** SSE 和 WS 都按流顺序将解析后的 provider 事件交给 Pi `provider_stream_event`，再做规范化；不是原始 HTTP 字节。
- **Grammar 工具：** 支持 grammar 的模型可在 Standard/Lite、SSE/WS 使用通用 constrained-sampling 工具与规范参数，支持 JSON/grammar 历史切换。tools 通过经所有权验证的 broker 描述符贡献 custom 声明与输入字段映射；core 不加载 grammar 资产、执行器或 renderer，也不改写无关同名工具。
- **历史工具：** 能解析旧 web/image item 不表示启用了那些端点。未知 profile 或未安装能力不会通过回放获得网络执行权限。

## 故障排查

| 现象 | 检查方法 |
| --- | --- |
| 装了 core 却没有补丁/搜索/图片 | 这是预期隔离；安装 tools |
| profile 有配置但引擎未激活 | doctor 检查精确 ID、`enabled`、Pi API 类型和实际认证端点 |
| `endpoint policy` 尚未解析 | 首个请求前正常；列表不会为了显示而额外刷新认证 |
| WS 不预热或使用 SSE | 检查全局 WS 开关、profile、端点白名单以及 active codemode/tool-search |
| 切模型后不能继续 | 检查不透明 checkpoint 身份；恢复原设置、导航回压缩前或开始新会话 |
| 同时加载包时报版本错误 | 更新仍使用旧 broker 的入口；不要与旧单体混用 |

不要把诊断成功或离线测试成功当成真实服务权限验证。Responses Lite 属于内部兼容路径，不是 OpenAI 支持的公共 API，服务端变化可能使其失效。扩展在 Pi 进程权限下运行，不提供额外沙箱。

## 开发、参考与许可

从仓库根目录运行：

```bash
pnpm --filter @oai404iao/pi-codex-core run check
pnpm run test:codex-composition
pnpm run test:codex-packages
```

行为测试和传输 fixture 归本包所有，使用模拟 HTTP/loopback，无需真实凭据。`./internal/*` 是内部接线，不是稳定 API。`reference/` 不随 tarball 提供，下列为仓库链接：

- [Standard Responses](https://github.com/oai404iao/omp/blob/main/pi-extensions/pi-codex-core/reference/responses-standard.md)、[Responses Lite](https://github.com/oai404iao/omp/blob/main/pi-extensions/pi-codex-core/reference/responses-lite.md)
- [Wire 对齐与迁移](https://github.com/oai404iao/omp/blob/main/docs/codex-wire-alignment.md)、[包组合](https://github.com/oai404iao/omp/blob/main/docs/codex-packages.md)
- [补丁协议](https://github.com/oai404iao/omp/blob/main/pi-extensions/pi-codex-tools/reference/apply-patch-protocols.md)、[补丁行为](https://github.com/oai404iao/omp/blob/main/pi-extensions/pi-codex-tools/reference/apply-patch-behavior.md)
- [LICENSE](LICENSE)、[第三方声明](THIRD_PARTY_NOTICES.md)

## 原生音频输入

`createAudioMessage(ctx, clips, question?)` 供插件调用，返回可传给 `pi.sendMessage` 的消息，不自动发送。`clips` 是按顺序排列的 `{ type: "audio", mimeType, data }`，`data` 只放原始字节的标准 Base64。不提供音频命令，也不转写。

在已启用 OMP Responses 的模型上，用户附件与工具结果共用模型的 `audio` 输入能力。Pi 1.5.2 的 `input` 只列出 `text` 和 `image`，因此 OMP 为 `openai/gpt-6.3-astra` 和 `openai-codex/gpt-6.3-astra` 补充了音频能力。其他支持音频的模型可在 OMP `models.json` 的对应条目中设置 `responses.audioInput: true`，子模型不继承此项。若模型已在 `input` 中声明 `audio`，无需补充。

音频不按地址筛选。使用反代或自建网关时，录音会发往实际请求地址。模型声明不保证服务端接受录音。

WAV 支持 PCM。MP3、M4A、WebM 和 Ogg 需要本机 `/usr/bin/prlimit` 和 `/usr/bin/ffmpeg`。M4A 还需要 `/usr/bin/python3` 提供 Linux `memfd_create` 和 FFmpeg 的 `fd` 协议，以便在内存中回读尾部索引。解码器只读标准输入，拒绝带视频或多条音轨的文件，按 16 位 PCM 帧计量，上传仍用原文件。每段最多 20 分钟，含前缀的 data URL 最多 50 MiB，完整活动请求的解码估算合计最多 64 MiB。服务端计量可能不同。

会话在 `omp.audio.v1` 用户消息或 `read_audio` 工具结果的 `details` 保存完整录音。首次自定义消息不保证立即刷盘。JSONL、原生压缩检查点、`/debug`、导出和 JSON 事件都可能含录音。Pi 文本摘要不保留声音，原生压缩也可能舍弃放不下的片段。切换模型后若仍有录音，请切回支持音频的模型、从附件前分支或新开会话。
