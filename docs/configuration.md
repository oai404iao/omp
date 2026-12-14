# 配置

OMP 使用 Pi 的宿主配置，同时各扩展保留自己的配置契约。
**Pi 的模型定义、Codex 模型 profile、子代理角色是三种不同对象**，不能把它们放进同一份 `models.json`。

## 先确认配置归属

| 要修改什么 | 位置与说明 |
| --- | --- |
| Pi 加载哪些包、默认模型、工具或 MCP | Pi 的 agent 目录及项目 `.pi/`；遵循宿主信任和优先级规则 |
| Codex 全局开关 | `<codex-agent-dir>/extensions/pi-codex/config.json` |
| Codex 每模型行为 | 同目录 `models.json`，由 runtime 的 schema/catalog 解释 |
| 子代理角色、模型和工具上限 | [subagent 配置](../pi-extensions/pi-subagent/README.md)，不是 Codex 的 `models.json` |
| pi-notify 的通道及 Telegram 凭据 | [pi-notify 配置](../pi-extensions/pi-notify/README.md)，均在 `extensions/pi-notify/config.json` |

Pi 的个人 `settings.json` 和受信任项目 `.pi/settings.json` 控制资源加载。
这并不意味着每个扩展的自有配置都支持项目覆盖。
宿主配置详见 [Pi Configuration](https://github.com/earendil-works/pi/blob/v1.5.2/packages/coding-agent/docs/configuration.md)。

## 找到 Codex 实际读取的目录

Runtime 的 `piUserDir()` 按下列顺序解析 `<codex-agent-dir>`：

1. 非空 `PI_CODING_AGENT_DIR`，支持 `~` 展开。
2. 已存在的 XDG 目录：设置了 `XDG_CONFIG_HOME` 时使用其下 `pi/agent`，否则使用 `~/.config/pi/agent`。
3. 回退 `~/.pi/agent`。

为避免宿主与插件目录选择不同，需要自定义路径时显式设置 `PI_CODING_AGENT_DIR`。
Codex 的 `loadSettings(cwd)` 不读取项目覆盖；当前工作目录不是选择这份配置的依据。

运行 `/codex doctor` 或 `/codex status` 查看两个文件的实际路径、是否存在、当前模型和工具状态。没有文件时，插件使用默认设置和内置模型目录。
不要创建 `extensions/pi-codex-core/` 等平行配置目录。Schema 和默认 catalog 由 runtime
统一维护，入口见 [runtime README](../pi-extensions/pi-codex-runtime/README.md)。

## 在当前会话中修改配置

单独加载 core、tools、搜索或图像入口都能使用 `/codex`。多个入口共用一个菜单。

- 在全局设置中修改常用项，选择 Save & Apply，核对变更后确认。`service_tier` 设置默认档位。core 的 `/service_tier` 只改当前会话，优先于默认值。
- 在模型列表选择当前模型，或按 `provider/model` 添加自定义条目。可改 `enabled`、选择或清除父项 `extends`。预览只显示要写入的覆盖，不复制父项和默认值。重置会删除该模型的用户条目。
- 高级配置只供查看。请直接在 `config.json` 编辑 `endpoint_config`，在插件的 `models.json` 编辑 `responses`、`tools`、`compaction` 和 `serviceTierCostMultipliers`。

确认后，插件以 `0600` 权限原子写入对应文件，保留未修改的设置和 `$schema`。插件不会覆盖损坏的 JSON。当前会话的下一次请求或工具调用就使用新设置，无需 `/reload`。

## 修改常用开关

以下是 `config.json` 的有效 JSON 示例，仅关闭图像生成并强制 SSE：

```json
{
  "imageGeneration": false,
  "webSocketEnabled": false
}
```

| 字段 | 默认值 | 作用 |
| --- | --- | --- |
| `enabled` | `true` | 总开关；关闭后优先于工具和模型 profile 开关 |
| `autoEnable` | `true` | 包工具的自动启用策略，不等于注册表权限或沙箱 |
| `applyPatch` | `true` | 补丁全局开关 |
| [`webSearch`](../pi-extensions/pi-codex-runtime/README.md#configuration) | `{ "mode": "live" }` | 搜索全局开关及共用默认模式 |
| `imageGeneration` | `true` | 图像生成全局开关，不影响图像输入、历史回放或其他能力 |
| `webSocketEnabled` | `true` | `false` 强制 Responses SSE，同时关闭 WS 预热 |
| `codexRequestExtensions` | `true` | 可选 Codex 身份、请求元数据等增强；不是 Lite/压缩总开关 |
| `service_tier` | `null` | 未设置会话覆盖时的 Responses 默认档位。`null` 省略请求字段 |

关闭工具后，插件立即从活动列表移除它，阻止新任务或请求，保留历史回放。已注册的定义在下次 `/reload` 时卸载。全局开关不能给未知模型添加能力。

完整字段、图像路径、端点白名单和模型覆盖请查各包 README、runtime schemas 与
[配置参考](../pi-extensions/pi-codex-runtime/reference/configuration.md)。参考文件保留来源记录；
遇到旧示例与当前 schema 不一致时，对照[迁移说明](codex-wire-alignment.md)，不要复制已删除选项。

## 分清独立的模型选项

Standard/Lite 请求格式、可选 Codex 增强、SSE/WS 传输、Pi/native 压缩是独立选择。
端点 `responsesMode` / `transport` 白名单验证真实支持，不负责选择另一套实现。
`codexRequestExtensions:false` 不切换认证、不改端点，也不禁用已选择能力所必需的 Lite
格式、传输信号或原生压缩字段。

维护中的 OpenAI route 是 `openai`，使用 Pi 的 API key 或 ChatGPT OAuth 与解析后的地址。
`openai-codex` 是冻结的兼容路径，不是自动 OAuth 回退。
精确模型 ID 决定 profile；不要用模型家族通配或相近名称推断支持。

## 升级旧配置

插件不再读取旧扩展目录，也不会自动迁移文件。请按下表在 `extensions/pi-codex/` 重建需要的设置。保留原有的 `<agentDir>/pi-codex-minimal-tools/installation_id`。旧命令没有别名，请改用 `/codex` 或 `/codex doctor`。

插件会报告并忽略九个旧全局字段。各字段的替代项见 [runtime 迁移表](../pi-extensions/pi-codex-runtime/README.md#从旧配置迁移)。以下两种危险配置仍会阻止执行。

| 旧配置 | 处理 |
| --- | --- |
| 图像 `"hosted"` | 显式改成 `"standalone"`，不提供 hosted 图像执行 |
| `directImageApiFallback:true` | 删除该字段，否则插件禁用生图 |
| `compactionMode:"responses-compact"` | 插件阻止请求。删除该字段，在模型条目的 `compaction` 选择 `"responses"` 或 `"pi"` |
| `responses.endpoint` | 删除。插件报告并忽略该字段，按 Pi 模型的 `api` 选择协议 |
| `systemPromptPlacement:"instructions"` | 删除。默认值为 `"developer"`，插件会报告并纠正旧值 |

不要通过清空不透明检查点或修改 provider/model/profile 身份来绕过迁移错误。
详见[协议迁移](codex-wire-alignment.md)和[排查问题](troubleshooting.md)。

<a id="notification-migration"></a>

### 从旧 Telegram 通知切换到 `pi-notify`

`pi-telegram-notify` 不再随 OMP 源码维护，已发布的 npm 版本仍保留。
要保留 Telegram 通知，按 [`pi-notify` 配置](../pi-extensions/pi-notify/README.md#环境与配置)，
将旧 `extensions/pi-telegram-notify/config.json` 中的 Telegram 字段迁到新配置的 `telegram` 对象，
将 `channel` 设为 `telegram`（仅 Telegram）或 `both`（也启用本地通知）。
新插件不会自动读取或修改旧配置。启用新插件后停用旧插件，避免重复发送。
