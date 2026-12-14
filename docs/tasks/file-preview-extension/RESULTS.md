# 文件预览扩展轮交付留档

以下记录保留初轮 01～08 交付时的实现、门禁与审查结论。连续滚动、双端工具栏、旋转及最新门禁见 [[tasks/file-preview-extension/README.md#后续改造（2026-12-13）|后续改造]]。

> **已随 v0.6.0 发布，待真机验收**（2026-12-14）。图片与 PDF 预览、Obsidian 内嵌图片鉴权修复（`8dbfbf5`）及后续改造（`fa53b9b`）均已发布。初轮修复后独立复跑前端门禁全绿，未跑 Playwright。05、07 后续改造当前为 `doing`。
>
> [[tasks/file-preview-extension/README.md|任务集]] · [[prds/file-preview-extension.md#验收标准|PRD 逐条核销]] · [[architecture/decisions/0028-图片与PDF预览复用鉴权读取与按需渲染.md|ADR 0028]] · [[current-state.md#待办|后续验收]]

## 轮次总表

| 任务 | 初轮交付时状态 | 交付与证据 |
|---|---|---|
| [[tasks/file-preview-extension/01-baseline-and-dependency.md\|01 基线与依赖]] | done | 固定入口体积基线，锁定唯一新增生产依赖 `pdfjs-dist@5.4.624` |
| [[tasks/file-preview-extension/02-media-contract.md\|02 媒体契约]] | done | `file-preview.test.ts`、`client.test.ts`、`media-preview.test.ts`、`blob-url.test.ts` 覆盖分档、Bearer、完整性、签名和回收 |
| [[tasks/file-preview-extension/03-pdf-runtime.md\|03 PDF 运行时]] | done | `pdf-preview.test.ts` 验证按需初始化和销毁，`pdf-preview.node.test.ts` 用真实 pdf.js 解析单页文档 |
| [[tasks/file-preview-extension/04-image-viewer.md\|04 图片查看器]] | done | `ImagePreview.test.tsx`、`image-preview.test.ts` 覆盖七类样例、适应 / 原图、缩放平移、触点切换和释放 |
| [[tasks/file-preview-extension/05-pdf-viewer.md\|05 PDF 查看器]] | done | `PdfPreview.test.tsx`、`pdf-viewport.test.ts` 覆盖单页 Canvas、页码、缩放、像素预算、取消重绘和清理 |
| [[tasks/file-preview-extension/06-obsidian-embedded-image.md\|06 Obsidian 内嵌图片]] | done | `ObsidianEmbeddedImage.test.tsx`、`ObsidianWorkspace.test.tsx` 及路径、队列单测覆盖鉴权隔离、超限零请求与订阅释放 |
| [[tasks/file-preview-extension/07-file-pane-integration.md\|07 文件窗格]] | done | `FileBrowserPanel.test.tsx`、`file-download.test.ts` 覆盖两端分流、进度与取消、错误态下载、文本确认与旧请求隔离 |
| [[tasks/file-preview-extension/08-regression-and-delivery.md\|08 回归与交付]] | done | 门禁、体积、构建复现性、变更范围与审查留档，PRD 01～24 按自动化和静态证据核销 |

**变更范围**按交付时提供的快照计，47 个文件（14 个已跟踪修改 + 33 个新增），仅涉及 `apps/web/frontend/` 与 `docs/`。`apps/web/backend/`、`apps/core/`、`apps/desktop/`、`apps/cli/`、`infra/`、`.github/` 零改动。未修改鉴权中间件、Tauri CSP 或宿主字节泵，未引入 Range、凭据 URL、原生 PDF 嵌入或视频预览。

## 门禁数字

在 `apps/web/frontend/` 执行前端门禁。下表采用审查修复后独立复跑结果。主入口按 `dist/index.html` 的模块脚本定位，增量按交付值减改动前基线计算，gzip 统一使用 `gzip -6 -n`。

| 项目 | 改动前基线 | 最终 | 增量 / 预算 | 判定 |
|---|---|---|---|---|
| `pnpm run test` | 95 文件 / 1,392 用例全绿 | 107 文件 / 1,699 用例全绿 | — | 通过 |
| `pnpm run typecheck` | 通过 | 退出码 0 | — | 通过 |
| `pnpm run typecheck:tests` | 通过 | 退出码 0 | — | 通过 |
| `pnpm run build` | 通过 | 2,971 模块 | — | 通过 |
| 主入口原始体积 | 557,106 B | 561,588 B | +4,482 B / +10,240 B | 通过 |
| 主入口 gzip | 172,211 B | 174,216 B | +2,005 B / +3,072 B | 通过 |

## 依赖与构建产物实证

- `package.json` 的生产依赖与 `pnpm-lock.yaml` 均精确锁定 `pdfjs-dist@5.4.624`，未新增其他依赖。
- 本次产物入口为 `index-CV1zPueT.js`。PDF 主库 `pdf-I9A8fNg2.js` 为 **404,332 B**，同版本 Worker `pdf.worker-BA9kU3Pw.mjs` 为 **1,978,100 B**，均独立输出。
- `dist/assets/pdfjs/` 共 **195 个文件**，其中 `cmaps/` 169 个（含 168 个 `.bcmap`）、`standard_fonts/` 16 个、`wasm/` 10 个。`useWasm: false`，保留 JS 回退资源。
- `dist/index.html` 中 PDF 引用 **0 处**，`modulepreload` 仅 xterm。结合动态导入与单测验证按需加载，未做浏览器网络抓包。连续两次构建的全部 **372 个产物逐字节一致**。

## 审查与修复记录

原审查结论为「**需修复后合入**」。共 8 项（2 Critical + 6 Warning），**已修 6 项 / 未修 2 项**。修复后全部门禁复跑通过。未据门禁结果推定审查已通过或代码已合入。

| 编号 | 处置 | 问题与处理 | 回归证据或对应待办 |
|---|---|---|---|
| C1 | 已修复 | 移除媒体误继承的 2 MiB 确认。图片 ≤ 20 MiB、PDF ≤ 100 MiB 直接读取，显示进度并可取消。仅文本 > 2 MiB 确认 | `file-preview.test.ts`、`FileBrowserPanel.test.tsx` |
| C2 | 已修复 | Obsidian 使用目录缓存中的已知大小，排队后出队也复核。已知超限图片零读取，提示上限并可下载 | `ObsidianWorkspace.test.tsx`、`obsidian-image-loader.test.ts` |
| W1 | 已修复 | 图片解码失败立即退订，最后一个引用退出才撤销共享 URL | `ObsidianEmbeddedImage.test.tsx` |
| W2 | **未修复，转入待办** | **PDF 可能静默缺图或空白页**。在 `isEvalSupported: false`、`useWasm: false` 下，JBIG2 与 JPEG2000 图像依赖 pdf.js 的 JavaScript 回退解码，支持范围不完整。pdf.js 在 Worker 内捕获图像解码异常后会发送空图像，绘制阶段直接跳过该图像，`RenderTask` 仍正常完成。扫描版 PDF 因此可能整页空白，界面却显示渲染成功。已核实 `stopAtErrors: true` 无法覆盖这条内部捕获异常的路径。不应放宽 CSP 或重新启用 Wasm。本轮不改代码。 | [[current-state.md#待办\|消除 PDF 静默缺图或空白页]] |
| W3 | 已修复 | 错误详情清除请求令牌和 Bearer 片段，覆盖预览错误与下载提示 | `client.test.ts`、`FileBrowserPanel.test.tsx` |
| W4 | 已修复 | 拒绝 `206` 或带 `Content-Range` 的响应，取消正文，签名合法的片段也不渲染 | `client.test.ts`、`FileBrowserPanel.test.tsx` |
| W5 | 已修复 | 补 Node 环境真实 pdf.js legacy 解析，核对页数、页面尺寸与浏览器 Worker 文件可解析性 | `pdf-preview.node.test.ts` |
| W6 | 初轮转待办，**后续已解决** | **PDF 父子状态双重维护**。初轮单页渲染失败后，查看器原地重试成功，父会话仍停在 `error`。连续滚动改造后，页级错误留在查看器内，已验证不再影响父层文档状态。 | [[tasks/file-preview-extension/07-file-pane-integration.md#后续改造（2026-12-13）\|07 会话与页错误边界]] |

## 已知边界与留白

- **UI 证据**。图片使用真实样例字节，jsdom 模拟尺寸、加载与触点。PDF 真实解析只核页数、尺寸与资源路径，Canvas 绘制和翻页由组件单测模拟。真机显示与触控仍待留证。
- **读取峰值**。缺少 `X-File-Size` 时先累积分块再合并，100 MiB PDF 可能短时占用接近两份正文。后续评估提前拒绝或预分配。
- **vault 边界**。前端仅做词法校验。宿主探测与读取跟随容器内符号链接，真实路径可落在 vault 外。后续需后端约束真实路径或明确公开此限制。

## 未执行项

- 未跑 Playwright。沙箱无法启动真实后端，本轮门禁限定为前端单测、两套类型检查、构建与体积预算。可选线上 API 冒烟没有执行记录，不计入验收。
- 未真机验证图片 / PDF 预览、手机手势、桌面壳 WebView2 或移动 WebKit。待用户真机验收并留证。
- 视频预览单列后续轮次。
