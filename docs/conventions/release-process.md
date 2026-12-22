# 发布流程约定

桌面端、控制台前端与基础镜像的发布链约定。本约定区分软件发布与基础镜像发布，两者版本独立演进。软件发布适用对象：`.github/workflows/release.yml`、`scripts/verify-release-version.mjs`、Cloudflare Worker 部署与 GitHub Release 创建；基础镜像发布适用对象：`.github/workflows/publish-base-image.yml` 与 `scripts/verify-base-image-release.mjs`。

## 维护模式与发布触发

- **本仓库由单人维护**：没有多人评审流，也没有第二人把关环节。
- **软件正式发布 = 推送一个 `vX.Y.Z` tag**：tag 版本与下列 14 个版本字段逐一一致即可推送，推送该 tag 即视为软件发布触发动作。
- **不配置 `production` Environment 的 required reviewers**。
- **不配置软件 `v*.*.*` tag 保护 / 部署规则**（不做软件 tag 限制，也不做软件 tag 触发限制）。
- 由此，**软件首次发布的唯一外部前置是「准备好版本号并 push tag」**，不存在「先在 GitHub Settings 配置审批与保护规则」这一步。

## `production` Environment 的定位

- workflow 的 `deploy-worker` job 可声明 `environment: production`，**仅作为 Worker 部署记录的分类标签**——便于在 Actions 列表与部署记录里区分生产发布。
- 它**不是审批门禁、不是安全门禁**：不阻塞发布，不要求人工批准，**不设置 required reviewers**。
- 该 Environment 是**可选**的：若仓库中不保留它，发布链（构建 → Worker 部署 → 创建 Release）同样正常工作。

## 凭据与最小暴露面

- `CLOUDFLARE_API_TOKEN` 存放在目标仓库 secrets 中。
- 该 token **只在最终 `pnpm exec wrangler deploy` 步骤注入**；checkout、artifact 下载与校验、依赖安装等更早步骤不可见。
- 构建侧（`build-windows`）不接触任何 Cloudflare 生产凭据。

## 版本一致性

软件发布链中的 `scripts/verify-release-version.mjs` 将软件发布 tag 版本与下列软件版本字段逐一比对，全部一致才放行。该校验只约束软件包，不约束基础镜像；基础镜像版本由 `base-image/Dockerfile` 的 `ARG BASE_VERSION` 单独决定。

- Web 前端：`apps/web/frontend/package.json`
- Windows 桌面端：`apps/desktop/package.json`、`apps/desktop/src-tauri/tauri.conf.json`、`apps/desktop/src-tauri/Cargo.toml`、`apps/desktop/src-tauri/Cargo.lock`（`sandbox-console-desktop` 条目）
- Worker：`infra/worker/package.json`
- Python 工作区：`apps/pyproject.toml`、`apps/core/pyproject.toml`、`apps/web/backend/pyproject.toml`、`apps/uv.lock`（`sandbox-apps` / `sandbox-console-backend` / `sandbox-platform-core` 三个工作区条目）
- 运行时版本（对外展示的唯一来源）：`apps/core/src/sandbox_platform/__init__.py` 的 `__version__`
- Linux 安装脚本：`scripts/linux/install.sh` 的 `RELEASE_TAG`（必须**唯一**，且等于 tag）
- `scripts/linux/*.py` 里显式声明的 `RELEASE_VERSION` / `__version__` 常量（没有声明就不查）

当前这 14 个字段全部一致时，门禁输出 `release version vX.Y.Z matches 14 version files`。`--skip-linux` 只用于本地开发（跳过安装脚本相关检查），**发布链不允许跳过**。

统一更新命令（一次改齐全部字段，随后可自查）：

```bash
node scripts/set-release-version.mjs 0.7.1          # 更新
node scripts/set-release-version.mjs 0.7.1 --dry-run # 只看会改哪些字段
node scripts/set-release-version.mjs 0.7.1 --check   # 只校验不改写
```

改完必须跑一遍 `node scripts/verify-release-version.mjs v0.7.1` 确认。基础镜像版本不在该命令范围内。

## Linux 发布物（统一版本发布）

每个正式版本的 GitHub Release 除 Windows 安装包外，固定再挂三个 Linux 资产：

