# @oai404iao/pi-codex-core

## 4.0.2

### Patch Changes

- e7a5e43: 请一起升级 Core、Tools 和 Runtime。Runtime 4.1.0 移除了旧版 Core 和 Tools 依赖的音频校验模块，混装可能导致扩展无法加载。`read_audio` 直接编码原文件，无需本地解码器。历史录音不再改变请求错误、传输重试或压缩回退。
- Updated dependencies [e7a5e43]
  - @oai404iao/pi-codex-runtime@4.1.0

## 4.0.1

### Patch Changes

- 374c6e9: 支持通过 Responses 发送用户音频附件和工具录音。OpenAI 与 Codex 订阅的 GPT-6.3 Astra 默认支持音频输入。受信任的 Linux 工作区默认启用 `read_audio`，可设置 `readAudio: false` 关闭。会话保存完整录音，反代和网关会收到请求中的音频。
- Updated dependencies [374c6e9]
  - @oai404iao/pi-codex-runtime@4.0.1

## 4.0.0

### Major Changes

- 7925c8a: Move `config.json` and `models.json` from `extensions/pi-codex-minimal-tools/` to `extensions/pi-codex/` under your Pi agent directory. The runtime no longer reads the old directory. Remove the nine obsolete settings listed in the configuration guide and delete `responses.endpoint`. Pi's model `api` now determines the protocol.
  
  Upgrade runtime, core and tools together for broker ABI v5. Use the shared native `/codex` menu instead of `/codex-minimal-tools` and `/codex-minimal-tools:doctor`. The menu saves only overrides and updates active tools in the current session. The web search and image generation guides now point to `/codex`.

### Patch Changes

- Updated dependencies [a14db72]
- Updated dependencies [7925c8a]
- Updated dependencies [c36b316]
  - @oai404iao/pi-codex-runtime@4.0.0

## 3.2.1

### Patch Changes

- b2b17f0: Open Pi's native session tier picker with `/service_tier` instead of typing a tier argument. The picker highlights the current tier. Press Enter to confirm or Esc to cancel.
- c36b316: Document how to load core and tools together in place of the retired bundle. Update diagnostics and schema labels while keeping existing configuration paths and commands.

## 3.2.0

### Minor Changes

- 3c4af3c: This release removes `/fast` and `fastMode`. Use `/service_tier` and `config.json`'s `service_tier` to choose `auto`, `default`, `flex`, `priority`, or `ultrafast`. The default omits the request field. Set local pricing multipliers in model profiles with `serviceTierCostMultipliers`.
  
  Update the runtime, core, tools, wrappers, and subagent dependency floors together so the Responses shim and subagents share the same service tier state.

### Patch Changes

- Updated dependencies [3c4af3c]
  - @oai404iao/pi-codex-runtime@3.2.0

## 3.1.2

### Patch Changes

- 5ffd9c0: Allow compatible Codex packages to be updated independently. The runtime broker
  recognizes compatible runtime copies; consumers declare numeric compatibility
  ranges beginning with this generation instead of requiring identical package versions.
- Updated dependencies [5ffd9c0]
  - @oai404iao/pi-codex-runtime@3.1.2

## 3.1.1

### Patch Changes

- c14138a: Honor a retryable WebSocket error's full Retry-After before handing it to Pi to retry. Align Codex tool declarations and image guidance with Pi codemode, and report tool outcomes to Pi without changing Responses replay fields.
  
  Match Codex's hosted web search declaration and omit extra response includes. Set `webSearch.mode` in `config.json` to choose the shared default for hosted and standalone search (`live` when omitted). Only standalone search supports a model-level override.
- Updated dependencies [c14138a]
  - @oai404iao/pi-codex-runtime@3.1.1

## 3.1.0

### Minor Changes

- cc5ccc6: **Breaking change:** Require Pi 1.5.2 or newer. Pi 1.5.2 is the only tested host version; older Pi releases are no longer supported. Upgrade Pi before upgrading these packages.

### Patch Changes

- 89b1c79: - Fall back to SSE on an early WebSocket size rejection when auto transport and endpoint policy allow it. Preserve Retry-After advice from both Responses error event shapes, and count retained media toward native compaction's history budget.
  - Add exact Standard SSE profiles for `openai/gpt-6.2-astra` and `openai/gpt-6.2-sol`. Pi must provide the model descriptors; the extension does not register either model.
