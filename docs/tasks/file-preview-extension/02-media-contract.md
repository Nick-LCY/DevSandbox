---
prd: prds/file-preview-extension.md
status: done
---
# 任务：媒体分流、鉴权读取与 Blob URL 回收

## 目标

为文件窗格和 Obsidian 提供同一套类型、限额、读取与资源释放契约。对应 [[prds/file-preview-extension.md|PRD]] 验收 11～16、18～19 的底层行为。

## 完成标准

- [x] 按扩展名分流图片、PDF 和既有文本探测路径，覆盖大小写与 JPEG 别名。保留文本严格大于 2 MiB 才确认及二进制早退语义。
- [x] 图片上限 20,971,520 字节，PDF 上限 104,857,600 字节。两档均测试上限减 1、等于上限和上限加 1。已知超限直接返回 `too-large`，不发预览请求。
- [x] 复用 `GET /api/sandboxes/{name}/files/read`，`fetch` 携带 Bearer 请求头并支持取消。`max_bytes` 按图片 / PDF 分别传 20,971,521 / 104,857,601，不因 `X-File-Binary: true` 丢弃媒体正文。
- [x] 检查 `X-File-Size`、`X-File-Truncated` 与实收字节数。列表过期或大小未知时也能拦住超限正文，截断响应不得进入解码器。
- [x] 建立扩展名到 MIME 的映射，按字节签名验证真实类型。兼容 `application/octet-stream`，覆盖伪装扩展名、签名不符、短响应及损坏内容，区分不支持、超限、取消与读取失败。
- [x] 图片返回正确 MIME 的 Blob，PDF 返回 `ArrayBuffer`。提供可幂等释放的 Blob URL 工具，测试只用虚构凭据。

## 进展 / 结果

- `file-preview.test.ts`、`media-preview.test.ts` 覆盖分流、媒体免确认和签名校验。`client.test.ts` 覆盖鉴权、限额、进度、取消及错误脱敏，拒绝 `206` 和带 `Content-Range` 的响应。`blob-url.test.ts` 验证重复释放只撤销一次。
- 修复后前端全量 **107 文件 / 1,699 用例全绿**，`typecheck`、`typecheck:tests` 退出码均为 0。缺少大小头时的分块合并峰值见 [[tasks/file-preview-extension/RESULTS.md#已知边界与留白]]。

## 依赖

- [[tasks/file-preview-extension/01-baseline-and-dependency.md|01 前置调研与依赖]]。