| 资产 | 内容 |
|------|------|
| `install.sh` | Linux 安装脚本，与仓库内 `scripts/linux/install.sh` 同内容 |
| `devsandbox-linux-x86_64.tar.gz` | Linux 后端包与同版自托管网页产物（uv 工作区子集 + `frontend/dist`） |
| `SHA256SUMS` | 覆盖上面两个文件的 sha256 摘要 |

构建命令（本地与 CI 同一入口）：

```bash
# 显式给出已构建好的前端产物目录（必填，不默认仓库里的 dist）
uv run --no-project scripts/build-linux-release.py \
    --tag v0.7.1 --output DIR --frontend-dist DIR
```

前端门禁（构建前与发布链复用同一实现，`--verify-frontend-dist DIR` 只校验不产出）：

- 前端 `package.json` 版本必须与 tag 一致；产物里必须能搜到该版本号与构建短哈希。
- `index.html` 存在且非空，引用资源齐全；路径必须相对安全；无符号链接与敏感片段；`js`/`css` 已压缩。

构建脚本自带的版本门禁覆盖**发布包侧**字段（三份 `pyproject.toml`、`uv.lock` 三个工作区条目、前端 `package.json`、安装脚本 `RELEASE_TAG`、核心包 `__version__`），任一与 `--tag` 不一致即中止且不产出任何文件；**全字段门禁是 `scripts/verify-release-version.mjs`**，发布链在构建前先跑它。
`BUILD` 文件默认取 git 短哈希；CI 显式传 `--build-id "$(git rev-parse --short=12 HEAD)"`（此时包内时间戳固定，便于复现）。通过后按白名单收集文件、写出发布包与摘要，并自检包内布局。


包内布局（无顶层前缀，只有普通文件与目录）：

```
VERSION                    # 纯版本号 + 换行
BUILD                      # git 短哈希 + 换行
apps/pyproject.toml
apps/.python-version
apps/uv.lock
apps/core/pyproject.toml
apps/core/src/**
apps/core/root/**
apps/web/backend/pyproject.toml
apps/web/backend/src/**
scripts/linux/*.py
frontend/dist/index.html   # 同版网页客户端（自托管同端口形态）
frontend/dist/assets/**
```

白名单之外的文件（测试、缓存、构建产物、`node_modules` 等）不收录；`__pycache__`、`*.pyc`、`.pytest_cache`、`*.egg-info` 这类生成文件即使落在白名单目录内也排除。包内布局保证解包后可直接 `uv sync --frozen --no-dev --no-editable --all-packages`（工作目录为包内 `apps/`）。

`SHA256SUMS` 的口径：**同时覆盖 `install.sh` 与发布包**。安装器只强制校验发布包那一行；把脚本也列进去是为了让传输损坏可被发现，并不构成对安装脚本的独立信任来源（脚本的可信度仍来自 GitHub Release 的 HTTPS 分发）。

发布链（`.github/workflows/release.yml`）：

- `build-windows` job 同时上传 `web-frontend-dist` 前端产物；Windows 安装包与 Linux 自托管共用同一份产物。
- `build-linux-release` job（`needs: build-windows`）：在 ubuntu runner 上依次做五件事——① `node scripts/verify-release-version.mjs "$GITHUB_REF_NAME"` 全字段门禁；② 下载并校验 `web-frontend-dist`（`--verify-frontend-dist`）；③ `uv run --no-project scripts/build-linux-release.py --tag "$GITHUB_REF_NAME" --output release-assets --frontend-dist frontend-dist --build-id "$SANDBOX_BUILD"` 产出三个资产；④ `sha256sum -c SHA256SUMS` 校验摘要；⑤ 出包测试（解包后再校验包内 `frontend/dist`，`uv sync --frozen --no-dev --no-editable --all-packages` 并导入两个包，再跑 `scripts/linux/tests` 与 `scripts/tests/test_build_linux_release.py` 的非 root 用例）。产物作为 artifact 上传。
- `deploy-worker` 依赖 `build-windows` 与 `build-linux-release`；`create-release` 依赖 `deploy-worker`。因此 **Linux 资产构建失败会挡住整次发布**（Worker 部署与 Release 都不发生）。
- `create-release` job：在**同一次** `gh release create` 里同时挂上 Windows 安装包与 Linux 三件套。
- 所有 action 按完整 SHA 固定；基础镜像发布链（`publish-base-image.yml`）不受影响，仍是独立手动触发。

