# 0025. 桌面打包版禁止 Tauri 修改 `style-src`

- 日期：2026-12-08
- 状态：已接受

## 背景

`v0.4.0` / `v0.4.1` 的 Windows 打包版曾出现终端所有 ANSI 颜色消失：终端只剩硬编码背景 `#152019` 与前景 `#e3ebe5`。DevTools 中 xterm 运行时注入的 `<style>` 节点确实存在，但其中的规则完全不生效。

完整因果链如下：

1. `apps/web/frontend/index.html` 含首屏防闪烁的静态内联 `<style>`。Tauri 打包时会为它生成随机 nonce，并把对应的 `'nonce-<u64>'` 追加到 `style-src`。
2. **CSP3 的关键规则是：`style-src` 中一旦存在 nonce 或 hash，`'unsafe-inline'` 就会被忽略。** 因此类似 `style-src 'self' 'unsafe-inline' 'nonce-...'` 的策略里，`'unsafe-inline'` 实际上形同作废。
3. xterm 5.5 的 DOM renderer 依赖运行时 `createElement('style')` 下发 `.xterm-fg-N{color}` 等 ANSI 规则，并对部分字符写行内 `style="color:..."`。这些运行时样式既没有 nonce，也不命中 hash，于是全部被 WebView2 拒绝。
4. 同一原因还静默破坏了所有依赖运行时行内样式的现有能力，包括 toast 倒计时圆环、抽屉与文件窗格拖拽宽度、终端最小宽度、语音浮层拖拽位置、Shiki 代码预览 token 颜色、上传 / 下载进度条宽度，以及移动端 `visualViewport` 高度变量与会话入场序号。
5. 这只出现在打包版：网页由 Cloudflare Workers 静态资产直出，不经过 Tauri 的资产策略处理；Tauri dev 直接加载 `http://localhost:5173`，也不经过 Tauri 资产处理；只有打包版走 custom protocol 与 Tauri CSP。Rust 侧 `csp.rs` 只负责 `connect-src`，nonce 完全由 Tauri 注入，仓库此前没有设置 `dangerousDisableAssetCspModification`，所以默认允许 Tauri 修改策略。

这也解释了为什么网页端和桌面 dev 通过不能证明打包版正确：三者的主文档来源与 CSP 处理链不同。中间曾有一个已修正的判断：最初把问题归因为打包版没有主题记录、回落 `light`，并据此补了终端固定前景令牌。该语义修正本身正确，但不是 ANSI 全失的根因；根因是本决策所述的 CSP 行为。

## 决策

桌面打包配置使用：

```json
"dangerousDisableAssetCspModification": ["style-src"]
```

这只禁止 Tauri 修改 `style-src`，使桌面打包版保持 `style-src 'self' 'unsafe-inline'`；`script-src` 等其他策略仍允许 Tauri 按既有机制处理。

**不使用全局 `true`**。若设为 `dangerousDisableAssetCspModification: true`，Tauri 也不会为 `script-src` 注入内联脚本 hash，`index.html` 的内联主题脚本会被拦截。因此本决策只对 `style-src` 做精确豁免。

## 被放弃的保护与代价

本决策放弃 Tauri 针对 `style-src` 的 nonce 收紧保护：打包版不再依赖 Tauri 为静态内联样式注入 nonce，也不把运行时 `<style>` 节点或行内 `style` 属性逐一改造成带 nonce / hash 的形式。

代价是 `style-src` 保持允许行内样式，不能获得该层面的 nonce 收紧收益。但终端模拟器与现有 UI 大量依赖运行时注入 `<style>` 和行内 `style`，而当前策略本来就选择允许行内样式；若保留这项自动收紧，终端与一组既有交互会在打包版静默失效。`script-src` 的 hash 保护仍保留，不因本决策而整体放宽脚本策略。

## 约束与防回归手段

- `scripts/verify-desktop-csp.mjs` 必须断言两件事：Tauri 不允许修改 `style-src`，以及最终 `style-src` 含 `'unsafe-inline'`。
- 该脚本已接入发布 workflow；反向验证删除配置字段时会按预期失败。
- 新增任何依赖运行时注入 `<style>` 或行内 `style` 的前端能力，必须在**打包版**验证。网页形态与 Tauri dev 通过，不构成打包版 CSP 正确的证据。
- 打包版排查样式类问题时，优先检查主文档响应的 `content-security-policy`，再检查运行时样式节点是否存在及是否被策略拒绝。

## 相关决策与文档

- [[architecture/decisions/0015-桌面壳与连接配置抽象.md|0015 桌面壳与连接配置抽象]] — 定义桌面壳的动态 CSP、主文档重载与 `connect-src` host 级放行；本决策补充其 `style-src` 的打包版例外。
- [[architecture/decisions/0019-控制台前端托管到CloudflareWorkers.md|0019 控制台前端托管到 Cloudflare Workers]] — 说明网页采用独立静态源，网页与打包版不共享 Tauri 资产策略处理链。
- [[conventions/console-frontend.md|网页控制台前端约定]] — 固化桌面打包版 `style-src` 与动态样式验收规则。
- 语音功能的 Windows 打包版实机验证原按独立证据包（语音输入轮的 06 桌面自定义协议形态实机验证包）管理；该验证任务已于 2026-12-10 由用户决定撤销，语音功能已由用户在 Windows 打包版真机实测通过。
