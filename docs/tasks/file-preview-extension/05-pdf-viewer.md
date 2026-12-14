---
prd: prds/file-preview-extension.md
status: done
---
# 任务：单页 Canvas PDF 查看器

## 目标

通过 03 的运行时展示当前页，控制画布内存和异步渲染生命周期。对应 [[prds/file-preview-extension.md|PRD]] 验收 08、10、18。

## 完成标准

- [x] 输入 `ArrayBuffer`，用 pdf.js 绘出第一页。仅保留当前页 Canvas，显示当前页与总页数，不使用 `<iframe>` / `<embed>` / `<object>`。
- [x] 支持上一页、下一页、页码跳转和缩放。首尾页禁用越界操作，空值、非整数及超范围输入不触发无效渲染。
- [x] 以 `pdf-viewport.ts` 的 `PDF_MAX_CANVAS_PIXELS` 为单画布硬上限。分配前按页面尺寸、缩放和设备像素比计算实际宽高，超预算时等比降低渲染分辨率，覆盖大页面与高像素比场景。
- [x] 翻页、缩放、换文档时取消旧渲染任务，待旧任务退出再复用画布，只有最新结果可见。退出时由查看器与外层会话分别释放页面、画布缓冲区、文档和加载任务。
- [x] Vitest 覆盖快速连续操作、取消、错误分类展示、像素上限和清理。查看器与专属样式、测试独立交付。

## 进展 / 结果

- `PdfPreview.test.tsx` 覆盖首页、翻页、跳页、缩放、连续操作取消和单页重试。`pdf-viewport.test.ts` 验证页码及像素预算，`pdf-preview.test.ts` 验证旧渲染退出后才复用画布。单页重绘成功后父会话仍可能停在 `error`，已列入 [[current-state.md#待办]]。
- 修复后前端全量 **107 文件 / 1,699 用例全绿**，两套类型检查退出码均为 0。Canvas 绘制使用模拟测试，`pdf-preview.node.test.ts` 单独验证真实解析，未验证真机页面显示。

## 依赖

- [[tasks/file-preview-extension/03-pdf-runtime.md|03 pdf.js 运行时]]。