- d4824aa: Raise the minimum `undici` version to 8.12.4 to include its security fixes.
- Updated dependencies [89b1c79]
- Updated dependencies [cc5ccc6]
  - @oai404iao/pi-codex-runtime@3.1.0

## 3.0.2

### Patch Changes

- 69184b3: Update the audited undici proxy transport baseline to 8.12.3 and adapt its dispatcher for Node's built-in fetch so proxied SSE requests preserve headers and response bodies.
- 02f8024: Honor Pi model thinking-level capabilities and preserve Off in startup prewarm. Support Codex-style append-only configuration updates for models declaring mid-conversation effort support, keep request baselines stable, and replay persisted effort annotations across session restoration and branching.
- 5bc12b5: Update the Pi development target to 1.4.0 and refresh development dependencies while retaining support for Pi 1.2.0.
- Updated dependencies [02f8024]
- Updated dependencies [5bc12b5]
  - @oai404iao/pi-codex-runtime@3.0.2

## 3.0.1

### Patch Changes

- 2173aa4: 参考 Pi 的任务导向结构重写中文使用与维护文档，补齐配置、接口、迁移与安全边界，并修正过期说明。
- ea12036: Refresh workspace development dependencies and update the Codex WebSocket dependency; retain the existing Pi baseline and undici version.
- Updated dependencies [2173aa4]
- Updated dependencies [ea12036]
  - @oai404iao/pi-codex-runtime@3.0.1

## 3.0.0

### Major Changes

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

## 2.0.0

### Major Changes

- 9fe21e3: Require Pi 1.2.0; remove support for Pi 0.99.1. Upgrade the host Pi installation
  before loading these packages; there is no older-SDK fallback.

  Preserve strict child tool ceilings across MCP discovery and cold resumes,
  handle custom-run startup and cancellation safely, suppress cancelled
  notifications and custom-run Telegram delivery, and align Responses sampling
  and core renderer padding with the new SDK contracts.
- 5f0d0b4: Remove the redundant local image viewer and its configuration. Use Pi’s native read tool for local image inspection; retain image input and image generation.

### Patch Changes

- a80379d: Preserve selected native edit/write tools when apply_patch is active. Hide their
  model-facing declarations through Pi's prepareLoadout API instead of physically
  deactivating them, so tree navigation, reload and resume retain the user's tool
  selection without in-memory restoration receipts. Keep prewarm and compaction
  snapshots aligned with the owned patch projection; explicitly disabled tools
  remain disabled.
- d250a74: Use pnpm for development scripts and document frozen-lockfile installation.
- Updated dependencies [9fe21e3]
- Updated dependencies [a80379d]
- Updated dependencies [d250a74]
- Updated dependencies [5f0d0b4]
  - @oai404iao/pi-codex-runtime@2.0.0

## 1.0.0

### Major Changes

- 3b07cbf: Align Codex request identity, metadata, Responses envelopes, WebSocket prewarm,
  search context/policy and image parameters with upstream revision 5a314017.
  Preserve Pi authentication and privacy boundaries without fabricating Codex
  telemetry or attestation.
  
  Remove hosted image generation, direct Images fallback and unary
  `responses-compact` execution. Explicit old configurations require migration;
  historical image outputs and opaque compaction replay remain supported.

### Minor Changes

- 7edbf75: Keep `/fast` selections in the session rather than rewriting the configured
  new-session default. Restore selections on resume/reload and branch navigation.
  Subagent requests dynamically follow the main agent's Fast selection, including
  followups and sessions with OpenAI wire identity disabled.

### Patch Changes

- Updated dependencies [3b07cbf]
- Updated dependencies [7edbf75]
  - @oai404iao/pi-codex-runtime@1.0.0

## 0.5.0

Final model defaults: `openai/gpt-6.1-sol` uses the GPT-5.6 Sol Lite profile
described below, superseding its initial Standard profile in this release.
The other modern GPT-6 profiles remain Standard.

### Minor Changes

- 2632cb0: Add the default-on codexRequestExtensions wire-enhancement gate and exact
  provider/auth-resolved-base-URL endpoint_config capability allowlists.
  Preserve Standard hosted/standalone tools while blocking incompatible Lite and
  opaque-checkpoint transitions. Explicit unsupported protocol responses warn and
  disable only the affected mode for the current session/endpoint, with no automatic
  provider/implementation fallback or persistent configuration changes.
