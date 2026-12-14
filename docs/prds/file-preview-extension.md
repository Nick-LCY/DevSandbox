# 文件预览扩展：图片 + PDF

**图片与 PDF 预览及后续改造已随 `v0.6.0` 发布。2026-12-14 用户确认 Windows 桌面壳与 Android 手机打开图片和 PDF 预览通过，iOS 未验证。** 验收 01～30 已按单测、构建实测和静态核查逐条核销，未跑 Playwright。 见 [[tasks/file-preview-extension/RESULTS.md|初轮留档]]、[[tasks/file-preview-extension/README.md#后续改造（2026-12-13）|后续改造]]、[[architecture/decisions/0028-图片与PDF预览复用鉴权读取与按需渲染.md|ADR 0028]]、[[architecture/decisions/0029-PDF连续滚动的有界渲染与内存预算.md|ADR 0029]]。

## 背景

扩展前，文件窗格已有文本预览、语法高亮与下载，图片和 PDF 需下载后查看。Obsidian 阅读器把 Markdown 图片直接渲染为裸 `<img src>`，浏览器不会附上沙箱 API 所需的 Bearer 令牌，受保护环境下本地图片加载失败。既有行为见 [[prds/file-pane-obsidian.md|文件窗格与 Obsidian 阅读器]]、[[prds/syntax-highlight.md|文件预览语法高亮]]。

## 目标

- 手机与桌面共用文件窗格预览流程。**图片 ≤ 20 MiB、PDF ≤ 100 MiB 直接预览，不弹确认，读取时只显示进度并可取消。仅文本 > 2 MiB 二次确认。**
- 桌面与手机统一连续滚动阅读 PDF。图片与 PDF 共用六项缩放工具栏，支持顺时针旋转，离开预览即复位。
- 修复 Obsidian 渲染态标准 Markdown 本地图片的鉴权与资源回收，隔离外部图片和沙箱凭据。
- 沿用现有只读 API、鉴权与桌面安全边界，保持文本预览和下载语义。

## 非目标

- **视频预览单列后续轮次**。播放与拖动定位需要 HTTP Range 请求和可被原生媒体标签引用的短时资源凭据，会扩大凭据曝光面并牵涉宿主字节泵改造。本轮不做 Range、签名 URL 或其他凭据 URL。
- 不做 PDF 编辑、批注、搜索，不使用原生 `<iframe>` / `<embed>` / `<object>` 渲染 PDF。
- 不扩展 Obsidian 的 !\[\[附件\]\] 语法，不改变既有 wikilink 跳转和源码显示。
- 后端零改动，不改鉴权中间件、Tauri 内容安全策略（CSP）或宿主 core 字节泵。

## 方案

### 文件分流与限额

按文件名识别媒体候选，先查列表字节数，再决定是否读取。七类图片为 PNG、JPEG（`.jpg` / `.jpeg` / `.jfif`）、GIF、WebP、BMP、ICO、AVIF，扩展名忽略大小写。SVG 和未知格式保留文本探测。

| 类型 | 直接预览上限（含） | 超出上限 | 媒体 `max_bytes` |
|---|---:|---|---:|
| 图片 | 20 MiB（20,971,520 字节） | `too-large`，提示上限并提供下载 | 20,971,521 |
| PDF | 100 MiB（104,857,600 字节） | `too-large`，提示上限并提供下载 | 104,857,601 |
| 文本 | 2 MiB（2,097,152 字节） | 严格大于才二次确认，确认后显示进度并读取全文 | 沿用文本参数 |

已知媒体超限时不发预览请求，不自动下载。类型不支持走 `unsupported`，与超限、读取失败分开。文件行、预览工具栏和空态共用下载执行器，保留手机列表行无下载按钮、桌面 hover 下载。读取失败时工具栏仍可下载。

### 读取与展示

- 复用 `GET /api/sandboxes/{name}/files/read`，通过 `fetch` 在 `Authorization` 请求头携带 Bearer。媒体读取传各档上限加 1 字节，按 `X-File-Size`、`X-File-Truncated` 和实收长度复核，拒绝 `206` 或带 `Content-Range` 的响应。媒体分支允许二进制正文，文本分支保留 `X-File-Binary` 早退。
- 接口返回通用 `application/octet-stream`。用扩展名映射预期 MIME，核对字节签名，拒绝类型冲突或无效内容。图片生成带正确 MIME 的 Blob 与可撤销 URL，支持适应窗口、原始尺寸、缩放、平移和手机手势。
- PDF 以 `ArrayBuffer` 交给动态导入的 `pdfjs-dist@5.4.624`，同版本 Worker、`cmaps`、`standard_fonts`、`wasm` 独立输出，按需加载。保持 `isEvalSupported: false`、`useWasm: false`。自建连续滚动布局与调度器，按文档总像素预算优先绘制可见页。滚动、缩放或旋转时取消过期任务，退出释放文档和画布。
- 工具栏按容器宽度切换标准与紧凑布局。PDF 通过 `getViewport({rotation})` 在渲染时旋转并恢复阅读锚点。图片绕中心组合 CSS `translate`、`scale`、`rotate`，按旋转后的尺寸适应窗口。两者均不持久化旋转角度。

### Obsidian 内嵌图片

仅在渲染态处理标准 Markdown 图片。按笔记目录解析本地路径，解码、规范化后按路径段校验 vault 边界，词法越界不请求。宿主跟随符号链接，真实路径限制见 [[tasks/file-preview-extension/RESULTS.md#已知边界与留白]]。本地图片复用限额与鉴权读取，DOM 只接收 Blob URL。外部 HTTP(S) 图片不经过沙箱鉴权客户端，协议相对地址拒绝加载。

按可见性懒加载，本地图片同时读取最多 3 个。同一文档内按沙箱、vault 和规范路径共享请求与 Blob URL，按引用计数回收。换笔记、切源码、卸载时撤销订阅，最后一个引用退出后清队列、取消在途读取、撤销 URL，迟到结果不得写回。

### 回归与体积

自动化门禁限前端全量 Vitest、`typecheck`、`typecheck:tests`、`build` 与体积预算。按 `dist/index.html` 的主入口 JS 计算交付值减基线，原始增量上限 **+10,240 B**，gzip（`gzip -6 -n`）增量上限 **+3,072 B**。沙箱无法启动真实后端，未跑 Playwright。线上 API 手工冒烟不计入自动化门禁。

## 验收标准

勾选表示有自动化或静态核查证据。后续改造前端全量 **110 文件 / 1,857 用例**，不按条目重复计数。01～07 使用样例字节，jsdom 模拟图片尺寸、加载与触点。组件测试模拟 Canvas 绘制，Node 用例执行真实 pdf.js 解析。[[tasks/file-preview-extension/RESULTS.md#真机验收（2026-12-14）|真机反馈]]仅确认打开图片与 PDF 预览，连续滚动、手机双指缩放、紧凑工具栏与旋转退出复位等未单独确认。

### 内联查看

- [x] 01 PNG 内联显示。`ImagePreview.test.tsx` 用 `a.png` 核验 Blob URL 与加载完成状态，`FileBrowserPanel.test.tsx` 覆盖手机入口。
- [x] 02 JPEG 内联显示。`ImagePreview.test.tsx` 使用 `a.jpeg`，`file-preview.test.ts` 核验 `.jpg` / `.jpeg` / `.jfif` 同类分流。
- [x] 03 GIF 内联显示。`ImagePreview.test.tsx` 用 `a.gif` 核验 `image/gif` 与加载完成状态。
- [x] 04 WebP 内联显示。`ImagePreview.test.tsx` 用 `a.webp` 核验 `image/webp` 与加载完成状态。
- [x] 05 BMP 内联显示。`ImagePreview.test.tsx` 用 `a.bmp` 核验 `image/bmp` 与加载完成状态。
- [x] 06 ICO 内联显示。`ImagePreview.test.tsx` 用 `a.ico` 核验 `image/x-icon` 与加载完成状态。
- [x] 07 AVIF 内联显示。`ImagePreview.test.tsx` 用 `a.avif` 核验 `image/avif` 与加载完成状态。
- [x] 08 PDF 在窗格内绘制第一页。`pdf-preview.node.test.ts` 实测解析页数和尺寸，`FileBrowserPanel.test.tsx`、`PdfPreview.test.tsx` 断言首页绘制调用。静查 `PdfPreview.tsx` 使用 Canvas，无原生嵌入。
- [x] 09 图片可缩放、适应窗口、恢复原始尺寸和平移。`image-preview.test.ts` 验证缩放锚点与边界，`ImagePreview.test.tsx` 模拟双指缩放、单指拖动及触点取消。
- [x] 10 桌面与手机 PDF 均可跨页连续滚动、缩放和适应宽度。移除上一页、下一页、页码输入框与确认跳转，界面不显示任何页码指示。仅在 Canvas 上保留 `aria-description="第 N 页"` 供辅助技术读取。`PdfPreview.test.tsx` 覆盖跨页滚动、按需绘制与旧控件移除。

### 分档与回退

- [x] 11 图片 20,971,519 / 20,971,520 字节直接预览，20,971,521 字节进入 `too-large`。`file-preview.test.ts`、`FileBrowserPanel.test.tsx` 验证上限前后与等值，限内免确认并显示进度。
- [x] 12 PDF 104,857,599 / 104,857,600 字节直接预览，104,857,601 字节进入 `too-large`。`file-preview.test.ts`、`FileBrowserPanel.test.tsx` 验证限内免确认、进度与退出取消。
- [x] 13 两档已知超限均零读取。`FileBrowserPanel.test.tsx` 断言上限提示、不初始化 PDF、不自动下载，点击「下载文件」才下载目标文件。
- [x] 14 `client.test.ts` 验证 Bearer 和 `max_bytes` 分别为 20,971,521 / 104,857,601。`FileBrowserPanel.test.tsx` 覆盖列表失准、响应头超限、截断、流式超限及 `206`，拒绝残缺内容并保留下载。
- [x] 15 `media-preview.test.ts` 拒绝扩展名对应的 MIME 与签名冲突，`FileBrowserPanel.test.tsx` 验证错误签名不进查看器、其他二进制进入 `unsupported` 并可下载。
- [x] 16 文本 2,097,151 / 2,097,152 字节直接读，2,097,153 字节先确认。`file-preview.test.ts`、`FileBrowserPanel.test.tsx` 覆盖取消零请求、确认后进度、全文、行号、高亮与复制。
- [x] 17 手机、桌面点行共用分流，返回恢复列表。`FileBrowserPanel.test.tsx`、`file-download.test.ts` 覆盖手机工具栏、空态、错误态与桌面 hover 下载目标及取消。
- [x] 18 退出或切换文件停止旧任务。`FileBrowserPanel.test.tsx`、`ImagePreview.test.tsx`、`pdf-preview.test.ts`、`PdfPreview.test.tsx` 验证取消读取与渲染、释放 URL / 文档 / 画布、隔离迟到结果。

### Obsidian 与交付

- [x] 19 受保护 vault 的相对路径图片经鉴权显示。`ObsidianEmbeddedImage.test.tsx` 用虚构凭据验证 Bearer 与 DOM 仅含 Blob URL，`client.test.ts` 验证错误脱敏。静查 `client.ts`、`ObsidianEmbeddedImage.tsx` 未向 URL 或日志写入令牌。
- [x] 20 `obsidian-image.test.ts`、`ObsidianEmbeddedImage.test.tsx` 验证普通和编码越界路径不发请求，外链不携沙箱凭据。`ObsidianWorkspace.test.tsx` 验证目录缓存已知超限时零请求且可下载。
- [x] 21 `ObsidianEmbeddedImage.test.tsx`、`obsidian-image-loader.test.ts` 验证屏外不读、同时最多读取 3 个、重复引用共享请求及 URL，部分引用退出或解码失败不影响其余引用。
- [x] 22 `ObsidianEmbeddedImage.test.tsx` 验证换笔记、切源码、卸载，`obsidian-image-loader.test.ts` 验证清队列、取消在途读取、末引用撤销 URL 和迟到结果隔离。
- [x] 23 相对上一轮提交，主入口原始 561,588 → 561,597 B（+9 B），gzip 174,216 → 174,203 B（−13 B），均在预算内。`pdf-preview.test.ts` 验证延迟导入。HTML 中 PDF 引用 0 处，仅预加载 xterm。PDF 主库、Worker 体积及辅助资产文件数不变。
- [x] 24 Vitest 110 文件 / 1,857 用例全绿，两套类型检查退出码均为 0，构建通过（2,974 模块）。后续改造仅涉及前端源码和测试，零新增依赖。见 [[tasks/file-preview-extension/README.md#后续改造门禁与产物]]。

### 双端工具栏、旋转与连续滚动

- [x] 25 图片与 PDF 缩放工具栏各保留六项，依次为缩小、当前比例、放大、适应宽度（图片为适应窗口）、100%、顺时针旋转 90°。双端按钮高 32px，图标按钮 32px 见方，正文 12.5px，比例文字 12px。`PreviewZoomToolbar.test.tsx` 覆盖标准 280px、紧凑 220px 两种布局，222px 窗格仍保留六项与可访问名称。
- [x] 26 两种预览每次顺时针旋转 90°，四次回到原方向，离开预览后用户角度复位为 0°。`PdfPreview.test.tsx`、`pdf-preview.test.ts` 验证阅读锚点与原生旋转只计一次。`ImagePreview.test.tsx` 验证旋转后适应窗口、双指中心锚点、捏合下限及换图复位。
- [x] 27 手机单份 PDF 画布总像素 ≤ **8,388,608（约 32 MiB）**，默认驻留 4 页。`PdfPreview.test.tsx` 验证 300×800 视口同时可见 5 张横版页时全部绘制，8 页同时可见时总像素仍受限。
- [x] 28 桌面单份 PDF 画布总像素 ≤ **16,777,216（约 64 MiB）**，默认驻留 6 页。`PdfPreview.test.tsx` 验证 8 页同时可见时按比例降低分辨率。双端有效驻留上限为 `max(驻留, 可见页数)`，预取仅占默认剩余名额，页任务并发最多 2。见 `pdf-viewport.test.ts`、`pdf-render-scheduler.test.ts`。
- [x] 29 页错误不影响相邻页或父层文档状态。`FileBrowserPanel.test.tsx` 验证加载失败只能通过「重新加载文档」重取字节并新建会话，渲染失败原地重绘且不重读文档。
- [x] 30 `PdfPreview.test.tsx` 验证窗口尺寸变化时即使浏览器先钳制滚动位置，仍按稳定锚点恢复阅读中心。`pdf-render-scheduler.test.ts` 验证有效任务意外取消后自动重新入队一次，连续两次取消后显示可手动重试的渲染错误。
