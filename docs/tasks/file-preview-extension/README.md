# 文件预览扩展：图片 + PDF 任务集

**01～08 全部 `done`，代码与前端门禁完成，待用户真机验收。未提交、未发布，未跑 Playwright。** Obsidian 内嵌图片鉴权缺陷已修，视频另轮立项。

[[prds/file-preview-extension.md|PRD 与逐条核销]] · [[tasks/file-preview-extension/RESULTS.md|全轮留档]] · [[architecture/decisions/0028-图片与PDF预览复用鉴权读取与按需渲染.md|ADR 0028]] · [[current-state.md#待办|已知边界与后续验收]]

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

| 项目 | 改动前基线 | 修复后独立复跑 | 增量 / 预算 |
|---|---|---|---|
| 前端 Vitest | 95 文件 / 1,392 用例全绿 | 107 文件 / 1,699 用例全绿 | — |
| `typecheck` | 通过 | 通过（退出码 0） | — |
| `typecheck:tests` | 通过 | 通过（退出码 0） | — |
| `build` | 通过 | 通过（2,971 模块） | — |
| 主入口原始体积 | 557,106 B | 561,588 B | +4,482 B / +10,240 B，通过 |
| 主入口 gzip（`gzip -6 -n`） | 172,211 B | 174,216 B | +2,005 B / +3,072 B，通过 |

图片 ≤ 20 MiB、PDF ≤ 100 MiB 直接预览，显示读取进度并可取消。仅文本 > 2 MiB 二次确认。审查修复、独立产物和未执行项见 [[tasks/file-preview-extension/RESULTS.md|全轮留档]]。
