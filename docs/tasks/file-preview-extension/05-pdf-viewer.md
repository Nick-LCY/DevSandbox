---
prd: prds/file-preview-extension.md
status: done
---
# 任务：连续滚动 PDF 查看器

> **`v0.6.0` 已发布，Windows 桌面壳与 Android 手机打开 PDF 预览通过**（2026-12-14）。`fa53b9b` 已交付连续滚动与旋转，前端门禁通过，未跑 Playwright。

## 目标

沿用 03 的 pdf.js 运行时，桌面与手机统一跨页连续滚动。以文档画布总像素约束渲染内存，缩放、旋转与尺寸变化时保持阅读位置。对应 [[prds/file-preview-extension.md|PRD]] 验收 08、10、18、25～30。

## 完成标准

- [x] 输入 `ArrayBuffer`，用 pdf.js 按需绘制可见页。无上一页、下一页、页码输入框、确认跳转或可见页码指示。Canvas 仅以 `aria-description="第 N 页"` 提供页码。
- [x] 接入共用六项工具栏。支持适应宽度、100%、缩放与顺时针旋转 90°。PDF 在渲染期通过 `getViewport({rotation})` 旋转，原生角度只计一次，离开预览即清除用户旋转。
- [x] 单画布遵守 `PDF_MAX_CANVAS_PIXELS`。单文档画布总像素手机 ≤ 8,388,608（约 32 MiB）、桌面 ≤ 16,777,216（约 64 MiB）。默认驻留分别为 4 / 6 页，页任务并发上限为 2。
- [x] 滚动、缩放、旋转、换文档时取消过期任务，旧画布等绘制退出后释放。页内错误不改变父层文档状态，退出时清理页面、画布与会话。
- [x] 用户在 Windows 桌面壳和 Android 手机上均能打开 PDF 预览。

**真机验收范围**见 [[tasks/file-preview-extension/RESULTS.md#真机验收（2026-12-14）|用户反馈]]。iOS Safari 未验证。PDF 跨页连续滚动、缩放与旋转后的阅读位置没有单独的真机确认记录。

## 进展 / 结果

初轮单页实现与门禁保留在 [[tasks/file-preview-extension/RESULTS.md|01～08 留档]]。**2026-12-13 已将 `PdfPreview.tsx` 重写为连续滚动查看器**，选型及预算见 [[architecture/decisions/0028-图片与PDF预览复用鉴权读取与按需渲染.md#修订（2026-12-13）|ADR 0028 修订]]、[[architecture/decisions/0029-PDF连续滚动的有界渲染与内存预算.md|ADR 0029]]。

- 新增 `src/lib/pdf-layout.ts`，用纯函数生成布局表、二分查找可见范围、捕获和恢复阅读锚点、变换旋转锚点并补偿前序页高度变化。
- 新增 `src/lib/pdf-render-scheduler.ts`，统一排队、并发、驻留、预算、取消和释放。`pdf-viewport.ts` 增加角度与尺寸纯函数、`PDF_DOCUMENT_CANVAS_PIXELS_MOBILE` / `PDF_DOCUMENT_CANVAS_PIXELS_DESKTOP` 及 `allocateCanvasBudget`，删除 `normalizePdfPageNumber`。`pdf-preview.ts` 的 `renderPdfPage` 增加 `rotation`。

### 本轮审查修复

| 编号 | 修复与回归 |
|---|---|
| C1 | 有效驻留上限取 `max(驻留, 可见页数)`，可见页全部进入候选，预取只用默认剩余名额。`PdfPreview.test.tsx` 覆盖手机 5 页同时可见无留白、双端 8 页同时可见不超预算 |
| C2 | pdf.js 缓存 `getPage` 的拒绝 Promise。`stage: 'load'` 只提供「重新加载文档」，由父层 `onRetry` 重取字节并重建会话。`stage: 'render'` 可原地重绘。`pdf-render-scheduler.test.ts` 与窗格集成测试覆盖两条路径 |
| W1 | 浏览器在 `resize` 前可能先钳制滚动位置。优先复用稳定阅读锚点，`PdfPreview.test.tsx` 覆盖提前触发滚动事件及宽高同时变化 |
| W2 | 有效任务意外取消时自动重新入队一次，连续两次后进入可手动重试的渲染错误态。`pdf-render-scheduler.test.ts` 覆盖成功恢复、停止自动重试及过期任务静默退出 |

本轮前端 **110 文件 / 1,857 用例全绿**，两套类型检查退出码均为 0，构建通过（2,974 模块）。PDF 主库 404,332 B、Worker 1,978,100 B、辅助资产 195 文件，均无变化。单测模拟 Canvas 绘制，未跑 Playwright。见 [[tasks/file-preview-extension/README.md#后续改造门禁与产物]]。

## 依赖

- [[tasks/file-preview-extension/03-pdf-runtime.md|03 pdf.js 运行时]]。
