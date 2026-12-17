# 参与开发 · Contributing

欢迎提交问题和拉取请求。请附上 DSH 与 Node.js 版本、模型 ID、接口协议、文件格式、大小和最短复现步骤。请使用合成样本，移除密钥、个人路径、私有网关地址、请求正文及录音内容。

For bug reports, include the DSH and Node.js versions, model ID, API protocol, container format, file size, and minimal reproduction steps. Use synthetic audio. Remove keys, local paths, private endpoints, request bodies, and personal recordings.

## 本地检查 · Local checks

使用 Node.js 24.22.3 和 FFmpeg。集成测试可使用安装了 DSH 的 npm 项目目录，或已构建且已安装依赖的 DeepSeek Harness 源码目录。

Use Node.js 24.22.3 and FFmpeg. Set `DSH_CHECKOUT` to an npm project with DSH installed or a built DeepSeek Harness checkout with its dependencies installed.

```sh
npm ci --ignore-scripts
node --check index.js
node --check audio.js
node --check client.js
npm test
host=$(mktemp -d)
npm install --prefix "$host" --ignore-scripts @deepseek-ai/dsh@0.3.0-rc.3
DSH_CHECKOUT="$host" npm test
npm pack --dry-run --ignore-scripts
```

未提供 `DSH_CHECKOUT` 时跳过集成测试。它通过真实 Cordis 和 pi-ai 组件，向本机临时 HTTP 服务发送合成音频，无需真实 API Key。GitHub Actions 运行独立测试、DSH 集成测试及分发包检查。变更适配器时请额外运行集成测试，并在 DSH Web 中验证波形按钮、附件删除、模型切换和普通文件上传。

Without `DSH_CHECKOUT`, the integration tests are skipped. They run real Cordis and pi-ai components against a temporary loopback server with synthetic audio and no real API key. CI runs the standalone tests, DSH integration tests and package checks. When changing the adapter, also verify model settings, the picker, attachment removal, model switching and ordinary file uploads in DSH Web.

## 提交变更 · Pull requests

- 每次变更聚焦一个问题，并为相关行为补上测试。请注明已运行和跳过的检查。
- 如果修改音频发送范围或数据保留行为，请同步更新中英文说明。
- Keep changes focused, add regression tests, and report checks run or skipped.
- Update both READMEs when changing how audio is shared or retained.
