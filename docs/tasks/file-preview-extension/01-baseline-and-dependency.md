---
prd: prds/file-preview-extension.md
status: done
---
# 任务：前置调研、构建基线与 pdfjs-dist 依赖

## 目标

先记录改动前的主入口体积，再为 [[prds/file-preview-extension.md|文件预览扩展]] 锁定可用的 pdf.js 版本和构建接入方式，供 02 / 03 并行施工。

## 完成标准

- [x] 核对文件窗格预览与下载入口、Obsidian 图片渲染、`/files/read` 响应头及 Tauri CSP，确认前端复用点与限制。
- [x] 在依赖与代码改动前建立 `pnpm run build` 基线，按入口引用识别主 JS，记录原始体积、gzip 体积及压缩参数。
- [x] 确定七类图片与主入口增量预算，分开计量原始体积和 gzip。
- [x] 核实 pdf.js 在当前构建与类型检查环境中的可用性，定位同版本 Worker、`cmaps`、`standard_fonts`、`wasm` 与按需加载路径。
- [x] 核对 `package.json` 精确版本与 `pnpm-lock.yaml` 一致，复核依赖差异。

## 进展 / 结果

- 基线为前端 **95 文件 / 1,392 用例全绿**，两套类型检查与构建通过。主入口原始 **557,106 B**、`gzip -6 -n` **172,211 B**，增量预算分别为 **+10,240 B / +3,072 B**。交付材料未列基线提交、Node / pnpm 版本和基线入口文件名，未据最终产物反推。
- 唯一新增生产依赖为 `pdfjs-dist@5.4.624`。图片确定为 PNG、JPEG、GIF、WebP、BMP、ICO、AVIF。窗格与 Obsidian 复用 Bearer 读取，桌面 CSP 保持不变。[[tasks/file-preview-extension/RESULTS.md#真机验收（2026-12-14）|真机验收]]确认 Windows 桌面壳与 Android 手机能打开图片和 PDF 预览，未逐格式留证，iOS 未验证。
- 最终构建通过（2,971 模块），主入口原始 / gzip 实增 +4,482 B / +2,005 B，均在预算内。见 [[tasks/file-preview-extension/RESULTS.md#门禁数字]]。

## 依赖

- 无。
