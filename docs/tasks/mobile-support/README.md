# 手机端支持任务集

本轮为控制台补齐网页浏览器手机布局、连接配置、终端触控操作、沙箱列表与设置全屏路由，目标是让 Android Chrome 上的手机用户完成连接、切换沙箱、切换会话、常见终端按键和纵向滚动，同时保持桌面布局零变化。

需求来源：[[prds/mobile-support.md|手机端支持 PRD]]。

## 任务清单

| 编号 | 标题 | 状态 | 依赖 | 复杂度 |
|---|---|---|---|---|
| [[tasks/mobile-support/01-device-branch-and-routes.md\|01]] | 设备分叉与路由地基 | done | 无 | M |
| [[tasks/mobile-support/02-mobile-shell-and-viewport.md\|02]] | 手机工作台骨架与视口 | done | 01 | L |
| [[tasks/mobile-support/03-mobile-fullscreen-pages.md\|03]] | 两个手机全屏页与设置内容抽取 | done | 01、02 | L |
| [[tasks/mobile-support/04-mobile-input-and-touch-targets.md\|04]] | 手机输入属性与触控目标 | done | 02、03 | M |
| [[tasks/mobile-support/05-virtual-terminal-keys.md\|05]] | 终端功能键条与统一按键编码 | done | 02、04 | L |
| [[tasks/mobile-support/06-touch-terminal-scroll.md\|06]] | 触摸终端滚动 | done | 02、05 | L |
| [[tasks/mobile-support/07-viewport-voice-and-android-closeout.md\|07]] | 视口、语音与 Android 收口 | done | 02、05、06 | M |
| [[tasks/mobile-support/08-mobile-acceptance-and-docs.md\|08]] | 移动 e2e、最终回归与文档收口 | done | 01～07 | L |

所有任务已完成；依赖顺序为 `01 → 02 → 03 → 04 → 05 → 06 → 07 → 08`，后续任务只在前置任务收口后执行。最终移动 e2e、一次性全量回归、PRD 逐条核销和 Android 待核验清单见 [[tasks/mobile-support/RESULTS.md|RESULTS.md]]。

## 依赖顺序

```text
01 设备分叉与路由地基
  ↓
02 手机工作台骨架与视口
  ↓
03 两个手机全屏页与设置内容抽取
  ↓
04 手机输入属性与触控目标
  ↓
05 终端功能键条与统一按键编码
  ↓
06 触摸终端滚动
  ↓
07 视口、语音与 Android 收口
  ↓
08 移动 e2e、最终回归与文档收口
```

01 是所有手机渲染的路由 / 设备前置；02 提供手机容器与可视视口；03 提供两条全屏页和设置内容抽取；04 先收口输入属性与触控尺寸；05、06 依次接入终端按键和触摸滚动；07 完成视口、语音与 Android Chrome 真机收口；08 最后执行移动 e2e、一次性全量门禁和文档核销。

## 范围与约束

### 代码范围

- 产品代码只改 `apps/web/frontend/`；`apps/web/backend/` 与 `apps/core/` 不改。
- 不改后端 API，不改终端协议，不引入路由库、原生 App 或 PWA。
- 桌面视口 `≥1024px` 行为保持零变化；手机视口 `<1024px` 进入手机布局，设备分叉不按 UA、机型或操作系统判断。

### 真机与遗留

- 真机只做 **Android Chrome**。
- iOS Safari 的合成滚轮、中文输入法组合态、Safari 工具栏抖动三项写为「本轮不做，登记为遗留」；不能用 Android 结果替代这三项证据。
- Playwright 可模拟移动视口和触摸手势，但不把模拟软键盘当作真实软键盘证据；软键盘相关阻塞项由 Android Chrome 真机核验。

### 交互边界

- 剪贴板保持已知缺口：不实现、不加长按菜单或补偿按钮。
- 功能键条固定八键 `Esc` `Ctrl` `Shift` `Tab` `↑` `↓` `←` `→`，不得增加 `Ctrl+C` 等直键。
- 手机关键触控目标至少 32px；终端标签高 36px；关键路径不依赖 hover。
- 手机设置页「原样放入」口径已确认：功能保留，宽表格横向滚动，不为手机另造控件。
- 设置抽屉当前实际有四个 tab：`general` / `proxy` / `templates` / **`voice`**。PRD 清单只列前三个，但手机设置页必须堆叠「通用 → 代理 → 启动模板 → 语音」四个区块，语音区不得缺失。
- 手机点击沙箱项直接激活并切换到该沙箱终端，不打开详情抽屉；剪贴板、文件窗格、Obsidian、端口转发、原生 App、PWA 等非目标不借手机任务扩展范围。

