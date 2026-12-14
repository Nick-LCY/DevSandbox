---
prd: prds/file-preview-extension.md
status: done
---
# 任务：文件窗格状态机接入与共用下载

## 目标

由 07 统一接入 `FileBrowserPanel.tsx`，手机和桌面共用同一份预览状态机与下载执行器。对应 [[prds/file-preview-extension.md|PRD]] 验收 01～18 及内嵌图片下载回退。

## 完成标准

- [x] 统一文件行入口，先分流类型，再判定限额。**图片 ≤ 20 MiB、PDF ≤ 100 MiB 直接预览，不弹确认，读取时只显示进度并可取消。** 两档上限前后各 1 字节及等值均有集成测试。
- [x] 已知超限不发 `/files/read`，进入 `too-large` 并显示类型、上限和「下载文件」。响应阶段发现超限或截断也回退，不展示残缺内容。`unsupported` 表示不支持预览，读取失败保留独立 `error` 语义。
- [x] 列表、预览工具栏、空态和 06 的下载回调共用下载执行器，传入正确的沙箱与目标路径。保留网页和桌面壳各自的落盘、取消与进度行为，下载不触发预览。
- [x] 手机和桌面点行均走同一分流与返回栈。手机列表行无下载按钮，桌面保留 hover 下载。预览工具栏、读取失败错误态和回退空态均可下载。
- [x] **仅文本 > 2 MiB 二次确认**，恰好 2 MiB 直接读。取消不读取，确认后保留全文、进度、行号、高亮、复制及二进制早退。
- [x] 返回、换文件、换沙箱、卸载时取消旧请求并触发查看器清理，旧响应不能覆盖新目标。Vitest 覆盖请求次数、状态切换、两端入口、下载目标和竞态。

## 进展 / 结果

- `FileBrowserPanel.test.tsx` 与 `file-preview.test.ts` 验证媒体超过 2 MiB 且在各自上限内仍免确认，已知超限零读取，退出取消。`FileBrowserPanel.test.tsx` 还覆盖错误态下载、重试与迟到响应。`file-download.test.ts`、`ObsidianWorkspace.test.tsx` 核验共享下载目标、原生保存和取消。
- C1 修复后前端全量 **107 文件 / 1,699 用例全绿**，`typecheck`、`typecheck:tests` 退出码均为 0，构建通过（2,971 模块）。两端 UI 待真机验证。见 [[tasks/file-preview-extension/RESULTS.md#门禁数字]]。

## 依赖

- [[tasks/file-preview-extension/04-image-viewer.md|04 图片查看器]]。
- [[tasks/file-preview-extension/05-pdf-viewer.md|05 PDF 查看器]]。
- [[tasks/file-preview-extension/06-obsidian-embedded-image.md|06 Obsidian 内嵌图片]]。