## 基础镜像发布

基础镜像发布由独立的 `.github/workflows/publish-base-image.yml` 负责，构建与推送只在 GitHub Actions 发生：

- **触发方式与源码来源**：基础镜像发布不再由 `v*.*.*` tag 触发，只能通过 `workflow_dispatch` 手动触发。输入 `version`（必填，要发布的镜像版本）与 `promote_latest`（布尔，默认 `false`）；workflow 从用户在 Actions 页面选择的 ref 构建（默认 `main`），输入值只参与版本校验，不参与 checkout。这避免输入值把无关源码带入持有 Docker Hub 凭据的发布流程。
- **版本校验**：`scripts/verify-base-image-release.mjs` 读取 `base-image/Dockerfile` 的 `ARG BASE_VERSION`；输入版本只接受稳定版本 `v?MAJOR.MINOR.PATCH`，拒绝预发布后缀与 `+` 构建元数据，并且必须与 `BASE_VERSION` 的三段完全相等。镜像版本与软件版本相互独立，不要求主次版本一致；镜像 tag 使用 `BASE_VERSION`，Docker CLI 版本不进入 tag。
- **latest 策略**：`latest` 只由 `promote_latest` 决定；未勾选时不更新，勾选时才推送或更新 `latest`。
- **凭据**：使用仓库级 secrets `DOCKERHUB_USERNAME` / `DOCKERHUB_TOKEN`。仓库没有 `production` Environment；现有 `CLOUDFLARE_API_TOKEN` 同样是仓库级 secret。
- **并发与缓存**：基础镜像发布组串行执行，`cancel-in-progress: false`；Buildx 使用 GitHub Actions cache，scope 为 `base-image`。
- **推送前门禁**：先执行 `docker buildx build --platform linux/amd64 --load` 在本地产出镜像，固定传入 `DOCKER_CLI_VERSION=29.6.2`，再运行 `base-image/verify.sh` 与入口、Docker CLI 版本、`cached-images`、OCI label 等 amd64 冒烟自检；全部通过后才推送 `linux/amd64` + `linux/arm64`。
- **架构验证边界**：运行验证只在已加载的 `linux/amd64` 镜像上完成；`linux/arm64` 只经过构建与发布后 manifest 存在性核对，不做 arm64 运行时验证。
- **发布后核对**：发布成功后需用 `docker buildx imagetools inspect nicklin9907/sandbox-platform-base:<版本>` 核对 manifest 同时包含 `linux/amd64` 与 `linux/arm64`。`v0.5.0` 与 `v0.6.0` 均未发布基础镜像，均无对应的镜像发布后 manifest 核对记录。
- **失败隔离**：基础镜像发布失败不阻塞 Windows 安装包与 Worker 部署；它们属于独立发布链，分别按各自门禁处理。

## 产物与已知限制

- Windows x64 NSIS 安装包**未签名可接受**；SmartScreen 告警属于已知限制，**不作为发布失败条件**。
- 桌面端 release profile 的 `panic = "abort"` 处置见 [[tasks/phase3-desktop/RESULTS.md|三期留档]] 与 [[current-state.md|当前状态]] 的 TODO 区（与本约定无冲突）。

## 版本发布记录

