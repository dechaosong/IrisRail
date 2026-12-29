# Iris 开发与验证

## 本地只验证本次改动

- 先查看当前分支和差异。仅修改说明文档时，检查相应内容、链接和格式即可。
- 修改代码时，用 `npm run check` 构建并检查分发产物、桌面窗口接入和 CLI，默认不启动浏览器。把相关测试文件跟在 `--` 后一起跑。产物已是当前版本时可用 `npm test -- test/menu-bar.test.mjs` 这样的命令跳过构建。
- 按改动选择最小的相关用例。例如菜单栏恢复逻辑用 `npm run check -- test/menu-bar.test.mjs`。只有需要验证界面交互时才追加相应的 Edge 测试文件，如 `test/browser-menu-bar.test.mjs`。
- 本地按文件串行执行，同一时间只跑一轮。失败时先看日志，再单独复现失败用例，如 `node --test --test-concurrency=1 --test-name-pattern="after sleep" test/menu-bar.test.mjs`。确认目标用例确实执行，保留首次失败的记录。

## PR 与发版

- GitHub Actions 用 `npm run check:ci` 运行完整回归，包括 Edge 和跨模块测试。提交 PR、合并和发版时复用对应提交的检查结果，不因进入下一步就重跑本地测试。只有排查需要整套用例才能复现的问题或用户明确要求时，才在本地构建后串行执行 `node --test --test-concurrency=1 test/*.test.mjs`。
- 合并前核对最新提交的必需检查。发版时核对合并内容、版本号和分发文件，发布后校验下载包。明确区分本地已验证的范围、CI 结果和未验证项。
