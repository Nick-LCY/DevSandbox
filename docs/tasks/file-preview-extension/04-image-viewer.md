---
prd: prds/file-preview-extension.md
status: done
---
# 任务：图片查看器与手机手势

## 目标

交付独立图片查看器，由 07 统一接入文件窗格。对应 [[prds/file-preview-extension.md|PRD]] 验收 01～07、09、18。

## 完成标准

- [x] 接收已校验的图片 Blob，通过 02 的工具管理 URL。七类图片各用一个有效样例验证内联加载流程，解码失败可识别并通知外层回退。
- [x] 支持放大、缩小、适应窗口、恢复原始尺寸和平移，保持宽高比。适应模式跟随窗格尺寸变化，换图重置视图。
- [x] 手机支持双指缩放、单指拖动，手势仅作用于查看区域。松手、取消或触点数变化后无残留拖动状态。
- [x] 换图、加载失败或卸载时回收 Blob URL 和事件监听，迟到的图片事件不能覆盖新图。
- [x] Vitest 覆盖尺寸与缩放计算、手势切换、资源释放和解码失败。查看器与专属样式、测试独立交付。

## 进展 / 结果

- `ImagePreview.test.tsx` 对 PNG、JPEG、GIF、WebP、BMP、ICO、AVIF 样例校验签名、Blob URL 和可见状态，覆盖换图、解码失败释放和触点切换。`image-preview.test.ts` 覆盖缩放锚点、居中与平移边界。
- 修复后前端全量 **107 文件 / 1,699 用例全绿**，构建通过（2,971 模块）。jsdom 模拟图片加载和手势，真实解码、显示与手机触控待验。见 [[tasks/file-preview-extension/RESULTS.md#未执行项]]。

## 依赖

- [[tasks/file-preview-extension/02-media-contract.md|02 媒体契约]]。