- `v0.2.0`（2026-11-26）：annotated tag 已推送；推送前 `scripts/verify-release-version.mjs v0.2.0` 校验通过（matches 5 version files）。Actions run `45832306595` 已 completed / `success`（<https://github.com/Nick-LCY/DevSandbox/actions/runs/45832306595>），`build-windows`、`deploy-worker`、`create-release` 三个 job 全部 `success`；GitHub 正式 Release 已创建（<https://github.com/Nick-LCY/DevSandbox/releases/tag/v0.2.0>），资产 `DevSandbox-0.2.0-windows-x64-setup.exe` 为 4,457,358 字节（约 4.25 MB）；Cloudflare 前端 Worker 部署成功。本轮仅前端改动，宿主侧后端服务未重启或更新。
- `v0.3.0`（2026-11-28）：本轮交付提交包括 `833b2d2`（feat(web): 文件行单击预览、hover 按钮下载）、`a6fb3b0`（docs(release): 两轮验收状态与 v0.3.0 发布准备）与 `04e3e71`（chore(release): 版本号 0.3.0）；annotated tag `v0.3.0` 已指向 `04e3e71` 并推送。`scripts/verify-release-version.mjs v0.3.0` 校验通过（matches 5 version files，另含 Cargo.lock 本包条目）。Actions run `46151835072` 已 completed / `success`（<https://github.com/Nick-LCY/DevSandbox/actions/runs/46151835072>），`build-windows`、`deploy-worker`、`create-release` 三个 job 全部 `success`；GitHub 正式 Release 已创建（<https://github.com/Nick-LCY/DevSandbox/releases/tag/v0.3.0>），资产 `DevSandbox-0.3.0-windows-x64-setup.exe` 为 4,764,958 字节（约 4.54 MB），未签名；Cloudflare 前端 Worker 部署成功。本轮为纯前端改动，宿主侧后端无变更。用户手工安装验证通过（2026-11-28）：安装 / 启动 / 连接验证完成；安装包未签名，SmartScreen 告警仍是已知限制。
- `v0.4.0`（2026-12-08）：本轮涵盖手机端支持（mobile-support）全轮、控制台终端语音输入（voice-input）01~05、控制台首屏加载与连接页打磨（console-polish），以及发布前修复提交 `0da4991`（对齐 pointer 与 fit 契约）、`2eb054b`（卸载时取消可视化视口调度）、`b3fa42e`（有效回归用例）。annotated tag 对象 `d667855` 已指向提交 `b3fa42e` 并推送。发布前因前端单测契约漂移，两次 CI 中断（Actions runs `48021168558`、`48026380056`）；前两次同版本 tag 均未产出任何对外发布物（未部署 Worker、未创建 Release），修复后将同一版本号的 tag 重新指向修复后提交再推送。Actions run `48029544318` 已 completed / `success`（<https://github.com/Nick-LCY/DevSandbox/actions/runs/48029544318>），`build-windows`、`deploy-worker`、`create-release` 三个 job 全部 `success`；GitHub 正式 Release 已创建（<https://github.com/Nick-LCY/DevSandbox/releases/tag/v0.4.0>），`isDraft=false`、`isPrerelease=false`，发布时间为 `2026-12-08T09:35:47Z`；资产 `DevSandbox-0.4.0-windows-x64-setup.exe` 为 4,803,319 字节（约 4.58 MB），未签名，SmartScreen 告警仍属已知限制。Cloudflare Worker 前端部署成功；发布后实测 `https://dev.sankabox.com/` 返回 200，`POST https://dev.sankabox.com/edge/stt` 返回 400（此前为 404），说明 `/edge/stt` 本次首次上线，400 是对非法请求的正常拒绝。按 `git diff --stat v0.3.0 b3fa42e -- apps/web/backend apps/core base-image` 的范围核对，本轮宿主侧后端、核心包与基础镜像均无改动。