- 2632cb0: Add exact Standard Responses profiles for openai/gpt-6.1-sol, gpt-6-astra,
  gpt-6-sol and gpt-6-luna from pinned Pi 0.99.1 metadata. Enable local custom
  patch and image viewing without inferring remote tool, compaction, WebSocket
  or Fast support. Standard OpenAI reasoning clamps use Pi's public implementation.
  Keep legacy Codex profiles frozen and document explicit authentication, model,
  endpoint-capability and opaque-checkpoint migration boundaries.
- 2632cb0: Provide structured script results for patching, standalone search and image
  generation while keeping hosted and subagent tools model-only. Child sessions
  load native codemode/tool-search through the inherited builtin policy, preserve
  hard registry ceilings and deferred discoveries across cold resumes, and report
  nested trace IDs without double-counting usage. Child codemode does not expose
  classifier/model calls; built-in MCP is not injected.

  Skip speculative prewarm with native codemode/tool-search active. In that state,
  use Pi text compaction only without an opaque native checkpoint; otherwise
  preserve the checkpoint and refuse recompaction rather than guessing the
  request tool projection. Disable both tools and retry on the original model,
  or navigate before the checkpoint.
- 2632cb0: Require Pi 0.99.1. Keep hosted Codex tools, image viewing, and all subagent
  delegation/control tools model-only; allow active standalone Codex tools through
  native codemode. Follow model changes without reactivating manually disabled
  tools, and reject hosted placeholder execution as an error. Handle Pi's explicit
  prompt dispositions without accepting a handled input as a child task.

  This does not enable codemode/MCP, add model profiles, or change authentication.
- 2632cb0: Follow Pi's native OpenAI authentication and API routing, including ChatGPT OAuth
  request-field compatibility and resolved base URLs for auxiliary requests.
  Treat openai-codex as deprecated compatibility without migrating credentials or
  history. Outside that legacy provider, apiKeyMode and responses.endpoint no longer
  override Pi's API/base URL. Explicit direct image fallback now uses the selected
  provider's Pi authentication instead of a separate environment key/account.

### Patch Changes

- 92c0a63: Make the Codex bundle composition-only while preserving its default and
  subagent-inline exports and existing configuration paths. Remove private source
  forwards and duplicate schemas/assets; runtime owns canonical schemas and
  catalog, and core owns the grammar. Move behavioral tests, protocol references,
  preview assets and source/license documentation to their owners, with
  cross-package regression tests at repository root. Retain upstream fingerprints
  and enforce the thin bundle through architecture, license and tarball checks.
- 92c0a63: Fix Codex SSE cancellation after response headers, flush residual EOF frames,
  and preserve CRLF/Unicode across chunk boundaries. Reject unsuccessful terminal
  responses before emitting done or retaining WebSocket continuation state, and
  distinguish output-token limits from other incomplete responses.

  Honor explicit SSE maxRetries, Retry-After and maxRetryDelayMs while retaining
  the default three retries and non-retryable HTTP error handling. Release retry
  sleep abort listeners after settlement.

  Account for cache-write tokens and clamp fresh input usage. Backfill late
  encrypted reasoning signatures without replacing existing replay data.
  Honor injected fetch, provider-scoped proxy environments, cacheRetention none,
  and WebSocket connect/idle timeout options. Separate socket reuse by effective
  proxy route and keep shared-connection waits independently cancellable.

  Fail closed on malformed SSE JSON and stop retrying explicit quota exhaustion,
  including streaming compaction errors. Use zstd only when it reduces request
  bytes on the exact built-in Codex SSE endpoint; preserve custom endpoint and
  WebSocket request encoding.
- 719c607: Forward raw provider events before Codex SSE/WebSocket normalization and prepare
  subagent Codex identity for virtual model selections, preserving identity across
  routing changes and cold resumes without adding identity to model context.

  Align the default `openai/gpt-6.1-sol` profile with `openai/gpt-5.6-sol`: Lite,
  auto transport, prewarm, standalone web/image, custom patch, native compaction
  and priority Fast availability with a 2x cost multiplier. Keep other GPT-6 and
  legacy Codex profiles unchanged. These defaults do not establish real-account
  endpoint access or verified Fast pricing.
- 5e57992: Remove integration with the retired private Code Mode extension. Keep Codex
  apply_patch and web_search registered as direct Pi tools, and retain native
  edit/write restoration and foreign-tool ownership checks.
- Updated dependencies [92c0a63]
- Updated dependencies [2632cb0]
- Updated dependencies [92c0a63]
- Updated dependencies [2632cb0]
- Updated dependencies [2632cb0]
- Updated dependencies [2632cb0]
- Updated dependencies [719c607]
- Updated dependencies [5e57992]
  - @oai404iao/pi-codex-runtime@0.5.0

