---
"@oai404iao/pi-codex-runtime": major
"@oai404iao/pi-codex-core": major
"@oai404iao/pi-codex-tools": minor
"@oai404iao/pi-codex-web-search": patch
"@oai404iao/pi-codex-imagegen": patch
---

Move `config.json` and `models.json` from `extensions/pi-codex-minimal-tools/` to `extensions/pi-codex/` under your Pi agent directory. The runtime no longer reads the old directory. Remove the nine obsolete settings listed in the configuration guide and delete `responses.endpoint`. Pi's model `api` now determines the protocol.

Upgrade runtime, core and tools together for broker ABI v5. Use the shared native `/codex` menu instead of `/codex-minimal-tools` and `/codex-minimal-tools:doctor`. The menu saves only overrides and updates active tools in the current session. The web search and image generation guides now point to `/codex`.
