# @oai404iao/pi-subagent

## 1.6.1

### Patch Changes

- 2214f38: Use the optional Codex Runtime 4 integration so subagents share the new Codex configuration and broker ABI v5.

## 1.6.0

### Minor Changes

- 35859bf: Add optional `targets` and `mode` to `wait_agent`. Wait for pending mail from any or all named agents in a single call.

### Patch Changes

- 3c4af3c: This release removes `/fast` and `fastMode`. Use `/service_tier` and `config.json`'s `service_tier` to choose `auto`, `default`, `flex`, `priority`, or `ultrafast`. The default omits the request field. Set local pricing multipliers in model profiles with `serviceTierCostMultipliers`.
  
  Update the runtime, core, tools, wrappers, and subagent dependency floors together so the Responses shim and subagents share the same service tier state.

## 1.5.3

### Patch Changes

- d59a380: Allow active list_agents, spawn_agent, send_message, followup_task and interrupt_agent to be called from Pi codemode and nested tools. wait_agent and close_agent remain model-only.

## 1.5.2

### Patch Changes

- 5ffd9c0: Allow compatible Codex packages to be updated independently. The runtime broker
  recognizes compatible runtime copies; consumers declare numeric compatibility
  ranges beginning with this generation instead of requiring identical package versions.

## 1.5.1

### Patch Changes

- c14138a: Update exact workspace dependency pins for the pending dependency releases.

## 1.5.0

### Minor Changes

- da6f77a: Wake idle recipients, including the root, when a new agent message or completion arrives. An idle child resumes with its saved settings when a shared execution slot is free. Running agents still receive mail at safe conversation boundaries, and reopening a session does not trigger turns from old mail.
- cc5ccc6: **Breaking change:** Require Pi 1.5.2 or newer. Pi 1.5.2 is the only tested host version; older Pi releases are no longer supported. Upgrade Pi before upgrading these packages.

## 1.4.1

### Patch Changes

- 9e2c47c: Allow SDK applications to pass an explicit agent directory to the subagent extension, and share the resolved directory across settings, roles and child runtimes.
- f2dfa3e: Allow integration loader injection and verify one awaited load per activation with independent inline instances for child runtimes.

## 1.4.0

### Minor Changes

- 86196dc: Prepare the optional Codex inline integration before exposing subagent tools, then inject the ready factory into each child to avoid concurrent cold-import races. Depend directly on the exact Codex runtime adapter instead of the full compatibility bundle, preserving optional absence, identity gates and Fast lifecycle behavior while reporting broken adapters as failures.

## 1.3.2

### Patch Changes

- 5bc12b5: Update the Pi development target to 1.4.0 and refresh development dependencies while retaining support for Pi 1.2.0.

## 1.3.1

### Patch Changes

- 2173aa4: 参考 Pi 的任务导向结构重写中文使用与维护文档，补齐配置、接口、迁移与安全边界，并修正过期说明。
- ea12036: Refresh workspace development dependencies and update the Codex WebSocket dependency; retain the existing Pi baseline and undici version.

## 1.3.0

### Minor Changes

- 341dbdf: Isolate child model runtimes so inherited provider registrations cannot overwrite
  parent/sibling callbacks or leave a disposed child's extension context in use.
  Preserve root custom/native providers, virtual routes, resolved catalogs and
  runtime credentials; inherited extensions recreate local registrations. Nested
  children use the root baseline instead of transient intermediate registrations.

## 1.2.2

### Patch Changes

- 64cc7e5: Update exact workspace dependency pins for the pending dependency releases.

## 1.2.1

### Patch Changes

- 64cc7e5: Update exact workspace dependency pins for the pending dependency releases.

## 1.2.0

### Minor Changes

- 168e366: Show semantic tool and streamed response previews, and a read-only paginated subagent transcript with live following and expandable tool output. Reuse Pi's native message components, built-in tool renderers and resident child renderer resolvers with structured display data. Simplify agent creation times, sample list execution durations on opening, and hide context snapshot timestamps.
- 5a6819e: Add sticky per-agent execution selections, permanent subtree closure with retained audit, bounded lifecycle-aware listings and dashboards, and independent fork/clone tree context.
- 9fe21e3: Require Pi 1.2.0; remove support for Pi 0.99.1. Upgrade the host Pi installation
  before loading these packages; there is no older-SDK fallback.

  Preserve strict child tool ceilings across MCP discovery and cold resumes,
  handle custom-run startup and cancellation safely, suppress cancelled
  notifications and custom-run Telegram delivery, and align Responses sampling
  and core renderer padding with the new SDK contracts.

## 1.1.0

### Minor Changes

- 3975947: Add a live, session-scoped subagent dashboard with agent details, usage and recent activity.