## 0.4.0

### Minor Changes

- 326891d: Require Pi 0.87.0 or newer and target 0.87.1. Respect canonical context edits in
  child inheritance, grammar eligibility and message-free continuation, and collect
  child results from finalized events rather than a mutable context offset.
  
  Native compaction now writes retain-none v4 checkpoints and preserves composed
  context transforms without restoring old system/tool state. Legacy checkpoints
  still replay unchanged contexts; if an earlier context transform changes them,
  the run stops with a request to recompact on the original model instead of
  reviving filtered content. Failed recompression preserves the existing checkpoint.
  
  Add evidence-backed exact Codex GPT-6 Sol/Luna profiles and preserve their
  descriptor's Off reasoning mapping. No guessed fast-mode billing, ultra effort,
  context size override or public-API cache TTL is added to Codex Lite.
  Notifications and cleanup remain on agent_settled; boundary continuation and
  deferred settled runs have real SDK regression coverage.

### Patch Changes

- Updated dependencies [326891d]
  - @oai404iao/pi-codex-runtime@0.4.0

## 0.3.1

### Patch Changes

- 8af3b86: Complete v2 contribution declarations, bounded consumer generations/revision
  checks, public structural unsettled-effect errors, classified/coalesced refresh,
  Codex's optional structural client and transcript-aware transport negotiation.
  Add explicit, default-off inventory and native-local ls pilots with exact grants;
  keep subagent, multimedia and control tools direct.
- 8af3b86: Reject same-patch hardlink aliases and inode replacement while acquiring native
  mutation queues. Reset native-tool suppression receipts on session/tree changes,
  bind nested direct-tool visibility to the registered provider owner, reject
  duplicate owned definitions, and validate feature requirement syntax before
  discovery offers.
  
  Keep the Codex stream's effective-checkpoint contract on native fallback paths
  as well as enabled transports. Correct Telegram's package description to describe
  native blocking extension UI prompt notifications.
- 8af3b86: Use Pi 0.86.1's native interfaces: order multi-file mutation locks by canonical
  target identity, reject conflicting aliases and identity drift without an unqueued
  fallback, contribute stable Code Mode prompt sections,
  and enforce child report exclusions at registry creation. Telegram waiting
  notifications now follow native blocking-UI events for all extension dialogs,
  using their titles rather than tool-name timers or rpiv questionnaire summaries.
- Updated dependencies [8af3b86]
- Updated dependencies [8af3b86]
- Updated dependencies [8af3b86]
- Updated dependencies [8af3b86]
  - @oai404iao/pi-codex-runtime@0.3.1

## 0.3.0

### Minor Changes

- ac5c2e5: Add optional provider-neutral Code Mode grammar transport and lossless history
  projection, generic Codex Standard/Lite grammar streaming and replay, and explicitly
  granted patch/standalone-search contributions without Code Mode dependency edges.
  Preserve JSON defaults, direct tools, existing authorization and private release status.
- bb7e5ea: Require Pi 0.86.1 or newer. Adapt Codex streaming and native compaction to
  transcript-backed system prompts and tool declarations, keep inherited parent
  system authority out of child sessions, and recognize in-conversation OpenAI
  tool additions in External Thinking. Preserve the existing Codex wire formats,
  model profiles and publication eligibility. Keep Code Mode's already-restored
  direct tools available after historical tool-loadout restoration.

### Patch Changes

- Updated dependencies [ac5c2e5]
- Updated dependencies [bb7e5ea]
  - @oai404iao/pi-codex-runtime@0.3.0

## 0.2.0

### Minor Changes

- 99f497f: Add the global `webSocketEnabled` setting. It defaults to `true`; setting it to
  `false` forces Responses SSE and disables WebSocket prewarm across model
  profiles without changing their catalog values.
  
  Remove deprecated per-model compatibility keys from `config.schema.json`.
  Their one-version runtime migration remains available, but new configuration
  and editor completion now expose only supported global settings.

### Patch Changes

- Updated dependencies [99f497f]
  - @oai404iao/pi-codex-runtime@0.2.0

## 0.1.0

### Minor Changes

- fca54ca: Add an exact `openai-codex/gpt-6-astra` Responses Lite profile using the model
  descriptor supplied by the supported Pi baseline.
  
  Promote `config.json.imageGeneration` to a global generation gate. Disabling it
  now omits image tools, background commands, presentation and provider injection,
  blocks standalone/direct execution before network I/O, and leaves all unrelated
  model-profile behavior unchanged.
