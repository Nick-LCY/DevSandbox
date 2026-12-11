# 手机端支持任务集

本轮为控制台补齐网页浏览器手机布局、连接配置、终端触控操作、沙箱列表与设置全屏路由，目标是让手机用户完成连接、切换沙箱、切换会话、常见终端按键和纵向滚动，同时保持桌面布局零变化。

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

所有任务已完成；依赖顺序为 `01 → 02 → 03 → 04 → 05 → 06 → 07 → 08`。最终移动 e2e、全量回归、用户验收、PRD 逐条核销和遗留见 [[tasks/mobile-support/RESULTS.md|RESULTS.md]]。

## 交付后修补轮

2026-12-07 至 2026-12-08 的真机反馈、交互修正和视觉回退已收口；用户于 2026-12-08 手工验收通过。各类现象、根因、修法和证据统一见 [[tasks/mobile-support/RESULTS.md|RESULTS.md]]。

| 类别 | 最终收口内容 |
|---|---|
| 触摸与滚动 | 终端滚动改为 pointer 驱动，在稳定 surface 上捕获 `pointerId`；终端和页面边界保留 `touch-action` / `overscroll-behavior` 防护，横向手势放行。 |
| 全屏与层级 | 手机不渲染终端全屏按钮并强制非全屏；桌面终端 / 文件窗格全屏铺满、去接缝，文件窗格折叠态的右侧内缩与圆角层级修正。 |
| 键条与粘滞 | 功能键条常驻为终端区域 flex 末位子元素，方向键顺序为 `←` `↓` `↑` `→`；Ctrl / Shift 激活态使用主题主色令牌。 |
| 语音端点 | `/edge/stt` 改为同源相对路径，`/edge/verify` 同源派生；本地通过仓库既有 e2e 假上游验证录音、转写和插入，生产端点仍未部署。 |
| 视觉口径 | 只保留主题绿顶栏 / 全屏页 header、沙箱列表卡片、等宽标识符、状态 soft 徽标、手机 `active` 反馈和 `ring-1 ring-inset ring-primary` 外环选中、终端铺满、功能键条常驻、手机无全屏入口；设置页、tabs、Toast、开关、表格和模板管理器保持桌面一致。 |

诊断工具为临时用途，已移除。

## 后续演进（2026-12-11）

本任务集的初轮范围与 01～08 的历史证据保持不变。本轮后续任务集 [[tasks/mobile-enhancement/README.md|手机端功能增强轮任务集]] 承接初轮明确未覆盖的三项扩展：语音拖动与录音生命周期简化、手机终端十键输入与小键盘开关、文件视图与 Obsidian 预览 / 文件树。后续任务集单独记录新的门禁数字、未执行的 Playwright 证据和已推送提交 `7b9ef6b`、`071ef51`、`cca24a4`、`4d304ee`。


## 范围与约束

- 产品代码只改 `apps/web/frontend/`；`apps/web/backend/` 与 `apps/core/` 不改。
- 不改后端 API，不改终端协议，不引入路由库、原生 App 或 PWA。
- 桌面视口 `≥1024px` 行为保持零变化；手机视口 `<1024px` 进入手机布局，设备分叉不按 UA、机型或操作系统判断。
- 真机只做 Android Chrome；iOS Safari 的合成滚轮、中文输入法组合态、Safari 工具栏抖动本轮不做，登记为遗留。
- 剪贴板保持已知缺口：不实现长按菜单或补偿按钮。
- 功能键条固定八键 `Esc` `Ctrl` `Shift` `Tab` `←` `↓` `↑` `→`，手机端常驻；关键触控目标至少 32px，终端标签高 36px。
- 手机设置页复用通用、代理、启动模板、语音四个既有区块；缓存宽表只做横向滚动，不为手机另造控件。
- 手机点击沙箱项直接激活并切换到该沙箱终端，不打开详情抽屉；文件窗格、Obsidian、端口转发、原生 App、PWA 等不扩展本轮范围。

## 验收口径

1. **单测**：路由与桌面归一化、视口事件合并、设置内容抽取、输入属性、统一按键编码、粘滞状态机、长按清理、触摸阈值 / 小数余量 / 浮层排除 / `WheelEvent` 等纯逻辑和组件边界。
2. **移动 e2e**：局部 Pixel 7 + touch 覆盖手机工作台、沙箱列表、返回链、设置四区块、375px 功能键条和触摸手势。
3. **用户手工验收**：2026-12-08 已通过，覆盖桌面 Chrome 设备模式与真机交互。
4. **遗留**：iOS Safari 三项和剪贴板缺口只登记为本轮不做 / 已知缺口。

## 相关文档

- [[prds/mobile-support.md|手机端支持 PRD]]
- [[tasks/README.md|任务清单]]
- [[current-state.md|当前状态]]
