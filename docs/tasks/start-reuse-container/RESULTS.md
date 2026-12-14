# 沙箱启停复用主容器交付留档

2026-12-14 UTC，`main` 从基线 `55537e6` 修复至 `5e262d0`，未归入已发布版本。真机确认停止再启动保留主容器 ID 和未挂载文件。全量 e2e 仅运行一次，4 条失败均判定为既有问题，本轮未修复，未发现新增回归。

## 事故与根因

用户停止沙箱后再次启动，发现 `/workspace` 的文件全部丢失。`stop` 执行 `docker stop` 后容器仍在，后续 `start` 执行 `docker rm -f` 再 `docker run`，删除了包含用户文件的旧可写层。

事故宿主日志显示，2026-12-14 07:33:10 UTC 执行 `docker rm -f`，07:33:11 销毁旧容器 `a55e6b8f`，07:33:12 创建新容器 `85e9a272`。旧容器的 9 个 bind mount 均未覆盖 `/workspace`。按应用日志原始时间，同一路径在 15:27 返回 HTTP 200，15:34 返回 HTTP 404。另一次修复前实机复现中，主容器 ID 从 `0526bca7…` 变为 `0b5ccf4b…`。

`base-image/Dockerfile` 只创建 `/workspace` 并设置 `1777` 权限，没有 `VOLUME` 指令。事故实例未为该目录声明挂载，专属免 root Docker 下也没有对应卷。重新创建同名容器只能得到新的可写层。

## 决策与实现

按 [[architecture/decisions/0030-沙箱启动复用已有主容器.md|ADR 0030]] 复用主容器。`UserDaemon.inspect_container_state` 一次读取完整 ID 和运行标志。只有 Docker 明确报告目标不存在，才允许按元数据准备镜像、网络和挂载并创建主容器。不可达、权限不足或结果无法解析均报错。

`SandboxService.start` 对已运行的主容器直接同步 ID 和 `running`。已停止时原地 `docker start`。原地启动和缺失新建前都检查托管副本，任何启动分支都不删除已有容器。原地启动按首次探测的完整 ID 操作，前置检查失败后复查也用该 ID 判断同名冲突。新建时按 `docker run` 返回的完整 ID 复核。两条路径均须确认目标容器正在运行才记为成功。

首次创建沙箱时，只有同名容器的 `sandbox.platform/name` 匹配沙箱名且 `sandbox.platform/managed` 为 `true`，才允许按已核验的完整 ID 清理。归属无法确认时拒绝创建。创建失败只按本次 `docker run` 成功返回的完整 ID 回滚容器。

`stop` 仅对运行中的主容器执行 `docker stop`，保留 ID 和可写层。已停止或明确缺失时跳过主容器停止命令。主容器操作失败时保留错误并尽量复查，按可确认的事实更新元数据。明确缺失记为 `stopped` 并保留最后已知 ID。停止依赖容器失败只记 `ERROR`，不改变 REST 结果。

审查后停止确认弹窗使用以下原文。

> 停止沙箱会保留原容器。只要原容器仍在，再次启动就会继续使用它。删除沙箱，或在平台之外删除容器，容器内未挂载的文件将无法恢复。

## 提交链

`55537e6..5e262d0` 共 11 个提交，经 `HEAD` 与 `main` 的 reflog 交叉核对，按从新到旧排列。

```text
5e262d0 fix(core): 启动前置检查失败时按首次探测的容器 ID 判断冲突
24f0201 fix(core): 核验同名容器归属并在创建回滚时保护其他容器的可写层
0249e8b docs: 同步沙箱启停、缓存令牌与文件保留约定，归档审查验证
5b5288c fix(web): 说明复用原容器的前提和外部删除的文件风险
b1cf78d test(core): 覆盖启停身份竞态、同名冲突、失败回滚与环境保留
1ade631 fix(core): 校验新建容器归属，保留实测状态并隔离依赖停止和回滚失败
a1e68ca fix(core): 先探测主容器并校验副本，再准备代理，按完整 ID 启停并复核身份
4d67ac1 fix(web): 在停止弹窗说明容器复用和删除时的文件风险
e6bce2e test(core): 验证启停保留容器可写层及已有环境并覆盖缺失分支
dced1c0 fix(core): 启动时复用原容器并按实测状态同步启停结果
7d8ef15 feat(core): 严格探测主容器 ID 和运行状态并区分 Docker 故障
```

