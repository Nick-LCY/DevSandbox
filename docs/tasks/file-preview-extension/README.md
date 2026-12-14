# 文件预览扩展：图片 + PDF 任务集

**`v0.6.0` 已发布，01～08 全部 `done`**（2026-12-14）。Windows 桌面壳和 Android 手机均通过打开图片与 PDF 预览的真机验收，iOS 未验证。`8dbfbf5` 新增图片与 PDF 预览并修复 Obsidian 内嵌图片鉴权，`fa53b9b` 交付 PDF 连续滚动、双端工具栏与旋转。视频另轮立项。

[[prds/file-preview-extension.md|PRD 与逐条核销]] · [[tasks/file-preview-extension/RESULTS.md|01～08 留档]] · [[architecture/decisions/0028-图片与PDF预览复用鉴权读取与按需渲染.md|ADR 0028]] · [[tasks/file-preview-extension/RESULTS.md#真机验收（2026-12-14）|真机验收范围]] · [[current-state.md#待办|后续工作]]

## 任务与文件所有权

| 任务 | 状态 | 直接依赖 | 文件所有权 |
|---|---|---|---|
| [[tasks/file-preview-extension/01-baseline-and-dependency.md\|01 前置调研、基线与依赖]] | done | 无 | 前端 `package.json`、`pnpm-lock.yaml`、基线记录 |
| [[tasks/file-preview-extension/02-media-contract.md\|02 媒体契约]] | done | 01 | 预览分流、媒体 API、签名校验、Blob URL 工具及单测 |
| [[tasks/file-preview-extension/03-pdf-runtime.md\|03 pdf.js 运行时]] | done | 01 | PDF 运行时、Worker、辅助资产、Vite 构建配置及单测 |
| [[tasks/file-preview-extension/04-image-viewer.md\|04 图片查看器]] | done | 02 | 图片组件、手势逻辑及专属样式、测试 |
| [[tasks/file-preview-extension/05-pdf-viewer.md\|05 PDF 查看器]] | done | 03 | PDF 组件、Canvas 渲染控制及专属样式、测试 |
| [[tasks/file-preview-extension/06-obsidian-embedded-image.md\|06 Obsidian 内嵌图片]] | done | 02 | `ObsidianPreview.tsx`、内嵌图片组件、vault 路径校验、加载队列及测试 |
| [[tasks/file-preview-extension/07-file-pane-integration.md\|07 文件窗格接入]] | done | 04、05、06 | `FileBrowserPanel.tsx` 及其测试、共用下载执行器、手机与桌面接线 |
| [[tasks/file-preview-extension/08-regression-and-delivery.md\|08 回归与交付]] | done | 07 | 门禁、体积对比、变更复核、验收留档与看板 |

## 依赖顺序与并行约束

01 先记录基线并精确锁定 `pdfjs-dist@5.4.624`。02 与 03 可并行，02 供 04、06 复用，03 供 05 复用。04 / 05 / 06 各自维护组件、样式和测试。07 串行统一接入窗格与下载执行器，08 复核并归档。

## 最终门禁

下表保留 01～08 初轮结果。后续改造单独以上一轮提交为基线，见文末。

| 项目 | 改动前基线 | 修复后独立复跑 | 增量 / 预算 |
|---|---|---|---|
| 前端 Vitest | 95 文件 / 1,392 用例全绿 | 107 文件 / 1,699 用例全绿 | — |
| `typecheck` | 通过 | 通过（退出码 0） | — |
| `typecheck:tests` | 通过 | 通过（退出码 0） | — |
| `build` | 通过 | 通过（2,971 模块） | — |
| 主入口原始体积 | 557,106 B | 561,588 B | +4,482 B / +10,240 B，通过 |
| 主入口 gzip（`gzip -6 -n`） | 172,211 B | 174,216 B | +2,005 B / +3,072 B，通过 |

图片 ≤ 20 MiB、PDF ≤ 100 MiB 直接预览，显示读取进度并可取消。仅文本 > 2 MiB 二次确认。初轮审查修复、独立产物和未执行项见 [[tasks/file-preview-extension/RESULTS.md|01～08 留档]]。

## 后续改造（2026-12-13）

**PDF 连续滚动、双端工具栏与 PDF / 图片旋转已通过前端门禁，随 `v0.6.0` 发布。** 选型见 [[architecture/decisions/0028-图片与PDF预览复用鉴权读取与按需渲染.md#修订（2026-12-13）|ADR 0028 修订]]，资源与重试边界见 [[architecture/decisions/0029-PDF连续滚动的有界渲染与内存预算.md|ADR 0029]]。

- [[tasks/file-preview-extension/05-pdf-viewer.md|05 PDF 查看器]] 重写为连续滚动，移除翻页和可见页码。自建布局与调度，修复可见页留白、页加载重试无效、窗口尺寸变化时锚点漂移及意外取消后卡在加载态。
- [[tasks/file-preview-extension/07-file-pane-integration.md|07 文件窗格接入]] 统一双端六项工具栏和旋转复位，区分页内重绘与重建文档会话。初轮 W6 已解决，页级错误不再污染父层状态。

### 后续改造门禁与产物

| 项目 | 上一轮提交 | 本轮实测 | 增量 |
|---|---:|---:|---:|
| 前端 Vitest | 110 文件 / 1,860 用例 | **110 文件 / 1,857 用例全绿** | −3 条 |
| `typecheck` / `typecheck:tests` | 通过 | 均通过（退出码 0） | — |
| `build` | 通过 | 通过（2,974 模块） | — |
| 主入口原始体积 | 561,588 B | **561,597 B** | +9 B |
| 主入口 gzip | 174,216 B | **174,203 B** | −13 B |
| `FileBrowserPanel-*.js` | 61,657 B | **72,101 B** | +10,444 B |
| `pdf-*.js` | 404,332 B | 404,332 B | 0 B |
| PDF Worker | 1,978,100 B | 1,978,100 B | 0 B |
| `dist/assets/pdfjs/` | 195 文件 | 195 文件 | 0 |

- 单测净减 3 条，随 `normalizePdfPageNumber` 移除其专属测试。两次构建的 372 个产物文件名、字节、SHA-256 全部一致。`dist/index.html` 中 PDF 引用 0 处，`modulepreload` 仅 xterm。
- 零新增依赖，`package.json` 与 `pnpm-lock.yaml` 均与上一轮提交一致。代码改动共 18 个文件（12 改 + 6 新增），+2,978 / −605 行，全部位于 `apps/web/frontend/src/`。后端、core、桌面壳、CLI、`infra/`、`.github/` 零改动。
- 沙箱无法启动真实后端，**未跑 Playwright**。用户未单独确认 PDF 连续滚动、缩放或旋转后的阅读位置、六项工具栏控件、222px 窗格紧凑布局、旋转退出复位及手机图片双指缩放。
