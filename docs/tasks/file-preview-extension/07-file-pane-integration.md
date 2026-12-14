---
prd: prds/file-preview-extension.md
status: done
---
# 任务：文件窗格状态机接入与共用下载

> **`v0.6.0` 已发布，Windows 桌面壳与 Android 手机打开图片和 PDF 预览通过**（2026-12-14）。`fa53b9b` 已交付双端六项工具栏与图片 / PDF 旋转，前端门禁通过，未跑 Playwright。

## 目标

由 07 统一接入 `FileBrowserPanel.tsx`，手机和桌面共用同一份预览状态机与下载执行器。两种预览共用缩放工具栏，文档会话和页错误分开处理。对应 [[prds/file-preview-extension.md|PRD]] 验收 01～18、25～26、29 及内嵌图片下载回退。

## 完成标准

- [x] 统一文件行入口，先分流类型，再判定限额。**图片 ≤ 20 MiB、PDF ≤ 100 MiB 直接预览，不弹确认，读取时只显示进度并可取消。** 两档上限前后各 1 字节及等值均有集成测试。
- [x] 已知超限不发 `/files/read`，进入 `too-large` 并显示类型、上限和「下载文件」。响应阶段发现超限或截断也回退，不展示残缺内容。`unsupported` 表示不支持预览，读取失败保留独立 `error` 语义。
- [x] 列表、预览工具栏、空态和 06 的下载回调共用下载执行器，传入正确的沙箱与目标路径。保留网页和桌面壳各自的落盘、取消与进度行为，下载不触发预览。
- [x] 手机和桌面点行均走同一分流与返回栈。手机列表行无下载按钮，桌面保留 hover 下载。预览工具栏、读取失败错误态和回退空态均可下载。
- [x] **仅文本 > 2 MiB 二次确认**，恰好 2 MiB 直接读。取消不读取，确认后保留全文、进度、行号、高亮、复制及二进制早退。
- [x] 返回、换文件、换沙箱、卸载时取消旧请求并触发查看器清理，旧响应不能覆盖新目标。Vitest 覆盖请求次数、状态切换、两端入口、下载目标和竞态。
- [x] 图片与 PDF 各保留六项缩放与旋转控件，窄窗格切换紧凑布局，离开预览清除用户旋转。页加载失败重建会话，渲染失败仅重绘本页。
- [x] 用户在 Windows 桌面壳和 Android 手机上均能打开图片与 PDF 预览。

**真机验收范围**见 [[tasks/file-preview-extension/RESULTS.md#真机验收（2026-12-14）|用户反馈]]。iOS Safari 未验证。六项控件、222px 窗格紧凑布局、图片与 PDF 旋转退出复位、手机图片双指缩放均未单独确认。

## 进展 / 结果

- `FileBrowserPanel.test.tsx` 与 `file-preview.test.ts` 验证媒体超过 2 MiB 且在各自上限内仍免确认，已知超限零读取，退出取消。`FileBrowserPanel.test.tsx` 还覆盖错误态下载、重试与迟到响应。`file-download.test.ts`、`ObsidianWorkspace.test.tsx` 核验共享下载目标、原生保存和取消。
- 初轮 C1 修复后前端全量 **107 文件 / 1,699 用例全绿**，`typecheck`、`typecheck:tests` 退出码均为 0，构建通过（2,971 模块）。见 [[tasks/file-preview-extension/RESULTS.md#门禁数字]]。

### 后续改造（2026-12-13）

**初轮 W6「统一 PDF 状态来源」已解决并验证。** `FileBrowserPanel.tsx` 管理文档会话与销毁时序，`PdfPreview.tsx` 在页内处理加载和渲染错误。单页失败不再把父会话置为 `error`，相邻页可继续阅读，失败时仍可下载。

- `FileBrowserPanel.test.tsx` 验证第 2 页 `getPage` 失败后点击「重新加载文档」，由父层 `onRetry` 重取字节并创建新会话。绘制失败时在原页重试，不重读文档。调度与取消见 [[tasks/file-preview-extension/05-pdf-viewer.md#本轮审查修复|05 审查修复]]。
- 新增 `src/components/workbench/PreviewZoomToolbar.tsx`，`PdfPreview.tsx` 与 `ImagePreview.tsx` 共用缩小、当前比例、放大、适应宽度（图片为适应窗口）、100%、顺时针旋转 90°。旋转按钮图标使用 lucide 的 `RotateCwSquare`（`rotate-cw-square`）。双端按钮高 32px，正文 12.5px，比例文字 12px。按容器宽度切换标准 280px / 紧凑 220px，`PreviewZoomToolbar.test.tsx` 覆盖 222px 窗格和变宽恢复。
- 图片以中心为原点组合 CSS `translate`、`scale`、`rotate`。`image-preview.ts` 按旋转后的宽高计算适应比例与平移边界，修复双指锚点及捏合下限。`ImagePreview.test.tsx` 覆盖旋转后双指缩放、手势中旋转释放触点与换图复位。两种预览离开即复位，不持久化角度。

本轮前端 **110 文件 / 1,857 用例全绿**，两套类型检查退出码均为 0，构建通过（2,974 模块）。`FileBrowserPanel-*.js` 61,657 → 72,101 B（+10,444 B），主入口原始 +9 B、gzip −13 B，零新增依赖。未跑 Playwright。见 [[tasks/file-preview-extension/README.md#后续改造门禁与产物]]。

## 依赖

- [[tasks/file-preview-extension/04-image-viewer.md|04 图片查看器]]。
- [[tasks/file-preview-extension/05-pdf-viewer.md|05 PDF 查看器]]。
- [[tasks/file-preview-extension/06-obsidian-embedded-image.md|06 Obsidian 内嵌图片]]。
