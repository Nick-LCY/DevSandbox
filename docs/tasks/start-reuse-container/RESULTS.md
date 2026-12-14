# 沙箱启停复用主容器交付留档

2026-12-14 UTC，`main` 分支代码基线 `55537e6`，首轮修复截至 `4d67ac1`，审查修复截至 `5b5288c`。本轮记录代码修复与定向验收，未将其归入已发布版本。

## 事故与根因

用户停止沙箱后再次启动，发现 `/workspace` 的文件全部丢失。修复前实机复现时，主容器 ID 从 `0526bca7…` 变为 `0b5ccf4b…`。`stop` 执行 `docker stop` 后容器仍在，后续 `start` 执行 `docker rm -f` 再 `docker run`，删除了包含用户文件的旧可写层。

`base-image/Dockerfile` 只创建 `/workspace` 并设置 `1777` 权限，没有 `VOLUME` 指令。事故实例未为该目录声明挂载，专属免 root Docker 下也没有对应卷。重新创建同名容器只能得到新的可写层。

## 决策与实现

按 [[architecture/decisions/0030-沙箱启动复用已有主容器.md|ADR 0030]] 复用主容器。`UserDaemon.inspect_container_state` 一次读取完整 ID 和运行标志。只有 Docker 明确报告目标不存在，才允许按元数据准备镜像、网络和挂载并创建主容器。不可达、权限不足或结果无法解析均报错。

`SandboxService.start` 对已运行的主容器直接同步 ID 和 `running`。已停止时原地 `docker start`。原地启动和缺失新建前都检查托管副本，已有容器不会因启动失败而被删除。命令返回后复查实际运行状态，原地启动还须核对 ID。首次创建也要确认容器在运行后才记为成功。

`stop` 仅对运行中的主容器执行 `docker stop`，保留 ID 和可写层。已停止或明确缺失时跳过主容器停止命令。主容器操作失败时保留错误并尽量复查，按可确认的事实更新元数据。明确缺失记为 `stopped` 并保留最后已知 ID。停止依赖容器失败只记 `ERROR`，不改变 REST 结果。

审查后停止确认弹窗使用以下原文。

> 停止沙箱会保留原容器。只要原容器仍在，再次启动就会继续使用它。删除沙箱，或在平台之外删除容器，容器内未挂载的文件将无法恢复。

## 首轮提交链

| 提交 | 交付内容 |
|---|---|
| `7d8ef15` | 严格探测主容器 ID 和运行状态，区分容器缺失与 Docker 故障 |
| `dced1c0` | 复用主容器，按实测结果同步启停状态 |
| `e6bce2e` | 覆盖可写层和环境保留、主容器缺失时新建等路径 |
| `4d67ac1` | 停止确认弹窗说明容器复用与删除风险，补充文案断言 |

## 首轮门禁与实机证据

下表引用本轮已提供的测试结果。全量 e2e 尚未运行。

| 范围 | 结果 |
|---|---|
| `test_lifecycle.py` | 49 passed |
| `test_image_cache_env.py` | 12 passed |
| `test_network_env.py` | 15 passed |
| `test_hardening.py` | 容器探测相关 13 个参数化用例通过 |
| `StopSandboxDialog.test.tsx` | 6 passed |

以下三项实机 root 测试均已通过。

| 用例 | 验证内容 |
|---|---|
| `test_root_lifecycle.py::test_full_lifecycle_create_stop_start_delete` | 未挂载的 `/workspace/restart-check.txt` 写入 `keep-me`。停止后和再启动后容器 ID 均与原值相同，元数据 ID 一致，读回内容仍为 `keep-me` |
| `test_root_file_injection.py::test_start_fails_when_staged_copy_is_gone` | 托管副本缺失时启动报错，原容器仍存在且已停止，ID 保持不变 |
| `test_root_lifecycle.py::test_stop_keeps_dependencies_by_default` | 按用例断言，默认一并停止依赖，显式传 `stop_dependencies=False` 时依赖继续运行 |

## 已知边界

- 本次未改动 `base-image/Dockerfile`、`/workspace` 位置或挂载契约。删除沙箱回收未挂载文件，用户声明的宿主挂载源不受影响。外部删除容器后无法恢复旧可写层，已丢数据无法通过本次修复找回。
- 复用时保留原镜像与环境，不按配置漂移重建。缓存地址和令牌只在新建主容器时注入。控制台启停无法补齐 CLI 创建时缺少的凭据，也无法使旧容器获得轮换后的令牌。文件注入副本仍需显式刷新。
- REST 请求、响应模型和元数据字段不变。三个模块的文档修改见 [[tasks/start-reuse-container/02-documentation.md|已应用的改动摘要]]。

## 审查修复与复验

| 提交 | 内容 |
|---|---|
| `a1e68ca` | 专属守护进程可用后立即探测，先校验副本再准备共享代理。按完整 ID 启停并按名称复核 |
| `1ade631` | 首次创建与主容器缺失时都核对 `run` 的完整 ID。按 ID 登记回滚，独立回收平台网络。及时保存实测状态，隔离依赖操作异常 |
| `b1cf78d` | 增加确定性替换、创建冲突、回滚失败与探测故障测试，按容器 ID 记录环境变量 |
| `5b5288c` | 停止弹窗说明原容器仍在的前提与外部删除风险 |

### 回归证据

使用最终版测试与 `4d67ac1` 的核心包源码做对照。下表中的失败均在本轮修复后通过。N2 单独比较两种测试模拟。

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

核心包在 `apps/core` 目录执行。设置 `DOCKER_HOST=unix:///nonexistent-test-docker.sock` 隔离宿主 Docker，默认 `PYTHONPATH=src`。最终版测试回放旧实现时，以 `git archive 4d67ac1 apps/core/src` 导出源码，改用 `PYTHONPATH=/tmp/start-reuse-baseline/apps/core/src`，工作区文件保持不变。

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

本轮合计 119 项通过，未运行 root 或 e2e。`uvx --offline ruff check` 覆盖自 `55537e6` 以来改动的全部 11 个 Python 文件，`bash -n base-image/cached-images` 与 `git diff --check` 均通过。模块文档旧承诺复检见 [[tasks/start-reuse-container/02-documentation.md|已应用的改动摘要]]。
