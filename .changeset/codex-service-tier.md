---
"@oai404iao/pi-codex-runtime": minor
"@oai404iao/pi-codex-core": minor
"@oai404iao/pi-codex-minimal-tools": major
"@oai404iao/pi-codex-tools": minor
"@oai404iao/pi-codex-imagegen": patch
"@oai404iao/pi-codex-web-search": patch
"@oai404iao/pi-subagent": patch
---

This release removes `/fast` and `fastMode`. Use `/service_tier` and `config.json`'s `service_tier` to choose `auto`, `default`, `flex`, `priority`, or `ultrafast`. The default omits the request field. Set local pricing multipliers in model profiles with `serviceTierCostMultipliers`.

Update the runtime, core, tools, wrappers, and subagent dependency floors together so the Responses shim and subagents share the same service tier state.