- fca54ca: Raise every public plugin's Pi peer floor to `>=0.85.1`. Pi 0.85.0 is excluded
  because its published SDK imports are broken; the private tree-continue
  experiment is audited for 0.85.1 too but remains blocked from publication.

### Patch Changes

- 76bea30: Expose each Pi extension through a package-root `index.ts` facade so compact
  startup summaries show the package name without an internal `:src` suffix.
  Package resource filters that explicitly selected `src/index.ts` must select
  `index.ts` instead.
- 952cb3f: Pin the supported-package development baseline to Pi 0.85.1 while retaining
  the Pi 0.84.2 peer floor. Add full floor/target compatibility verification,
  including independently installed Codex tarballs and real-loader checks.
  The private tree-continue hook remains exact-0.84.2 and disabled under the target
  loader. No Codex catalog, protocol, default capability or publication eligibility
  is changed.
- 952cb3f: Restrict native web-search and image-generation placeholder rewriting to
  capabilities installed in the Codex broker. Core-only installations must leave
  unowned tool names unchanged rather than turning another extension's function
  into a hosted or reserved namespace tool.
- 952cb3f: Split Codex ownership into a non-registering runtime library and independent core,
  web-search and image-generation packages. Retain the existing package name and
  subagent-inline entry as compatibility composition paths. Share capability and
  identity lifecycles through a version-checked session broker so equivalent package
  installations do not duplicate providers, tools, commands or renderers.
  
  New packages remain private/blocked. Release artifact preparation now rejects
  bundles with unpublished workspace dependencies; this change does not authorize
  their bootstrap or publication. Runtime versions must match when composing
  packages. Hosted capabilities still require core; standalone clients retain the
  existing catalog, Pi authentication, configuration paths and opt-in fallbacks.
- 32ba01f: Prepare the split Codex alpha cohort for separately approved, dependency-first
  bootstrap. Update package documentation and the four new manifests to reflect
  bootstrap eligibility, without enabling guarded publication or claiming real
  endpoint acceptance. The compatibility bundle requires the matching alpha
  dependencies; previously published monolith tarballs remain unchanged.
- Updated dependencies [fca54ca]
- Updated dependencies [fca54ca]
- Updated dependencies [952cb3f]
- Updated dependencies [952cb3f]
- Updated dependencies [952cb3f]
- Updated dependencies [32ba01f]
  - @oai404iao/pi-codex-runtime@0.1.0

## 0.1.0-alpha.1

### Patch Changes

- 952cb3f: Pin the supported-package development baseline to Pi 0.85.1 while retaining
  the Pi 0.84.2 peer floor. Add full floor/target compatibility verification,
  including independently installed Codex tarballs and real-loader checks.
  The private tree-continue hook remains exact-0.84.2 and disabled under the target
  loader. No Codex catalog, protocol, default capability or publication eligibility
  is changed.
- 952cb3f: Restrict native web-search and image-generation placeholder rewriting to
  capabilities installed in the Codex broker. Core-only installations must leave
  unowned tool names unchanged rather than turning another extension's function
  into a hosted or reserved namespace tool.
- 952cb3f: Split Codex ownership into a non-registering runtime library and independent core,
  web-search and image-generation packages. Retain the existing package name and
  subagent-inline entry as compatibility composition paths. Share capability and
  identity lifecycles through a version-checked session broker so equivalent package
  installations do not duplicate providers, tools, commands or renderers.

  At this split-stage checkpoint, new packages remained private/blocked; the
  alpha-bootstrap preparation entry supersedes that status. Artifact preparation rejects
  bundles with unpublished workspace dependencies; this change does not authorize
  their bootstrap or publication. Runtime versions must match when composing
  packages. Hosted capabilities still require core; standalone clients retain the
  existing catalog, Pi authentication, configuration paths and opt-in fallbacks.
- Prepare the split Codex alpha cohort for separately approved, dependency-first
  bootstrap. Update package documentation and the four new manifests to reflect
  bootstrap eligibility, without enabling guarded publication or claiming real
  endpoint acceptance. The compatibility bundle requires the matching alpha
  dependencies; previously published monolith tarballs remain unchanged.
- Updated dependencies [952cb3f]
- Updated dependencies [952cb3f]
- Updated dependencies [952cb3f]
- Updated dependencies
  - @oai404iao/pi-codex-runtime@0.1.0-alpha.1