### Patch Changes

- 6916823: Show agent types in subagent tool calls and results, preserving type metadata for transcript rendering.
- d250a74: Use pnpm for development scripts and document frozen-lockfile installation.

## 1.0.1

### Patch Changes

- 3b07cbf: Align Codex request identity, metadata, Responses envelopes, WebSocket prewarm,
  search context/policy and image parameters with upstream revision 5a314017.
  Preserve Pi authentication and privacy boundaries without fabricating Codex
  telemetry or attestation.
  
  Remove hosted image generation, direct Images fallback and unary
  `responses-compact` execution. Explicit old configurations require migration;
  historical image outputs and opaque compaction replay remain supported.
- 7edbf75: Keep `/fast` selections in the session rather than rewriting the configured
  new-session default. Restore selections on resume/reload and branch navigation.
  Subagent requests dynamically follow the main agent's Fast selection, including
  followups and sessions with OpenAI wire identity disabled.
- 993e0f0: Increase the default agent mailbox wait from 30 to 120 seconds and recommend
  300-second waits for longer tasks instead of frequent short polling. Clarify in
  tool descriptions and timeout results that waits end early on activity and
  expiring a wait does not cancel agents or indicate task failure.

## 1.0.0

### Major Changes

- 95a1522: Replace the previous subagent runtime with an asynchronous Codex multi-agent v2
  agent tree and six shared plaintext tools: spawn_agent, send_message,
  followup_task, wait_agent, interrupt_agent and list_agents.
  
  BREAKING CHANGE: remove subagent/subagent_fork, child report, foreground mode,
  old descriptor resume, UUID/dot-navigation targets and obsolete configuration.
  followup_task now requires its own message; wait_agent observes inbox activity
  without returning completion contents. Default spawn history is all completed
  turns. Rename maxConcurrentBackgroundRuns to maxConcurrentAgents.
  
  Persist identities and mailboxes independently of SDK residency, deliver messages
  at safe context boundaries, enforce tree-wide admission and nested tool ceilings,
  propagate project trust, preserve cold-resume identity and add recovery/race tests.
  Track Codex at 551bd409ebf03fc6ea0dcad0915368d8a493f012 without rewriting historical
  protocol provenance.

### Minor Changes

- 67fe256: Remove bundled agent presets and their installation, upgrade, backup, and retirement
  synchronization. Users must create and maintain their own agent Markdown files;
  existing definitions and legacy synchronization data remain untouched.
  
  Include each effective agent's name and description in the top-level and nested
  delegation tools. Pi's `/reload` refreshes descriptions, parameter enums, and the
  execution snapshot, allowing tool-definition changes and prompt-cache invalidation.

## 0.7.0

### Minor Changes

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

### Patch Changes

- 719c607: Forward raw provider events before Codex SSE/WebSocket normalization and prepare
  subagent Codex identity for virtual model selections, preserving identity across
  routing changes and cold resumes without adding identity to model context.

  Align the default `openai/gpt-6.1-sol` profile with `openai/gpt-5.6-sol`: Lite,
  auto transport, prewarm, standalone web/image, custom patch, native compaction
  and priority Fast availability with a 2x cost multiplier. Keep other GPT-6 and
  legacy Codex profiles unchanged. These defaults do not establish real-account
  endpoint access or verified Fast pricing.

## 0.6.0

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

## 0.5.1

### Patch Changes

- 8af3b86: Use Pi 0.86.1's native interfaces: order multi-file mutation locks by canonical
  target identity, reject conflicting aliases and identity drift without an unqueued
  fallback, contribute stable Code Mode prompt sections,
  and enforce child report exclusions at registry creation. Telegram waiting
  notifications now follow native blocking-UI events for all extension dialogs,
  using their titles rather than tool-name timers or rpiv questionnaire summaries.

## 0.5.0

### Minor Changes

- bb7e5ea: Require Pi 0.86.1 or newer. Adapt Codex streaming and native compaction to
  transcript-backed system prompts and tool declarations, keep inherited parent
  system authority out of child sessions, and recognize in-conversation OpenAI
  tool additions in External Thinking. Preserve the existing Codex wire formats,
  model profiles and publication eligibility. Keep Code Mode's already-restored
  direct tools available after historical tool-loadout restoration.

## 0.4.1

### Patch Changes

- 99f497f: Update exact workspace dependency pins for the pending dependency releases.

## 0.4.0

### Minor Changes

