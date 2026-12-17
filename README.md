# DSH · Astra 原生音频输入

[English](README.en.md) · [更新记录](CHANGELOG.md) · [贡献指南](CONTRIBUTING.md) · [MIT 许可证](LICENSE)

在 DeepSeek Harness（DSH）Web 聊天中，把原始音频、文字和图片一起发给 GPT-6.3 Astra。可以让模型听辨音高、比较两段录音，或者结合乐谱图片分析演奏。插件不转写、不转码，也不需要麦克风权限。

## 安装

先在 DSH 中配置可接收音频的 `gpt-6.3-astra` 线路。插件复用现有提供商，无需额外密钥或构建步骤。已测试环境为 DSH `0.2.1-rc.3` 和 pi-ai `1.3.0`。

确保 `dsh` 和 `pnpm` 在 PATH 中。通过 npm 安装到 Web 配置，执行以下命令。

```sh
dsh plugin --profile web add dsh-astra-audio-input
```

也可以直接从 GitHub 安装指定版本。

```sh
dsh plugin --profile web add github:huhu23333/dsh-astra-audio-input#v0.1.0
```

如需本地开发，下载并解压仓库或克隆到本地，在项目根目录执行以下命令。

```sh
dsh plugin --profile web add .
```

也可以从 DSH 插件管理器安装项目目录的绝对路径。本地链接安装后请保留目录。安装影响该配置下的所有会话。可在插件管理器中禁用或移除。

## 第一次使用

1. 在普通 Web 会话中选择 `gpt-6.3-astra`，点击输入栏左侧的波形按钮。
2. 选择一个或多个音频文件，等附件上传完成。可以同时添加图片。
3. 输入问题并发送。拿 [2.17 秒的合成测试音频](astra-check.wav) 试试下面的问题。

> 请判断有几个音符，音高怎样变化，哪个音符持续最久？请直接听音频回答，不使用文件分析工具。

<details>
<summary>查看测试音频的参考答案</summary>

三个音符，先升高再降低。频率依次为 440 Hz、880 Hz、330 Hz。第三个音符最长。

</details>

波形按钮只给上传副本加上 `.astra` 标记，原文件不变。也可以把文件命名为 `demo.astra.wav` 后用 Web 普通附件入口上传。未标记的文件、粘贴的路径和 `@` 引用沿用 DSH 默认处理。其他模型不会收到插件添加的音频块。

## 格式和限制

| pi-ai 协议 | 可选音频 | 插件发送的 `input_audio` 字段 |
| --- | --- | --- |
| OpenAI Responses | WAV、MP3、M4A、WebM、Ogg | `audio_url`，内联 data URL |
| OpenAI Chat Completions | WAV、MP3 | `input_audio.format` 和 `input_audio.data` |

- 网关可能另有限制。遇到格式错误时先用上面的短 WAV 排查。插件只检查文件头，请使用可正常播放的纯音频。当前版本不提供实时通话和音频输出。
- 每次请求默认最多 **20 MiB** 原始音频，包含上下文里的历史音频。可在插件条目 `astra-audio-input` 的 `config.maxBytes` 调整字节上限。Base64 编码会增大请求体，DSH 自带的上下文估算可能低估音频消耗。
- 优先保留最新用户消息的音频。如果本次文件损坏、超限或读取失败，插件会中止请求。历史中无法载入的音频会替换为省略说明。标题和压缩请求不带音频。上下文压缩后如果需要重新听取，请再次添加附件。

## 隐私

选择文件时，DSH 会将其上传到自己的附件存储。发送消息时，原音频随对话交给当前 Astra 提供商。只要上下文仍包含标记附件，后续请求可能再次发送音频，包括重试、工具调用后的请求，以及切换到另一条同名模型线路后的请求。处理敏感录音前请核实提供商，并考虑使用独立会话。

## 兼容性与开发

DSH 会在调用适配器前把文件转换为说明文字。插件从 `llm/stream` 获取真实用户附件，用消息 ID 和内容位置匹配文件，在 pi-ai 的 `onPayload` 阶段插入音频块。卸载时恢复适配器实例的方法。插件不修改 DSH 源码、全局网络函数或会话记录。

当前版本依赖 DSH 内部的 `registration`、`streamWithSnapshot`、`modelDirectories` 和草稿方法。升级 DSH 后建议按[贡献指南](CONTRIBUTING.md)重新运行测试。此项目为社区插件，按 [MIT](LICENSE) 许可发布。
