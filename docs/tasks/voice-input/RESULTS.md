# 控制台终端语音输入：全轮收口留档（2026-12-07）

> 本轮把控制台终端的 BYOK 按住说话能力落成：官方构建期绝对端点、Worker 代发、Workers AI 批量转写、跨块连续重采样、本地静音过滤、可拖拽圆形控件，以及按下时捕获并钉住的终端粘贴句柄。
> 需求见 [[prds/voice-input.md|控制台终端语音输入 PRD]]；任务集见 [[tasks/voice-input/README.md|控制台终端语音输入任务集]]；架构决策见 [[architecture/decisions/0022-控制台语音输入采用构建期绝对端点与BYOK代发.md|ADR 0022]] 与 [[architecture/decisions/0023-控制台语音插入采用捕获粘贴句柄与转写期钉住.md|ADR 0023]]。

**状态：01~05 已完成并核销；06 保持 todo，桌面打包安装形态尚未验证。代码已在 `origin/main`，本轮未打 tag、未部署。**（此行为 2026-12-07 收口时状态；2026-12-10 的追加订正见第八节。）

## 一、本轮定位与提交链

本轮交付的是官方控制台构建的终端语音输入闭环：用户在设置页配置自己的 Cloudflare Account ID / API Token，按住按钮录音，松开后由 Worker 代发 Workers AI 批量转写，再把结果插入按下时捕获的终端实例。自托管 / 换域名部署语音不可用是构建期绝对端点带来的明确非目标。

提交链为 `e7d8024..10f9e68`，共 **15 个提交**：

`6e8fee9` 拆分任务集与 PRD 口径修订 → `e25eea0` Worker 端点与构建期绝对路由 → `2cc705a` 语音设置与录音采集 → `d1a66e9` 修正 Worker 路由拦截口径 → `ec93fe4` 终端绑定与悬浮框 → `0460cd3` 端到端验收 → `426e064` 开发态代理语音端点 → `7659cc4` 修正 Worker 入口导出形状 → `40abb0d` 测试密钥改用 Workers AI 作用域校验并修正网关错误归类 → `10a32d6` 规整凭据输入并在上游前拦截非法格式 → `d22a733` 控件改为可拖拽圆形按钮 → `2a361f3` 录音态绿色水波与本地静音过滤 → `61d1bd1` 重采样改为跨块连续相位 → `362f278` 同步凭据格式与设置页签基线 → `10f9e68` 修正凭据与终端覆盖层边界。

## 二、门禁数字汇总

| 范围 | 门禁 | 结果 |
|---|---|---|
| 核心包 | 非 root 全量 pytest | **569 passed / 0 failed / 29 deselected**（收集 **598**） |
| 核心包 | root 专属首轮回归 | **29 passed / 1051 deselected** |
| 核心包 | root 专属收尾复跑 | 在 `test_sandbox_without_mounts_only_has_socket` 处停滞并超时；`docker image inspect busybox` 返回 **1**，宿主缺 `busybox` 镜像，属环境缺失，非代码问题 |
| 后端 | 全量 pytest | **482 passed / 0 failed** |
| 前端 | 全量 Vitest | **73 文件 / 1212 passed / 0 failed** |
| 前端 | `typecheck` 与 `typecheck:tests` | 双零错 |
| 前端 | `build` | 成功（**2939 modules**） |
| Worker | 单测 | **7 passed** |
| 桌面 | `cargo test` | **49 passed** |
| 核心包与后端 | ruff | `All checks passed` |
| e2e | 全量，未分批 | **103 项 → 101 passed / 2 failed / 0 skipped**，**18.3 分钟** |
| e2e | 两条失败独立复跑 | 均通过：`08-file-injection` 全量时终端会话退出码 **137**，以及 `12-file-transfer` 根 crumb 既有已知脆化项 |
| Terraform | `fmt -check -recursive` / `validate` | fmt 无输出；validate 通过 |
| hardening | `apps/core/tests/test_hardening.py::test_rollback_keeps_preexisting_user` | 首轮因镜像代理 **120 秒**未就绪失败；独立复跑通过 |

全量 e2e 的两条失败均已独立复跑通过，但全量结果仍按 **101 passed / 2 failed** 留档；其中 `08-file-injection` 的退出码 137 疑似并发资源问题，`12-file-transfer` 为既有脆化项，不能抹平为全量全绿。

## 三、打样结论

### 3.1 上游音频体已闭合

Worker 以 JSON `{ audio: <base64 WAV> }` 调用 `@cf/openai/whisper-large-v3-turbo`，上游实测接受该形态，返回 **200** 与文本。因此 Worker 不需要为音频体形态做整体缓冲改造；长录音仍受请求体、Worker、上游接口与套餐边界约束，不能从本次形态验证推导长录音成功承诺。