- 735fcd5: Finish the move to a single durable mailbox protocol and one scheduling mode.
  
  `reportDelivery` and the parent-wakeup path are gone: a child `report` is
  recorded in the parent session and never starts or queues a parent turn, so
  nothing in this package wakes a parent turn any more. `wait_agent` is the only
  way to observe completions. The protocol is no longer versioned — tool details,
  descriptions and documentation now say `mailbox` instead of `mailbox-v2`.
  
  Compatibility layers were removed with it: descriptors must be version 4, so
  sessions written by earlier releases become a corrupt diagnostic instead of a
  resumable child, and the retired settings (`enableRunInBackground`,
  `defaultBackground`, `backgroundProtocol`, `syncBundledAgents`,
  `reportDelivery`) are rejected as unknown instead of being migrated.
  Configuration files are never rewritten; see the migration table in the
  package README. `runtimeMode` remains the single scheduling switch.
- fca54ca: Raise every public plugin's Pi peer floor to `>=0.85.1`. Pi 0.85.0 is excluded
  because its published SDK imports are broken; the private tree-continue
  experiment is audited for 0.85.1 too but remains blocked from publication.
- 952cb3f: Make bundled agent presets initialization-only. Templates are copied to the
  user agent directory on first startup and package-version changes, while
  runtime discovery now uses only user and trusted project definitions.
  Same-version user deletions remain authoritative, so deleting every role leaves
  no available subagents.
- 952cb3f: Bound continuable subagent execution with a configurable background-run limit,
  serialize same-agent cold-resume operations, expose stable turn ids with paired
  turn lifecycle events, and separate internal agent turn, residency, and
  lifecycle state.
- 952cb3f: Add quiet durable mailbox-v2 completion updates and the event-driven
  `wait_agent` tool, including restart-safe delivery reservations, timeout and
  abort cleanup, and separate unread-update observability.
- 952cb3f: Add immutable readable task paths with relative control addressing, explicit
  fresh/all-completed/last-N context inheritance, continuable fork children, and
  an optional default-off idle runtime LRU.
- 952cb3f: Add the opt-in `mailbox-v2` background protocol with durable FIFO messages,
  enqueue-only `send_message`, explicit `followup_task` scheduling, recoverable
  claims, and pending-message observability while preserving legacy defaults.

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
- 952cb3f: Clarify that mailbox FIFO follows serialized durable append order after target
  resolution, not invocation order among concurrent sends. Replace a flaky test's
  invocation-order assumption with controlled lookup-order regression coverage.
  Runtime behavior, configuration and protocol are unchanged.
- 952cb3f: Keep the wait_agent deadline timer referenced while its result is awaited.
  Headless SDK processes must not exit before the timeout resolves. Wake, abort,
  shutdown and disposal still release the timer and abort listener.

## 0.4.0-alpha.0

### Minor Changes

- 952cb3f: Make bundled agent presets initialization-only. Templates are copied to the
  user agent directory on first startup and package-version changes, while
  runtime discovery now uses only user and trusted project definitions.
  Same-version user deletions remain authoritative, so deleting every role leaves
  no available subagents.
- 952cb3f: Bound continuable subagent execution with a configurable background-run limit,
  serialize same-agent cold-resume operations, expose stable turn ids with paired
  turn lifecycle events, and separate internal agent turn, residency, and
  lifecycle state.
- 952cb3f: Add quiet durable mailbox-v2 completion updates and the event-driven
  `wait_agent` tool, including restart-safe delivery reservations, timeout and
  abort cleanup, and separate unread-update observability.
- 952cb3f: Add immutable readable task paths with relative control addressing, explicit
  fresh/all-completed/last-N context inheritance, continuable fork children, and
  an optional default-off idle runtime LRU.
- 952cb3f: Add the opt-in `mailbox-v2` background protocol with durable FIFO messages,
  enqueue-only `send_message`, explicit `followup_task` scheduling, recoverable
  claims, and pending-message observability while preserving legacy defaults.

### Patch Changes

- 952cb3f: Pin the supported-package development baseline to Pi 0.85.1 while retaining
  the Pi 0.84.2 peer floor. Add full floor/target compatibility verification,
  including independently installed Codex tarballs and real-loader checks.
  The private tree-continue hook remains exact-0.84.2 and disabled under the target
  loader. No Codex catalog, protocol, default capability or publication eligibility
  is changed.
- 952cb3f: Clarify that mailbox FIFO follows serialized durable append order after target
  resolution, not invocation order among concurrent sends. Replace a flaky test's
  invocation-order assumption with controlled lookup-order regression coverage.
  Runtime behavior, configuration and protocol are unchanged.
- 952cb3f: Keep the wait_agent deadline timer referenced while its result is awaited.
  Headless SDK processes must not exit before the timeout resolves. Wake, abort,
  shutdown and disposal still release the timer and abort listener.

## 0.3.0

### Minor Changes

- c753cd9: Add Codex-owned session, thread, turn, and request identity lifecycle support,
  plus opt-in inline OpenAI Responses identity propagation for subagents.
