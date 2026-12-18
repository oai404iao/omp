---
"@oai404iao/pi-codex-runtime": patch
"@oai404iao/pi-codex-core": patch
"@oai404iao/pi-codex-tools": patch
---

支持通过 Responses 发送用户音频附件和工具录音。OpenAI 与 Codex 订阅的 GPT-6.3 Astra 默认支持音频输入。受信任的 Linux 工作区默认启用 `read_audio`，可设置 `readAudio: false` 关闭。会话保存完整录音，反代和网关会收到请求中的音频。