## 最终回归

| 验证项 | 实测结果 |
|---|---|
| 核心包定向单测 `test_lifecycle.py`、`test_image_cache_env.py`、`test_network_env.py`、`test_hardening.py` 定向选择 | 最终一轮 **126 passed**。早期分文件结果依次为 49 + 12 + 15 + 16，另一次审查记录含前端共 119 passed，各轮不累加 |
| `uvx --offline ruff check` | 覆盖自 `55537e6` 起全部改动的 Python 文件，`All checks passed` |
| `git diff --check` | 通过 |
| 前端 `StopSandboxDialog.test.tsx` | 6 passed |
| 真机定向 root 用例（`5e262d0`） | **3 passed / 0 failed / 0 skipped**，141.25 秒 |
| 真机手工核验同名容器归属 | 创建被拒绝，原容器 64 位 ID 与标签保持不变 |
| 全量 e2e（`workers=1`） | **112 条，108 passed / 4 failed / 0 skipped**，19 分 24.681 秒 |

### 真机证据

已有非平台管理的同名容器时，创建返回 `LifecycleError … 同名容器已被非本平台管理的容器占用`。核对完整 ID 和标签确认原容器未被替换。已有账号回滚后的访问限制见下文「已知边界」。

| 用例 | 验证内容 |
|---|---|
| `test_root_lifecycle.py::test_full_lifecycle_create_stop_start_delete` | 未挂载的 `/workspace/restart-check.txt` 写入 `keep-me`。停止后和再启动后容器 ID 均与原值相同，元数据 ID 一致，读回内容仍为 `keep-me` |
| `test_root_file_injection.py::test_start_fails_when_staged_copy_is_gone` | 托管副本缺失时启动报错，原容器仍存在且已停止，ID 保持不变 |
| `test_root_lifecycle.py::test_stop_keeps_dependencies_by_default` | 按用例断言，默认一并停止依赖，显式传 `stop_dependencies=False` 时依赖继续运行 |

### 全量 e2e 与失败归因

```bash
cd apps/web/frontend && VOICE_TEST_PORT=8311 pnpm run test:acceptance
```

**全量仅运行一次。4 条失败均为既有问题，本轮未修复，新增回归为零。** 下表路径相对 `apps/web/frontend`。单项复跑只用于归因，不改变全量结果。

| # | 用例 | 判定 | 失败现象与证据 |
|---|---|---|---|
| 1 | `tests/specs/01-lifecycle.spec.ts:46` | 既有，基线复现 | `01-lifecycle.spec.ts:133:13` 等待桌面删除弹窗 10000ms 超时。`src/lib/device-branch.ts:2` 在 `width < 1024px` 时判为移动端，`Workbench.tsx:703` 提前返回，第 868 行的 `DeleteSandboxDialog` 不渲染。 |
| 50 | `tests/specs/12-file-transfer.spec.ts:779` | 既有，历史日志佐证 | 回到根目录再点静态面包屑，`12-file-transfer.spec.ts:819` 的列目录计数断言报 `Expected 3 / Received 4`。2026-12-07 13:52 UTC 旧验收日志已有相同断言和结果，本次单跑通过。 |
| 101 | `tests/specs/21-voice-input.spec.ts:294` | 既有，基线复现 | `21-voice-input.spec.ts:309:11` 等待转写请求 15000ms 超时，`Expected 1 / Received 0`。拖拽用例实际按压约 200ms，低于 `src/lib/audio-capture.ts:3` 规定的最短录音时长 400ms。 |
| 104 | `tests/specs/22-mobile-support.spec.ts:160` | 既有，基线复现 | `22-mobile-support.spec.ts:183:79` 等待 `page-sandbox-detail-obsidian-vault-tree` 30000ms，元素不存在。用例在第 189 行点击「文件树」之前就断言树可见。`ObsidianWorkspace.tsx:435` 的移动视图默认为 `preview`，第 1023–1052 行仅在 `mobileView === 'tree'` 时渲染树。 |