「测试密钥」不是只检查字段或只验证 Token：Worker 代发两次调用，先请求 `GET /user/tokens/verify` 证明 Token 有效，再请求 `GET /accounts/{id}/ai/models/search` 证明账户配对与 Workers AI 可用。原先误用 `GET /accounts/{id}`，该接口要求 Account Settings 读权限，与只含 Workers AI 权限的专用 Token 冲突，已改为 Workers AI 作用域校验。

### 3.2 桌面权限现状

用户在桌面 dev 形态自测通过；未记录操作系统，也未记录是否为打包安装形态。Windows 打包安装形态当时尚未执行验证，原留给 06 桌面自定义协议形态实机验证包，需要 Windows 真机。

## 四、实现要点

- 语音端点是构建期绝对常量 `VOICE_INPUT_EDGE_STT_URL`，官方值为 `https://dev.sankabox.com/edge/stt`；`/edge/verify` 从同基址派生。Worker 的 `run_worker_first` 只拦截 `/edge/stt` 与 `/edge/verify` 两条具体路径。
- Worker 代发用户 BYOK 请求；测试密钥采用 Token 校验与 Workers AI 作用域校验两次调用组合。凭据输入在上游请求前做格式拦截。
- 录音链路为设备采样率 → 跨块连续相位重采样到 **16 kHz** 单声道 **16-bit** → WAV → base64；WAV 头中的输出速率与实际输出一致，不按块独立取整。
- 本地静音过滤只在 **RMS 低于 -45 dBFS 且峰值低于 -38 dBFS** 时丢弃；命中后不请求、不提示、不写终端，静默结束。
- 控件为单个 **56px** 圆形绿色按钮，默认位于终端区右下角，距右、下各 **24px**；位置持久化并受视口钳制。按下后以位移阈值 **8px**、判定窗 **120ms** 区分录音与拖拽；窗口内未超阈值才开麦（时长从按下算起），超过阈值即判定拖拽并丢弃本次录音，随后按钮跟随指针。
- 录音态使用外圈绿色水波扩散；`prefers-reduced-motion` 时退化为静态描边。错误以按钮上方临时气泡显示 PRD 固定文案，容器穿透语义保持不变。
- 按下瞬间捕获并钉住 xterm 实例的粘贴句柄；转写已经发起后切换标签仍写入原目标。终端实例失效时静默丢弃，不按 `sessionId` 延迟查找，也不转移到新会话；成功插入沿用实例的 bracketed paste 路径，不自动回车。

## 五、已知边界与留白

1. 自托管或换域名部署时，构建期绝对端点仍指向官方 Worker，语音不可用；这是明确非目标，不通过运行时同源推导补救。
2. 不设人为录音时长上限，但长录音受请求体上限、Worker 内存、上游接口与套餐约束；超过实际边界按 413 固定文案反馈。
3. Windows 打包安装形态尚未验证；桌面 dev 形态用户自测通过，但操作系统与是否为打包形态未记录，不能替代 06 的 Windows 真机证据。
4. root 专属套件收尾复跑受宿主环境限制：缺 `busybox` 镜像，`docker image inspect busybox` 返回 **1**，因此在 `test_sandbox_without_mounts_only_has_socket` 处停滞并超时；首轮 **29 passed / 1051 deselected** 仍如实保留。
5. e2e 全量 **103 项**出现两条失败：`08-file-injection` 的终端退出码 **137** 疑似并发资源问题，`12-file-transfer` 根 crumb 为既有脆化项；两条独立复跑均通过，未据此改写全量数字。
6. 测试与运行形态仍受 `volume` 配置和并发资源限制影响；并发较高时可能放大终端会话、镜像代理或宿主资源的环境噪声。
7. `test_hardening.py::test_rollback_keeps_preexisting_user` 首轮镜像代理 **120 秒**未就绪，独立复跑通过；这类代理就绪问题不等同于代码失败。
8. 桌面 dev 形态自测未记录系统与安装形态，不能作为 Windows 打包权限、CORS、CSP 和 bracketed paste 全部闭合的证据。

## 六、发布状态

- 代码已在 `origin/main`，提交链为 `e7d8024..10f9e68`，共 **15 个提交**。
- 本轮**未打 tag、未部署**；不能以线上部署或安装包发布证明桌面形态可用。
- 网页侧自动化与用户桌面 dev 形态自测已留档；06 的 Windows 打包验证保持 `todo`，不阻塞本轮网页侧文档核销，但会阻止把桌面自定义协议形态写成完全闭合。

## 七、发布后缺陷与修复（2026-12-08）

### 7.1 现象与根因

> 本节 7.1～7.3 保留的是 `v0.4.1` 发布前的缺陷修复与待验证记录；当前发布状态与用户实测订正见 7.4，后者不改写前述历史证据。

