---
"@oai404iao/pi-codex-runtime": minor
"@oai404iao/pi-codex-core": patch
"@oai404iao/pi-codex-tools": patch
---

请一起升级 Core、Tools 和 Runtime。Runtime 4.1.0 移除了旧版 Core 和 Tools 依赖的音频校验模块，混装可能导致扩展无法加载。`read_audio` 直接编码原文件，无需本地解码器。历史录音不再改变请求错误、传输重试或压缩回退。