基线用 `git worktree add --detach` 检出 `55537e6`，在独立工作树中用 pnpm 离线安装依赖并执行 `uv sync --offline`，使用独立的 `SANDBOX_PLATFORM_HOME` 与代理端口。只复跑 #1、#101、#104，结果为 3 failed，错误文本及栈行列号均与 `5e262d0` 一致。#50 的判断依据是旧日志与本次单跑结果。

## 已知边界

- 本次未改动 `base-image/Dockerfile`、`/workspace` 位置或挂载契约。删除沙箱回收未挂载文件，用户声明的宿主挂载源不受影响。外部删除容器后无法恢复旧可写层，已丢数据无法通过本次修复找回。
- 复用时保留原镜像与环境，不按配置漂移重建。缓存地址和令牌只在新建主容器时注入。控制台启停无法补齐 CLI 创建时缺少的凭据，也无法使旧容器获得轮换后的令牌。文件注入副本仍需显式刷新。
- **宿主代理 CA 丢失且专属守护进程未运行。** `start` 须先安装本地合并 CA 束，缺少代理 CA 时在启动守护进程前报错。流程不会提前重建共享代理，也不会删除已有容器。
- **沿用已有账号时的创建冲突回滚。** 非平台同名容器导致创建被拒后，账号、家目录与容器数据仍在，但回滚会停止专属 Docker 守护进程、删除 systemd 用户单元并清空子 UID/GID 映射。须重新登记映射、写入单元并启动守护进程才能再次访问原容器。仅对本次新建的账号，回滚才会先检查其他容器并在有其他容器或无法枚举时保留整套用户资源。验收口径见 [[current-state.md#待办|回滚一致性待办]]。
- REST 请求、响应模型和元数据字段不变。三个模块的文档修改见 [[tasks/start-reuse-container/02-documentation.md|已应用的改动摘要]]。

## 早期审查修复与复验（截至 `5b5288c`）

| 提交 | 内容 |
|---|---|
| `a1e68ca` | 专属守护进程可用后立即探测，先校验副本再准备共享代理。按完整 ID 启停并按名称复核 |
| `1ade631` | 首次创建与主容器缺失时都核对 `run` 的完整 ID。按 ID 登记回滚，独立回收平台网络。及时保存实测状态，隔离依赖操作异常 |
| `b1cf78d` | 增加确定性替换、创建冲突、回滚失败与探测故障测试，按容器 ID 记录环境变量 |
| `5b5288c` | 停止弹窗说明原容器仍在的前提与外部删除风险 |

### 回归证据

使用该轮审查后的测试与 `4d67ac1` 的核心包源码做对照。下表中的失败均在本轮修复后通过。N2 单独比较两种测试模拟。

| 项目 | 测试 | 修复前的现象 |
|---|---|---|
| C1 | `test_start_running_container_is_idempotent`、`test_start_creates_container_only_when_missing`、`test_ca_installed_before_daemon_start`、`test_container_probe_failure_never_creates_or_removes[start]` | 首次探测前已经调用代理 |
| C1 | `test_start_missing_staged_files_preserves_existing_container`、`test_start_missing_staged_files_skips_creation` | 两个副本缺失分支均调用代理 1 次，预期 0 次 |
| C2 | `test_stop_start_reuses_existing_container`、`test_replacement_during_main_command`、`test_start_existing_container_does_not_reinject_env` | 命令按名称操作。命令执行前或执行后替换同名容器时，启动目标断言失败，停止未报告身份冲突 |
| W1 | `test_start_rejects_replacement_after_run`、`test_create_rejects_replacement_and_rolls_back_by_id` | 缺失补建与首次创建都将替代容器误判为成功 |
| W2 | `test_stale_state_corrected_before_failed_precheck`、`test_command_timeout_preserves_cause_and_last_state` | 前置校验失败或 `start`、`stop`、`run` 超时后复查失败，磁盘仍保留过期状态 |
| W3 | `test_dependency_permission_error_is_nonfatal` | 网络探测与依赖停止两处 `PermissionError` 都中断了调用 |
| W4 | `test_create_conflict_never_removes_competitor`、`test_create_bad_run_id_never_removes_by_name`、`test_create_rollback_logs_removal_failure_without_masking_error` | 名称冲突后按名称删除，四种非法 ID 未拒绝，回滚删除非零结果漏报或删除目标错误。覆盖平台与用户指定两类网络 |
| W5 | `说明停止后保留原容器和删除时的文件风险` | 原文缺少「只要原容器仍在」 |
| N2 | `test_run_conflict_preserves_competitor` | 单独换回只返回冲突文本的旧模拟，两种状态均因竞争者 ID 为空而失败。真实创建竞争者的模拟在修复前后均通过，原有状态同步逻辑已能处理这类冲突 |

`test_inspect_container_state_rejects_unknown_results` 增加双行有效输出、错误退出码及缺失消息伴随非空标准输出。`test_stop_start_does_not_add_missing_credentials` 与 `test_start_existing_container_does_not_reinject_env` 从按 ID 保存的环境检查缺失值与原值。严格探测与环境保留是已有行为，缓存测试在旧实现上失败的是操作目标断言。

### 定向命令和结果

核心包在 `apps/core` 目录执行。设置 `DOCKER_HOST=unix:///nonexistent-test-docker.sock` 隔离宿主 Docker，默认 `PYTHONPATH=src`。该轮测试回放旧实现时，以 `git archive 4d67ac1 apps/core/src` 导出源码，改用 `PYTHONPATH=/tmp/start-reuse-baseline/apps/core/src`，工作区文件保持不变。

```bash
uv run --offline --no-project --python 3.12 --with pytest pytest -q tests/test_lifecycle.py --tb=short
uv run --offline --no-project --python 3.12 --with pytest pytest -q tests/test_image_cache_env.py --tb=short
uv run --offline --no-project --python 3.12 --with pytest pytest -q tests/test_network_env.py
uv run --offline --no-project --python 3.12 --with pytest pytest -q tests/test_hardening.py -k inspect_container_state
```

| 文件或选择器 | 修复前 | 修复后 |
|---|---|---|
| `test_lifecycle.py` | 初稿 42 通过、25 失败。扩展网络归属和删除异常参数后 42 通过、28 失败 | 70 通过 |
| `test_image_cache_env.py` | 两次均为 11 通过、1 失败 | 12 通过 |
| `test_network_env.py` | 本轮未跑旧实现 | 15 通过 |
| `test_hardening.py -k inspect_container_state` | 16 通过、59 未选中 | 16 通过、59 未选中 |

N2 对照在临时目录复制 `conftest.py` 和最终测试文件，仅将创建竞争者的调用换回原先的 `daemon.failures["run"] = "Conflict: name already in use"`。下列命令得到 2 项预期失败，正式模拟的两项通过已计入上述 70 项。

```bash
uv run --offline --no-project --python 3.12 --with pytest pytest -q /tmp/start-reuse-baseline/old-fake/test_lifecycle.py::test_run_conflict_preserves_competitor --tb=short
```

前端在 `apps/web/frontend` 执行，Node 为 `v22.23.1`。修复前 5 通过、1 失败，修复后 6 通过。

```bash
source ~/.nvm/nvm.sh
nvm use 22
pnpm exec vitest run src/components/workbench/StopSandboxDialog.test.tsx
```

该轮核心包与前端定向测试合计 119 项通过。`uvx --offline ruff check` 覆盖自 `55537e6` 以来改动的全部 11 个 Python 文件，`bash -n base-image/cached-images` 与 `git diff --check` 均通过。模块文档旧承诺复检见 [[tasks/start-reuse-container/02-documentation.md|已应用的改动摘要]]。
