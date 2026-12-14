---
prd: prds/file-preview-extension.md
status: done
---
# 任务：全量回归、体积预算与交付留档

## 目标

核对本轮前端门禁和改动范围，为 [[prds/file-preview-extension.md|PRD]] 的每条验收标准挂证据，明确自动化覆盖与手工验证边界。

## 完成标准

- [x] 在 `apps/web/frontend/` 核对 `pnpm run test`（Vitest 全量）、`pnpm run typecheck`、`pnpm run typecheck:tests`、`pnpm run build` 的独立复跑结果。
- [x] 对照 [[tasks/file-preview-extension/01-baseline-and-dependency.md|01 基线]]，按相同入口识别方式和 gzip 参数列出原始 / gzip 基线字节、交付字节、增量、适用上限及判定。
- [x] 复核生产产物中 pdf.js、同版本 Worker 与 `cmaps` / `standard_fonts` / `wasm` 独立交付，核对动态导入及首页预加载清单。
- [x] 复核变更范围，确认后端、鉴权中间件、宿主 core 字节泵、Tauri CSP、视频均无改动，无 Range、签名 URL 或原生 PDF 嵌入路径。
- [x] 逐项核对七类图片与 PDF 展示、阈值、零请求回退、文本回归、两端入口及 Obsidian 鉴权隔离与回收。区分模拟测试和实际显示证据。
- [x] 自动化门禁仅限上述前端测试、两套类型检查、构建和体积预算。Playwright 与可选线上 API 手工冒烟不计入门禁。
- [x] 在任务集内留档命令、实测结果、验收证据、变更复核和遗留项，同步任务状态与 [[current-state.md|看板]]。

## 进展 / 结果

- 审查提出 2 Critical + 6 Warning，已修 C1、C2、W1、W3、W4、W5。修复后独立复跑 **107 文件 / 1,699 用例全绿**，两套类型检查退出码均为 0，构建通过（2,971 模块）。
- 主入口原始 557,106 → 561,588 B（+4,482 B，预算 +10,240 B），`gzip -6 -n` 172,211 → 174,216 B（+2,005 B，预算 +3,072 B）。连续两次构建全部 372 个产物逐字节一致。
- [[prds/file-preview-extension.md#验收标准|验收 01～24]] 已按自动化和静态证据核销。已随 `v0.6.0` 发布，未跑 Playwright。详见 [[tasks/file-preview-extension/RESULTS.md|全轮留档]]。
- 2026-12-14 用户确认 Windows 桌面壳与 Android 手机打开图片、PDF 预览均通过。iOS 未验证。连续滚动、工具栏、旋转退出复位与手机双指缩放等未单独确认，见 [[tasks/file-preview-extension/RESULTS.md#真机验收（2026-12-14）|真机验收记录]]。

## 依赖

- [[tasks/file-preview-extension/07-file-pane-integration.md|07 文件窗格接入]]。
