---
prd: prds/file-preview-extension.md
status: done
---
# 任务：pdf.js 运行时与构建分包

## 目标

按需加载同版本 pdf.js、Worker 和辅助资产，向单页查看器提供从 `ArrayBuffer` 打开与销毁文档的接口。对应 [[prds/file-preview-extension.md|PRD]] 验收 08、18、23。

## 完成标准

- [x] 首次请求 PDF 时动态导入 `pdfjs-dist`。以本地字节打开文档，不把文件 API 地址或鉴权信息交给 pdf.js，不发 Range 请求。
- [x] 使用锁定版本包内的 Worker，主库与 Worker 版本一致。生产构建按现有 CSP 从前端同源产物加载，不依赖外部 CDN。
- [x] 从同一依赖提供 `cmaps`、`standard_fonts`、`wasm`，核对开发和生产资源路径与按需加载方式。
- [x] 区分密码保护、无效文档、模块 / Worker 加载失败、渲染失败与主动取消。销毁加载任务和文档时清理关联资源。
- [x] Vitest 覆盖初始化、字节传入、错误分类和中途销毁。核对独立分包、动态导入和首页预加载清单。

## 进展 / 结果

- `pdf-preview.test.ts` 覆盖懒加载、失败重试、仅传文档字节和销毁。`pdf-preview.node.test.ts` 补真实 pdf.js legacy 解析，核对单页文档页数、尺寸及 Worker 文件路径。保持 `isEvalSupported: false`、`useWasm: false`，内部吞掉的图像解码错误仍可能缺少提示。
- 构建通过（**2,971 模块**）。主库 **404,332 B**、Worker **1,978,100 B** 独立输出，辅助资产 **195 个文件**。入口 HTML 中 PDF 引用 0 处，仅预加载 xterm。见 [[tasks/file-preview-extension/RESULTS.md#依赖与构建产物实证]]。

## 依赖

- [[tasks/file-preview-extension/01-baseline-and-dependency.md|01 前置调研与依赖]]。