### 测试门禁

- 禁止中间任务跑全量回归；01～07 只跑本任务相关单测 / 定向 e2e，且按各任务文件的命令执行。
- 全量单测、`typecheck`、`typecheck:tests`、`build`、新增移动 spec 与桌面 e2e 全量只在 08 跑一次。
- 移动 spec 新建于 `apps/web/frontend/tests/specs/22-mobile-support.spec.ts`，使用局部 `test.use({ ...devices['Pixel 7'], hasTouch: true })`；不新增全局 Playwright project，避免现有 21 个 spec 整体重跑。
- 08 的最终结果须记录命令、耗时、通过数和已知环境问题，并逐条核销 PRD 验收标准。

## 验收口径

验收证据分四档，不能互相冒充：

1. **单测**：路由与桌面归一化、视口事件合并、设置内容抽取、输入属性、统一按键编码、粘滞状态机、长按清理、触摸阈值 / 小数余量 / 浮层排除 / `WheelEvent` 字段等纯逻辑和组件边界。
2. **移动 e2e**：使用局部 Pixel 7 + touch 覆盖手机工作台、沙箱列表、返回链、设置四区块、375px 功能键条静态布局和纵向 / 横向触摸手势；复用同一个真实沙箱，控制在 4～6 条用例。
3. **Android 真机**：八键点击不收软键盘、Ctrl / Shift 粘滞与组合、Tab / Esc / 方向键、长按、普通 / 应用光标键模式、滚动、终端底部、顶栏 / 标签栏、语音浮层隐藏恢复和浏览器工具栏变化。
4. **遗留**：iOS Safari 合成滚轮、中文输入法组合态、Safari 工具栏抖动，以及 PRD 明确的剪贴板缺口；这些只能登记为本轮不做 / 已知缺口，不写成通过。

最终通过条件是：01～07 的定向实现与测试完成，08 的移动 e2e 与一次性全量门禁有可复核记录，Android Chrome 阻塞级验收项通过，桌面基线未回归，PRD 每条验收标准均挂到上述四档之一。

## 相关文档

- [[prds/mobile-support.md|手机端支持 PRD]]
- [[tasks/README.md|任务清单]]
- [[current-state.md|当前状态]]

## 最终审查修补记录

- 1：`TerminalKeyBar` 在 pointerdown 快照粘滞修饰键，整次长按的首次输入和所有 repeat 复用快照，并在 pointerup / pointercancel / lostpointercapture 后统一复位一次。
- 2：`terminal-key-encoding.ts` 补齐 US 布局 Shift 符号映射，字母大写，未命中字符原样发送，并以表驱动测试覆盖。
- 3：`TerminalView` 连接 effect cleanup 清理虚拟按键入口时同步复位粘滞修饰键，重连后的输入不继承旧状态。
- 4：`mobile-keyboard.ts` 将键盘态改为 100px 打开、低于 60px 关闭的双阈值滞回，hook 保存上一次状态并供键条与语音浮层共用。
- 5：触屏判定统一使用 `device-branch.ts` 的 `isTouchDevice()`，桌面禁用 `useKeyboardOpen` 监听，覆盖 fine pointer + touch points 设备。
- 6：手机沙箱列表接收最近终端的沙箱名与 sessionId，同名点击保留会话、异名点击清空会话，并高亮当前沙箱。
- 7：设置页 stacked（手机）缓存镜像表使用 `min-w-[560px]` 并保留滚动容器，tabs（桌面）维持原表格样式。

代码提交：`d621add10684fa209e9a9bbbce8a2755db228575`（`fix(web): 收口手机端粘滞键与键盘态抖动`）。

## 真机问题修补（2026-12-07）

- 终端长滑失效：浏览器默认接管 terminal surface 手势并发出 `touchcancel`，修复为手机 surface / 根容器禁止 `touch-action` 与 overscroll，并补齐取消后重启、长滑 200 次和 0 行余量测试；提交哈希：本轮收尾提交（以 `git rev-parse HEAD` 为准）。
- 页面下拉刷新与浏览器导航穿透：手机根页面没有 overscroll 边界，修复为 mobile shell 加 `overscroll-none`、`html/body` 在 `<1024px` 下 `overscroll-behavior-y: none`；提交哈希：本轮收尾提交（以 `git rev-parse HEAD` 为准）。
- 手机误触终端全屏：全屏按钮无条件渲染且面板状态未按设备门控，修复为手机不渲染按钮并强制按非全屏态输出，桌面切换保持原样；提交哈希：本轮收尾提交（以 `git rev-parse HEAD` 为准）。
- 语音请求跨域 / 局域网端点失效：默认地址写死官方绝对 URL 且限制明文 HTTP host，修复为同源 `/edge/stt` 解析、HTTP/HTTPS 合法 host 规范化与 `/edge/verify` 同源派生；提交哈希：本轮收尾提交（以 `git rev-parse HEAD` 为准）。