`v0.4.0` 已发布（tag 指向 `b3fa42e`，Actions run `48029544318` 成功）。发布后用户用 Windows 打包版在设置页执行「测试密钥」失败，界面文案为“语音转写网络请求失败，请检查网络连接后重试”；同一组 Account ID + API Token 在网页端完全正常。

根因有两个相互叠加的层面：

1. `apps/web/frontend/src/lib/voice-endpoint.ts` 的语音端点默认值实际是相对路径 `/edge/stt`，再用 `window.location.origin` 解析。网页 origin 恰好是 Worker 域名 `https://dev.sankabox.com`，所以网页端碰巧访问正确；桌面打包 origin 是 `http://tauri.localhost`，请求打到 Tauri 本地资源服务，拿不到 JSON，被归类为网络失败。桌面 dev origin 是 `http://localhost:5173`，经 Vite 代理到 `127.0.0.1:8787`，属于预期的开发路径，不能代表打包产物。
2. 前端读取 `VITE_VOICE_ENDPOINT`，Rust CSP 读取 `VOICE_ENDPOINT`，两套配置从未对齐。Rust 默认值一直是 `https://dev.sankabox.com`，因此 CSP 一直放行 Worker；但前端没有向该地址发请求，形成“CSP 已放行、请求却未到 Worker”的脱节。

同时，错误分类把 CSP 拦截、请求未发出、本地 404、非 JSON 响应与真实网络故障压成同一句文案，因此现象无法提示“请求没有到达 Worker”。

网页验收无法暴露此缺陷，是因为网页 origin 与 Worker 域名恰好相同；而此前桌面 dev 自测走的是 Vite 代理 + `127.0.0.1:8787` 测试服务，不是打包产物访问生产 Worker 的路径。

### 7.2 修复与门禁

提交 `946a09f` 新增 `apps/web/frontend/.env.production`，固定 `VITE_VOICE_ENDPOINT=https://dev.sankabox.com/edge/stt`。网页构建和 Tauri `beforeBuildCommand` 都执行 `vite build`，会自动继承该单点定义；显式配置时不再参与 origin 解析。该提交还新增 `scripts/verify-voice-endpoint.mjs` 三项断言：环境变量必须是绝对 HTTPS、Rust 默认来源与前端同源、构建产物 JS 必须真实包含该绝对地址；并把门禁接入 `.github/workflows/release.yml`，位置在 Tauri 构建之后、上传 artifact 之前。补回归单测；反向验证注释掉 `.env.production` 后构建，门禁按预期失败。

该修复尚未发布；待发版本为纯修复版本 `v0.4.1`，不能写成已发布或已部署。

### 7.3 待闭合开口

待 `v0.4.1` 发布后进行 Windows 打包版实机复验：测试密钥、麦克风首次授权 / 重复授权 / 拒绝 / 无设备四态、CORS / host 级 CSP 证据，以及 bracketed paste 写入按下时捕获的原终端且不自动回车。语音错误分类仍需后续补可诊断错误码，以区分“请求未到达 Worker / CSP 拦截 / 本地 404 / 非 JSON”与真实网络故障。

### 7.4 `v0.4.1` 发布后用户实测订正（2026-12-08）

`v0.4.1` 已发布（Actions run `48053067975`）。用户在 Windows 打包版实测设置页「测试密钥」通过，语音请求与转写链路正常，证明 `946a09f` 修复后的正式构建语音端点可用。

本次实测没有逐条留证麦克风首次授权、重复授权、拒绝授权、无麦克风设备四态，也没有逐条留证 `tauri://localhost` 安全上下文、CORS / host 级 CSP 放行与来源拒绝对照，或 bracketed paste 写入按下时捕获的原终端且不自动回车。因此当时 06 继续保持 `todo`，不能把桌面自定义协议形态写成全部闭合。

## 八、追加订正：原 06 验证任务撤销（2026-12-10）

- 用户已在 Windows 打包版实测 `v0.4.1`：设置页「测试密钥」通过，语音请求与转写链路正常；`v0.4.2` 已修复打包版终端样式问题并发布。
- 据此，用户决定撤销原桌面自定义协议形态实机验证任务，语音输入任务集按 01~05 全部 done 收口，桌面自定义协议形态按用户真机实测通过处理。
- 本节只覆盖上文 3.2、第五节第 3 / 8 条、第六节与 7.4 中把 06 记为待办的表述；历史事实陈述（`v0.4.0` 打包版失败实测、`946a09f` 修复与门禁、2026-12-08 用户实测记录）不改写。
- 该撤销是用户拍板的取舍，不是「麦克风四态与 bracketed paste 均已逐条留证」的门禁结论；这两类逐条留证不再要求，也不得被引用为已完成的证据。
- 2026-12-10 用户在 Windows 打包版真机确认运行时样式能力可用，包括 toast 圆环、拖拽宽度、进度条、Shiki 代码高亮，以及语音浮层与 `visualViewport` 定位；该结论作为现行验证订正追加，不改写前述历史记录。
