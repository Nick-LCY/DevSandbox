---
prd: prds/linux-installer.md
status: done
---
# 任务：统一版本发布

> 本任务属 [[tasks/linux-installer/README.md|Linux 公开试用安装器任务集]]。

## 目标

把 Linux 后端包、安装脚本与完整性校验文件纳入既有发布链：同一 tag 同版本产出，版本一致性校验扩容到新增产物。

## 完成标准

- [x] 同一 `vX.Y.Z` tag 产出 Windows 安装包、前端 Worker 产物、Linux 后端包、`install.sh`、`SHA256SUMS`（v0.7.0 已由真实 tag 触发并全部产出）。
- [x] 三个 Linux 资产命名固定：`install.sh`、`devsandbox-linux-x86_64.tar.gz`、`SHA256SUMS`，位于该版本 Release 的常规资产位置。
- [x] `SHA256SUMS` 覆盖该版本的 Linux 发布物，内容与实际资产一致（覆盖 `install.sh` 与发布包两个文件）。
- [x] 版本一致性校验覆盖新增的 Linux 后端包与安装脚本版本字段；任一不一致即阻断发布。
- [x] 基础镜像发布保持独立手动触发，本任务不改动其流程。
- [x] Release 资产可被安装器按固定 URL 取到，且下载后校验通过（v0.7.0 真实发布后已在 Ubuntu 24.04.5 隔离 VM 的 deploy2 全新安装验证）。
- [x] 发布链改动与既有发布流程约定一致，见 [[conventions/release-process.md|发布流程与版本记录]]。

## 进展

### 交付内容

- **统一版本更新命令**：`scripts/set-release-version.mjs`（`node scripts/set-release-version.mjs 0.7.0`，支持 `--dry-run` / `--check`），一次改齐全部软件版本字段：Web / Windows / Worker 三份 `package.json`、`tauri.conf.json`、`Cargo.toml` / `Cargo.lock`、Python 工作区三份 `pyproject.toml` 与 `uv.lock` 三个工作区条目、核心包运行时 `__version__`、安装脚本 `RELEASE_TAG`。字段清单集中在 `scripts/release-version-fields.mjs`。
- **版本门禁扩容**：`scripts/verify-release-version.mjs` 由 5 个字段扩到 14 个（含安装脚本 `RELEASE_TAG` 唯一性检查），任一不一致即失败；基础镜像版本不在门禁内。
- **Linux 打包脚本**：`scripts/build-linux-release.py`，约定入口 `uv run --no-project scripts/build-linux-release.py --tag v0.7.0 --output DIR`。产出固定三个文件；版本门禁不通过即中止且不产出任何文件；tar 内无顶层前缀、只有普通文件与目录；`VERSION` 为纯版本号加换行，`BUILD` 为 git 短哈希。
- **发布链**：`.github/workflows/release.yml` 新增 `build-linux-release` job（构建 → 摘要校验 → 出包测试 → 上传 artifact），`create-release` 改为 `needs: [deploy-worker, build-linux-release]`，在**同一次** `gh release create` 里同时挂上 Windows 安装包与 Linux 三件套。所有 action 按完整 SHA 固定（新增 `astral-sh/setup-uv` v9.0.0）。

### 包内白名单

`apps/{pyproject.toml,.python-version,uv.lock}`、`apps/core/{pyproject.toml,src,root}`、`apps/web/backend/{pyproject.toml,src}`、`scripts/linux/*.py`，加上生成的 `VERSION` 与 `BUILD`。测试、缓存、构建产物、`node_modules` 等一律不收录；`__pycache__`、`*.pyc`、`.pytest_cache`、`*.egg-info` 即使落在白名单目录内也排除。包内 `apps/` 目录可直接 `uv sync --frozen --no-dev --no-editable --all-packages`。

### 验证

- 自动化覆盖：`scripts/tests/test_build_linux_release.py`，**17 项全通过**（含三产物命名与内容、`SHA256SUMS` 与实际摘要一致、`sha256sum -c` 通过、tar 布局与白名单、生成文件排除、`VERSION` / `BUILD` 内容、可复现构建、版本不一致中止且不产出文件、出包测试、发布链三件套同发、action 全 SHA 固定、仓库版本字段一致）。安装侧测试另 **95 项通过**（安装 + 打包合计 **112**）。
- 出包测试实测：三件套摘要与 `SHA256SUMS` 一致；解包后 `uv sync --frozen --no-dev --no-editable --all-packages` 成功，`sandbox_platform` / `sandbox_console` 可导入，安装版本显示 `0.7.0`。
- 版本字段：`node scripts/verify-release-version.mjs v0.7.0` 通过（matches 14 version files）；`uv lock --check` 通过。
- **自托管接入（本轮新增）**：Linux 包内新增统一前端 dist 与 `--frontend-dist`；默认同端口安装、`--web-ui off/on`、入口 meta / 缓存头、同源默认地址 + 仅令牌、真实沙箱 / 终端 / 文件预览及语音 401 / 400 均已实测。详见 [[tasks/linux-installer/RESULTS.md#自托管接入|自托管接入]]。
- **发布状态**：`v0.7.0` 已发布，run `50783270375` 四个 job 全绿；Release 资产下载与校验由 Ubuntu 24.04.5 隔离 VM deploy2 全新安装通过。Linux 包与 `install.sh` 的 SHA256SUMS 校验通过，Windows exe 由 GitHub API digest 核对。

### 未覆盖

- **发布边界**：Windows 安装包仅 CI 构建成功，未在 Windows 真机安装；Windows exe 不在 `SHA256SUMS` 内，digest 由 GitHub API 核对。
- `SHA256SUMS` 覆盖 `install.sh` 与发布包两个文件：按本轮任务口径纳入（安装器仍只强制校验发布包那一行），PRD 已按 [[architecture/decisions/0033-Linux安装器采用脚本内置版本与只预检不代装口径.md|ADR 0033]] 同步修订，详见 [[conventions/release-process.md#Linux 发布物（统一版本发布）|发布约定]]。
- Windows 安装包由 CI 构建成功，但未在 Windows 真机安装验证。
- 本次端口冲突自动避让选到 1024，功能有效；后续可优化为从请求端口附近递增。

## 依赖

- 依赖任务 01（资产命名与下载校验口径）；可与任务 02、03、07 并行。
- 发布已完成；Windows 真机安装仍未验证，线上网页浏览器只加载页面，未连接后端。