## 视觉改造（2026-12-07）

方向：以「精密终端工作台」为意图，用实心表面、硬边线和等宽标识符建立手机端的技术秩序。

关键决策：

1. 手机页面覆盖为更深的 `background` + 实心 `card` + 清晰 `border`，列表项脱离桌面 sidebar 令牌；选中项只用 3px 绿色左条。
2. 沙箱名、镜像名、状态徽标、终端标签和状态文案统一复用现有 Geist Mono；运行中 / 停止 / 忙碌 / 失败使用语义 soft 徽标。
3. 手机交互删除列表和终端标签的 hover，改为 100ms 按下反馈；终端 surface 去圆角、去外边距，Toast 顶部避让 56px；桌面分支保持原 class 和 hover。

对比度实测（Playwright Pixel 7，WCAG）：亮色名称 / 卡片背景 `17.41:1`，副文案 / 卡片背景 `6.26:1`；暗色名称 / 卡片背景 `14.42:1`，副文案 / 卡片背景 `6.00:1`。列表项背景与页面背景在两主题均不同；手机 DOM 无 `hover:` 类。提交哈希：`4080bcf38e91f760391ee9d203cefc79308dea00`。

## 视觉改造第二轮修正（2026-12-08）

- 1：手机终端 active 指示条改为挂在标签选择按钮本身，仅 `max-desktop` 渲染 2px 下划线并填满 36px 标签高度；桌面继续保留外层 2px 指示条，真实亮 / 暗截图均确认下划线贴标签栏底边且无左下角游离绿色方块，切换结构不残留旧位置。
- 2：手机设置堆叠内容拆成独立 `bg-card + border + rounded-xl + p-4` 卡片，区块间 16px；标题改为 12px/600/foreground 70% + 16×2px 锚点；交互行 48px；代理地址与缓存占用使用 Geist Mono；缓存表 sticky 表头、40px 行高、横向滚动；按钮 36px，开关 36×20 + 16px thumb。
- 3：手机顶栏与全屏页头部左右均留 96px 安全区；状态文案改为 11px Geist Mono + 6px 状态点，失败态 destructive；桌面分支保持原布局。

代码提交：`badb42a80aaf952b426f9b98a6a9f4e86a058620`。

## 视觉改造第三轮修正（2026-12-08）

- 1：手机端活动终端指示条继续挂在标签选择按钮上，改为无圆角、2px 实心直线；标签按钮宽度即指示条宽度，桌面端原有外层指示条不变。
- 2：手机标签栏及其 tablist 均固定 `42px` 并禁止收缩，实测 `getBoundingClientRect().height === 42`；桌面标签栏仍为改动前的 `41px` 光栅高度。
- 3：手机终端 surface 增加 `8px` 顶部内边距，挂载盒改用可收缩 flex 高度，xterm fit 仍按实际可用区域计算，无横向溢出或底部裁切。

代码提交：`863a5506547134c8e1dcfbd664011394a0ad4ed0`。

真实数据复核结论：用评审令牌执行 `GET /api/sandboxes` 返回 200；截图脚本位于 `/tmp/mobile-shots-redesign2/capture.mjs`，没有 mock、fixture、route 拦截或替换 WebSocket。真实列表原有 6 个沙箱，为满足验收的 7 项真实名称临时创建 `mobile-visual-20261208`（真实 running 沙箱）并在截图完成后删除，API 列表已恢复 6 个。真实终端通过 xterm / pty 执行 `ls -la`，亮暗工作台均有可见输出；代理状态、缓存镜像清单、连接引导均来自真实 API / localStorage 状态。亮 / 暗名称-卡片背景对比度分别为 `17.41:1` / `14.42:1`，卡片与页面背景不同，`matchMedia('(hover: hover)')` 为 false 且强制 hover 前后背景不变；手机顶栏 44px、标签栏 41px 光栅（CSS 42px）、终端 surface 0px 圆角；1440×900 桌面基线 sidebar 264px、fullscreen 与 Obsidian 入口保持在场。
