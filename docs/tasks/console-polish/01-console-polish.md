---
prd: null
status: done
---
# 任务：控制台首屏加载与连接页打磨

> 本轮为纯前端改动：零新增依赖、零新增中文文案（未跑字体脚本），后端与核心包零改动。代码与自动化验收已完成，最终审查结论为可合入；提交已推送至 `origin/main`，用户手工验收已于 2026-12-06 通过，尚未打 tag / 发布。

## 目标

收口 `current-state` TODO 板中的三项控制台体验改进：

- 首屏加载优化与主包代码分割，保持终端常驻行为不变。
- 连接页支持按 Enter 保存连接，保持既有校验、桌面 pending / CSP / 监听重启顺序。
- 连接页、设置页连接区和端口转发面板共享桌面端下载 URL。

## 交付内容

### 首屏加载与代码分割

- `index.html` 静态外壳内联纯 CSS SVG 环形动画，JavaScript 执行前即可显示；React `AppLoadingScreen` 使用同一视觉，覆盖桌面 `bootReady` 门禁并渐入渐出。
- 明暗主题关键颜色对齐；`prefers-reduced-motion` 直接退出；加载态提供 `role=status`、`aria-live`、`aria-busy`，加载期间底层内容置为 `inert`。
- 旧 `testid` `page-layout-title` / `page-layout-loading` 保持兼容，兼容范围限定为静态源 HTML，已在 README 文档化。
- 主 chunk 从 **902,066** 降至 **440,739** 字节，低于 **512000** 门禁并消除大于 500KB 的构建告警。
- Obsidian、文件窗格、设置、新建、详情抽屉改用 `React.lazy`；`LazyLoadBoundary` 提供错误边界，失败恢复动作是刷新页面；fallback 使用独立的 `*-loading` testid。
- `TerminalStack` / `terminal-residency.ts` 与快照接入零改动。

### 连接页 Enter 保存与下载入口

- `ConnectionSetup` 与 `SettingsDialog` 连接区改为原生 `form onSubmit`；保存按钮为 `type=submit`，测试连接为 `type=button`。
- 使用 `useRef` 防重入并以 `saving` 表示提交中；校验和桌面 pending / CSP / 监听重启顺序保持不变。
- 新增 `src/lib/desktop-releases.ts` 共享 `DESKTOP_RELEASES_URL`，连接页、设置抽屉连接区、端口转发面板三处复用。
- 下载入口 testid 为 `page-connection-download-link` 与 `page-settings-connection-download-link`。

### 桌面同步竞态收口

- `syncDesktopBackend` 只返回结果，reload 由 effect 在取消 / 超时守卫后执行。
- 增加 in-flight 去重、代次守卫、请求身份守卫；`resetDesktopSyncState` 递增失效代次，避免重置污染缓存。

## 改动范围

- 前端首屏加载、动态导入边界、连接表单提交、桌面端下载 URL 与桌面同步竞态相关实现。
- 新增 e2e spec `20-console-polish`，覆盖设置 Enter 保存与下载入口。
- `10-auth-connection` 与 `13-static-frontend` 的断言迁移后强度不降。
- 后端、核心包、终端常驻与快照接入未改动。

## 完成标准

- [x] 首屏静态壳、React 加载态、主题、无障碍、`inert` 与 reduced-motion 口径完成。
- [x] 主 chunk 为 **440,739** 字节，低于 **512000**。
- [x] React.lazy、懒加载 fallback 与错误边界完成，失败恢复动作固定为刷新页面。
- [x] 连接页与设置连接区支持 Enter 提交，测试连接与保存按钮类型正确，防重入和既有桌面连接顺序保持。
- [x] 三处桌面下载入口共享 `DESKTOP_RELEASES_URL`，对应下载链接 testid 完成。
- [x] 桌面同步竞态修复完成：取消 / 超时、in-flight、代次和请求身份守卫齐备。
- [x] vitest 全量 **67 个文件 / 1164 passed / 0 failed**。
- [x] `typecheck` 与 `typecheck:tests` 双零错。
- [x] build 成功，主 chunk 为 **440,739** 字节。
- [x] 全量真沙箱 e2e **92 = 91 passed / 1 failed / 0 flaky / 0 skipped**，耗时约 **14.5 分钟**；唯一失败为已登记的 `12-file-transfer` 面包屑根 crumb 脆化断言（期望列表响应 3 次、实际 4 次），独立重跑 **1 passed**；报告保留于 `apps/web/frontend/tests/artifacts/preserved-full-20261130-120746/`（gitignored）。
- [x] 审查最终结论可合入，零 Critical、零 Warning。
- [x] 交付提交链已形成：`cba1c50`、`02783f1`、`69bafbe`、`04e3d23`、`8bc2018`、`7de3893`、`f74130f`；`main` 相对 `origin/main` ahead **7**。
- [x] 代码与自动化验收完成。
- [x] 提交推送至 `origin/main`（7 个代码提交 + 归档提交）。
- [x] 用户手工验收（2026-12-06 通过）。
- [ ] tag 与发布。

## 审查收口

初审发现 **3 Critical + 3 Warning**，修复后复核剩 **1 Critical + 2 Warning**；懒加载恢复改为刷新页面以绕过浏览器失败模块记录，随后按逐字处方修复桌面同步代次边界两连。最终审查为 **零 Critical、零 Warning，可合入**。

## 已知边界与留白

- 静态壳使用系统字体，与自托管 Noto 字体存在差异；已在 README 登记。
- 抽屉首次打开需要等待一次动态 import。
- `12-file-transfer` 面包屑根 crumb 脆化断言本轮全量再现一次，独立重跑通过，继续登记待后续加固。
- 用户手工验收已于 2026-12-06 通过；仅 tag 与发布未执行，提交已推送至 `origin/main`。

## 依赖

- 无新增 PRD；本轮依据 [[current-state.md|当前状态]] TODO 直接实施。
- 终端常驻与快照基线见 [[tasks/console-terminal-emulator/RESULTS.md|控制台终端轮留档]]。
