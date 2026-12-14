---
prd: prds/file-preview-extension.md
status: done
---
# 任务：Obsidian Markdown 内嵌图片鉴权与回收

## 目标

修复 `ObsidianPreview.tsx` 渲染态本地图片缺少 Bearer 的问题。对应 [[prds/file-preview-extension.md|PRD]] 验收 19～22。

## 完成标准

- [x] 标准 Markdown 图片在渲染态区分外部 URL 和本地路径，保留替代文字。源码态不加载图片，不扩展附件嵌入语法，不影响 wikilink 和代码块。
- [x] 本地相对路径以当前笔记所在目录为基准，解码、规范化后按完整路径段校验 vault 根。覆盖合法的上级相对路径、越界 `..`、编码穿越和同前缀兄弟目录，拒绝项不发请求。
- [x] 本地图片复用 02 的限额、签名校验与鉴权读取。已知超过 20 MiB 时不发预览请求，明确提示并提供下载。`img` 仅接收 Blob URL，DOM、URL 和错误信息中无令牌。
- [x] 外部 HTTP(S) 图片不走沙箱鉴权客户端，协议相对地址拒绝加载，不放宽 CSP。无效来源或读取失败保留占位。
- [x] 可见时按需加载，本地读取并发上限为 3。同一文档按沙箱、vault 和规范路径隔离共享项，重复引用共用请求和 URL，部分引用移除后其余引用仍可用。
- [x] 换笔记、切源码、卸载分别取消订阅。最后一个引用离开后移出等待队列、取消在途请求、撤销 Blob URL、清理观察器，迟到响应不得污染下篇笔记。
- [x] 用虚构令牌和可控请求做 Vitest 回归，覆盖鉴权隔离、路径边界、并发峰值、去重、释放与竞态，下载由 07 的共用执行器处理。

## 进展 / 结果

- **Obsidian 内嵌图片鉴权缺陷已修**。`ObsidianEmbeddedImage.test.tsx` 验证鉴权、外链隔离与解码失败立即退订。`ObsidianWorkspace.test.tsx` 验证目录缓存已知超限时零读取且可下载。`obsidian-image-loader.test.ts` 覆盖出队复核、并发、去重和最后引用回收。
- `obsidian-image.test.ts` 仅证明路径词法边界，宿主读取仍跟随符号链接。修复后前端全量 **107 文件 / 1,699 用例全绿**，两套类型检查退出码均为 0。见 [[tasks/file-preview-extension/RESULTS.md#审查与修复记录]]。

## 依赖

- [[tasks/file-preview-extension/02-media-contract.md|02 媒体契约]]。