- `v0.4.1`（2026-12-08）：这是发布后缺陷修复版，修复 `v0.4.0` Windows 桌面打包版语音端点错误落到 `tauri.localhost` 的问题；版本内容为 `946a09f`（官方构建固定绝对语音端点并加入产物校验门禁）、`1971151`（门禁递归扫描与配置级回归断言）、`bcf9eb2`（语音端点漂移与桌面缺陷文档订正）、`4d03356`（版本号 `0.4.1`）。annotated tag 对象 `ff1c8f3` 已指向提交 `4d03356` 并推送。Actions run `48053067975` 已 completed / `success`（<https://github.com/Nick-LCY/DevSandbox/actions/runs/48053067975>），`build-windows`、`deploy-worker`、`create-release` 三个 job 全部 `success`；本次 run 首次实际执行新增的语音端点门禁，`build-windows` 内 artifact 上传前的步骤 `Verify voice endpoint in build` 日志为「语音端点校验通过：https://dev.sankabox.com/edge/stt；CSP 同源；52 个 JS 产物已扫描」。GitHub 正式 Release 已创建（<https://github.com/Nick-LCY/DevSandbox/releases/tag/v0.4.1>），`isDraft=false`、`isPrerelease=false`，发布时间为 `2026-12-08T11:54:14Z`；资产 `DevSandbox-0.4.1-windows-x64-setup.exe` 为 4,804,428 字节（约 4.58 MB），未签名。Cloudflare Worker 部署成功；部署后线上核验 `https://dev.sankabox.com/` 返回 200，主 chunk `assets/index-1ZFtLcZb.js` 确实包含 `dev.sankabox.com/edge/stt`，`POST /edge/verify` 与 `POST /edge/stt` 对空 JSON 均返回 400。Windows 打包版实机复验仍未完成，测试密钥、麦克风四态及 bracketed paste 写入按下时捕获的原终端仍待用户验证。
- `v0.4.2`（2026-12-09）：这是打包版 CSP 缺陷修复版，根因见 [[architecture/decisions/0025-桌面打包版禁止Tauri修改style-src.md|ADR 0025]]；版本内容为 `1a3dc11`（正式包 DevTools / F12）、`9090517`（终端前景令牌修正）、`9b3965b`（打包版 CSP 修复 + 校验脚本）、`f1ca0a2`（文档与 ADR 0025）、`4bbab42`（版本号 `0.4.2`）。annotated tag 对象 `0431ada` 已指向提交 `4bbab42` 并推送。Actions run `48203153670` 已 completed / `success`（<https://github.com/Nick-LCY/DevSandbox/actions/runs/48203153670>），`build-windows`、`deploy-worker`、`create-release` 三个 job 全部 `success`；本次 run 首次同时实际运行并通过语音端点门禁与桌面 CSP 门禁，日志原文分别为「语音端点校验通过：https://dev.sankabox.com/edge/stt；CSP 同源；52 个 JS 产物已扫描」与「桌面 CSP 校验通过：已禁用 style-src 修改；style-src 含 'unsafe-inline'」。GitHub 正式 Release 已创建（<https://github.com/Nick-LCY/DevSandbox/releases/tag/v0.4.2>），`isDraft=false`、`isPrerelease=false`，发布时间为 `2026-12-09T01:25:53Z`；资产 `DevSandbox-0.4.2-windows-x64-setup.exe` 为 4,805,504 字节（约 4.58 MB），未签名。Cloudflare Worker 部署成功；部署后线上核验 `https://dev.sankabox.com/` 返回 200；对 `POST /edge/stt` 与 `POST /edge/verify` 发送空 JSON 均返回 400，核验口径为非法请求的正常拒绝。用户已确认 Windows 打包版终端 ANSI 颜色恢复、语音输入正常；toast 圆环、拖拽宽度、进度条、Shiki 高亮、visualViewport / 语音浮层位置等动态行内样式能力仍未由用户逐项确认。
- `v0.5.0`（2026-12-11）：本轮内容包括手机端功能增强整轮与按真机反馈的修补、代理代码修复（将 `mcr.microsoft.com` 加入白名单，禁用 IPv6 解析以修复拉取时的 502 错误）以及基础镜像版本解耦。本轮提交包括 `7b9ef6b`（feat(console): 手机端功能增强：语音立即录音、十键键条、工作区视图与笔记）、`071ef51`（docs: 收口手机端功能增强轮）、`cca24a4`（fix(console): 按真机反馈调整手机端文件、笔记与顶栏）、`4d304ee`（docs: 收口手机端真机反馈修补并修正下载入口口径）、`de268891`（ci(base-image): 解耦基础镜像版本与软件版本挂钩）、`194102ff`（chore(release): 版本号 0.5.0）、`74b0436`（docs(release): 解耦基础镜像版本并记录 0.5.0 发布准备）。annotated tag 对象 `185fae2` 指向提交 `74b0436`，已推送。Release Actions run `48746441816` 已 completed / `success`（<https://github.com/Nick-LCY/DevSandbox/actions/runs/48746441816>），`build-windows`、`deploy-worker`、`create-release` 三个 job 全部 `success`；构建门禁日志原文要点为「语音端点校验通过：https://dev.sankabox.com/edge/stt；CSP 同源；52 个 JS 产物已扫描」与「桌面 CSP 校验通过：已禁用 style-src 修改；style-src 含 'unsafe-inline'」。GitHub 正式 Release 已创建（<https://github.com/Nick-LCY/DevSandbox/releases/tag/v0.5.0>），`isDraft=false`、`isPrerelease=false`，发布时间为 `2026-12-11T08:48:31Z`，已被标记为 Latest；资产 `DevSandbox-0.5.0-windows-x64-setup.exe` 为 4,808,936 字节（约 4.59 MB），未签名，SmartScreen 告警仍属已知限制。Cloudflare Worker 部署成功；部署后线上核验 `https://dev.sankabox.com/` 返回 200，`POST https://dev.sankabox.com/edge/stt`（空 JSON）返回 400，属非法请求的正常拒绝。本轮不发布基础镜像：Docker Hub 仍只有 `nicklin9907/sandbox-platform-base:0.4.2`，无 `latest`；`Publish Base Image` 工作流本次未被触发（该工作流已改为仅 `workflow_dispatch`）。
- `v0.6.0`（2026-12-14）：本轮新增图片与 PDF 预览，沿用 `v0.4.0`、`v0.5.0` 为用户可见的新能力递增次版本号的惯例。`v0.4.1`、`v0.4.2` 的修订号用于发布后缺陷修复，因此本轮不取 `v0.5.1`。
  - **版本内容**（`v0.5.0..v0.6.0`）包括 `8dbfbf5`（新增图片与 PDF 预览，修复 Obsidian 内嵌图片鉴权）、`fa53b9b`（PDF 连续滚动、双端六控件工具栏与旋转）、`1190ab6`、`41af133`（文档）、`01cc6df`（手机端终端单击透传鼠标事件并实时同步软键盘状态）、`e29cc33`（文档）、`3dce907`（压缩手机端软键盘开关行高）、`7eb53b0`（文档）与 `1e2f5da`（`chore(release): 版本号 0.6.0`）。
  - **版本与推送**。五处软件版本字段及 `apps/desktop/src-tauri/Cargo.lock` 本包条目均为 `0.6.0`。本地 `node scripts/verify-release-version.mjs v0.6.0` 与 Actions 日志均输出 `release version v0.6.0 matches 5 version files`。annotated tag `v0.6.0` 的对象 `52a2837` 指向 `1e2f5da`。`main` 与 tag 均已推送，远端 `git ls-remote` 核对一致，全程未强推。
  - **Release Actions** run `49231694676` 已 completed / `success`（<https://github.com/Nick-LCY/DevSandbox/actions/runs/49231694676>），`build-windows`、`deploy-worker`、`create-release` 三个 job 全部 `success`。构建门禁日志原文为「语音端点校验通过：https://dev.sankabox.com/edge/stt；CSP 同源；54 个 JS 产物已扫描」与「桌面 CSP 校验通过：已禁用 style-src 修改；style-src 含 'unsafe-inline'」。
  - **GitHub 正式 Release**（<https://github.com/Nick-LCY/DevSandbox/releases/tag/v0.6.0>）于 `2026-12-14T07:08:33Z` 发布，`isDraft=false`、`isPrerelease=false`，已标记为 Latest。资产 `DevSandbox-0.6.0-windows-x64-setup.exe` 为 **7,010,005 字节（约 6.69 MiB）**，未签名，SmartScreen 告警仍属已知限制。相比 `v0.5.0` 的 4,808,936 字节（约 4.59 MiB）增加 2,201,069 字节，源于安装包新增 PDF 预览所需的 pdf.js 主库、Worker 和辅助资产，属于预期增长。分包明细见 [[tasks/file-preview-extension/RESULTS.md#依赖与构建产物实证|预览构建产物]]。
  - **线上核验**。Cloudflare Worker 部署成功，`https://dev.sankabox.com/` 返回 200，`POST https://dev.sankabox.com/edge/stt`（空 JSON）返回 400，属非法请求的正常拒绝。本轮不发布基础镜像，`base-image/Dockerfile` 的 `BASE_VERSION` 仍为 `0.4.2`，未触发 `Publish Base Image` 工作流。
  - **本地预检边界**。NSIS 需 Windows runner，本地未出包，安装包数量与非空检查由 Actions 执行。`base-image/verify-rootless.sh` 与宿主级 root 测试需要真实 systemd 用户会话，本地未执行。沙箱前端全量单测中 `TerminalPanel` 会话焦点回填用例偶发失败一次，单文件复跑及随后两轮全量复跑均通过。该用例存在已知时序问题，本次预检未改测试或业务代码。
  - **用户真机验收（2026-12-14）**。Windows x64 安装上述 NSIS 包、启动与连接均通过。Windows 桌面壳与 Android 手机均能打开[[tasks/file-preview-extension/RESULTS.md#真机验收（2026-12-14）|图片与 PDF 预览]]。Android Chrome 长按方向键连发且无文字选择框或长按菜单，系统手势收键盘后焦点与中文输入法组合态验证通过。终端运行 `cat -v` 后单击可见 SGR 鼠标上报。用户当前无可用 iOS 设备，iOS 预览与 [[tasks/mobile-enhancement/05-terminal-tap-keyboard.md#真机验收清单|iOS Safari 终端三项]]均未验证。文件预览和手机端终端均未跑 Playwright。

- `v0.7.0`（2026-12-21）：Linux 公开试用与自托管控制台正式发布。tag 指向 commit `5bb8e77`；Actions run `50783270375` 的 `build-windows`、`build-linux-release`、`deploy-worker`、`create-release` 全绿；GitHub Release 为 Latest。资产：Windows exe **7,013,308 B**、Linux tar.gz **5,557,673 B**、`install.sh` **26,695 B**、`SHA256SUMS` **174 B**。摘要覆盖脚本与 tar.gz；Windows exe 通过 GitHub API digest 核对。Linux 安装与自托管在 Ubuntu 24.04.5 隔离 VM 的 deploy2 全新安装通过，涵盖下载校验、同端口默认自托管、健康字段 `version=0.7.0` / `build=5bb8e774740b` / `api_version=1`、busybox 沙箱命令、`--web-ui off/on`、卸载重装后的令牌哈希与沙箱数据保留。线上 `dev.sankabox.com` 已切换到 `index-IwNyb1g8.js`，包含 `0.7.0`、`api_version` 与 `sandbox-hosting`；浏览器只加载页面，未连接后端；无凭据 `/edge/verify` 返回 `400 BAD_REQUEST`（非 500）。端口冲突本次自动选到 1024，功能有效但不够友好；exe 不在 `SHA256SUMS`；Windows 包仅 CI 构建成功，未在 Windows 真机安装。iOS 与旧 root 技术债仍未解决。
- `v0.7.1`（2026-12-22）：Linux 安装器权限修复版（`umask 077` 下实例专属解释器与 venv 停在 `0744`、服务账号 exec 报 EACCES）。tag 指向 commit `14b969d68ab3`；Actions run `51018551652` 已 completed / `success`（<https://github.com/Nick-LCY/DevSandbox/actions/runs/51018551652>），`build-windows`、`build-linux-release`、`deploy-worker`、`create-release` 四个 job 全部 `success`；GitHub 正式 Release 已创建并标记为 Latest（<https://github.com/Nick-LCY/DevSandbox/releases/tag/v0.7.1>）。资产：Windows exe **7,012,651 B**、Linux tar.gz **5,560,428 B**、`install.sh` **26,695 B**、`SHA256SUMS` **174 B**；`SHA256SUMS` 覆盖 `install.sh` 与 tar.gz，两行校验均通过，Windows exe 仍不在摘要内、digest 由 GitHub API 核对。正式 `install.sh` 与仓库 `scripts/linux/install.sh` 同内容，`RELEASE_TAG=v0.7.1` 唯一；包内 `VERSION=0.7.1`、`BUILD=14b969d68ab3`。Linux 侧用**正式 v0.7.1 资产**在 Ubuntu 26.04.1 隔离 VM 全新安装通过（下载托管的解释器落地 `0755`、令牌 `0600`、服务启动无需补救），实际 Ubuntu 26.04 主机从已手工修好的 `v0.7.0` 升级正式版正常，端口、配置、令牌、模板与缓存均保留。线上 `dev.sankabox.com` 已切换到新主 chunk，产物含 `0.7.1` 与构建短哈希，其 sha256 与包内同文件一致；浏览器只加载页面，未连接后端。本轮不发布基础镜像，`base-image/Dockerfile` 的 `BASE_VERSION` 仍为 `0.4.2`。Windows 包仅 CI 构建成功，未在 Windows 真机安装。


## 状态口径（不得越界声明）

- **workflow 文件已交付 ≠ 已发布**：只有真实 `vX.Y.Z` tag 触发的 run 才能作为线上部署与 Release 成功的证据。
- 未 push 真实 tag 之前，不得声称 Cloudflare Worker 已线上部署、GitHub 正式 Release 已创建。
- 首次真实 tag 发布的任务与留档见 [[tasks/phase3-desktop/11-first-tag-release.md|首次真实 tag 发布]] 与 [[tasks/phase3-desktop/RESULTS.md|三期留档]]。
