# @oai404iao/pi-codex-tools

## 0.4.3

### Patch Changes

- e7a5e43: 请一起升级 Core、Tools 和 Runtime。Runtime 4.1.0 移除了旧版 Core 和 Tools 依赖的音频校验模块，混装可能导致扩展无法加载。`read_audio` 直接编码原文件，无需本地解码器。历史录音不再改变请求错误、传输重试或压缩回退。
- Updated dependencies [e7a5e43]
  - @oai404iao/pi-codex-runtime@4.1.0

## 0.4.2

### Patch Changes

- 0ab7632: Use Pi's built-in read path resolution for read_audio, including attachments outside the workspace. Remove audio-only platform and project trust checks and report file access errors separately from decoding errors.
- Updated dependencies [0ab7632]
  - @oai404iao/pi-codex-runtime@4.0.2

## 0.4.1

### Patch Changes

- 374c6e9: 支持通过 Responses 发送用户音频附件和工具录音。OpenAI 与 Codex 订阅的 GPT-6.3 Astra 默认支持音频输入。受信任的 Linux 工作区默认启用 `read_audio`，可设置 `readAudio: false` 关闭。会话保存完整录音，反代和网关会收到请求中的音频。
- Updated dependencies [374c6e9]
  - @oai404iao/pi-codex-runtime@4.0.1

## 0.4.0

### Minor Changes

- 7925c8a: Move `config.json` and `models.json` from `extensions/pi-codex-minimal-tools/` to `extensions/pi-codex/` under your Pi agent directory. The runtime no longer reads the old directory. Remove the nine obsolete settings listed in the configuration guide and delete `responses.endpoint`. Pi's model `api` now determines the protocol.
  
  Upgrade runtime, core and tools together for broker ABI v5. Use the shared native `/codex` menu instead of `/codex-minimal-tools` and `/codex-minimal-tools:doctor`. The menu saves only overrides and updates active tools in the current session. The web search and image generation guides now point to `/codex`.

### Patch Changes

- Updated dependencies [a14db72]
- Updated dependencies [7925c8a]
- Updated dependencies [c36b316]
  - @oai404iao/pi-codex-runtime@4.0.0

## 0.3.1

### Patch Changes

- c36b316: Document how to load core and tools together in place of the retired bundle. Update diagnostics and schema labels while keeping existing configuration paths and commands.
- 75dbed5: Prefer `apply_patch` for targeted edits and small new files while keeping shell commands and scripts available for bulk or generated changes.

## 0.3.0

### Minor Changes

- 3c4af3c: This release removes `/fast` and `fastMode`. Use `/service_tier` and `config.json`'s `service_tier` to choose `auto`, `default`, `flex`, `priority`, or `ultrafast`. The default omits the request field. Set local pricing multipliers in model profiles with `serviceTierCostMultipliers`.
  
  Update the runtime, core, tools, wrappers, and subagent dependency floors together so the Responses shim and subagents share the same service tier state.

### Patch Changes

- Updated dependencies [3c4af3c]
  - @oai404iao/pi-codex-runtime@3.2.0

## 0.2.2

### Patch Changes

- 5ffd9c0: Allow compatible Codex packages to be updated independently. The runtime broker
  recognizes compatible runtime copies; consumers declare numeric compatibility
  ranges beginning with this generation instead of requiring identical package versions.
- Updated dependencies [5ffd9c0]
  - @oai404iao/pi-codex-runtime@3.1.2

## 0.2.1

### Patch Changes

- c14138a: Honor a retryable WebSocket error's full Retry-After before handing it to Pi to retry. Align Codex tool declarations and image guidance with Pi codemode, and report tool outcomes to Pi without changing Responses replay fields.
  
  Match Codex's hosted web search declaration and omit extra response includes. Set `webSearch.mode` in `config.json` to choose the shared default for hosted and standalone search (`live` when omitted). Only standalone search supports a model-level override.
- Updated dependencies [c14138a]
  - @oai404iao/pi-codex-runtime@3.1.1

## 0.2.0

### Minor Changes

- cc5ccc6: **Breaking change:** Require Pi 1.5.2 or newer. Pi 1.5.2 is the only tested host version; older Pi releases are no longer supported. Upgrade Pi before upgrading these packages.

### Patch Changes

- bd4efeb: Render apply_patch previews and results together inside Pi’s standard tool background and padding.
- Updated dependencies [89b1c79]
- Updated dependencies [cc5ccc6]
  - @oai404iao/pi-codex-runtime@3.1.0

## 0.1.2

### Patch Changes

- 5c4c696: Hide native read declarations alongside edit/write while apply_patch is enabled, preserving callable tools and restoring declarations when patch is disabled.
- 5bc12b5: Update the Pi development target to 1.4.0 and refresh development dependencies while retaining support for Pi 1.2.0.
- Updated dependencies [02f8024]
- Updated dependencies [5bc12b5]
  - @oai404iao/pi-codex-runtime@3.0.2

## 0.1.1

### Patch Changes

- 2173aa4: 参考 Pi 的任务导向结构重写中文使用与维护文档，补齐配置、接口、迁移与安全边界，并修正过期说明。
- ea12036: Refresh workspace development dependencies and update the Codex WebSocket dependency; retain the existing Pi baseline and undici version.
- Updated dependencies [2173aa4]
- Updated dependencies [ea12036]
  - @oai404iao/pi-codex-runtime@3.0.1

## 0.1.0

### Patch Changes

- Release the first non-prerelease Codex tools version, 0.1.0, with the verified
  patch, web-search and standalone image-generation architecture. Preserve the
  runtime-only dependency boundary and update consumers to exact stable pins.

## 0.1.0-alpha.1

### Minor Changes

- 64cc7e5: Move patch, web search and standalone image generation to the configurable
  `pi-codex-tools` implementation. Core now installs only the Responses engine;
  core-only users must also load tools to retain patch. The default bundle still
  composes the complete experience; the old web/image entries select only their
  own capability and share the tools implementation.

  Keep the existing configuration paths and per-model selection. New global
  `applyPatch` and `webSearch` booleans join `imageGeneration` as independent
  default-on gates. Legacy model overrides are applied first, then intersected
  with these gates and the loaded engine's actual capabilities.

  Decouple Standard/Lite formatting, Codex request enhancements, transport and
  native compaction. Preserve mandatory Lite signals and restrictions without
  enabling Codex identity metadata, changing authentication or selecting another
  endpoint. Separate opaque checkpoint replay protection from compaction
  generation. Keep exact profile identity and explicit historical migrations.

  Broker ABI v2 rejects older/incompatible brokers, snapshots owned protocol
  descriptions for normal/prewarm/compaction requests, and never rewrites a
  third-party tool just because its name is apply_patch.

  The new tools workspace is prepared on the local bootstrap track for a separate
  manual first publication. Guarded publication remains disabled for tools until
  verified bootstrap and a separately reviewed activation; consumers publish later.

### Patch Changes

- Updated dependencies [64cc7e5]
  - @oai404iao/pi-codex-runtime@3.0.0
