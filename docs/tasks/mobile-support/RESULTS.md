# 手机端支持轮最终结果

> 收口日期：2026-12-07（写入前已执行 `date -u`）
>
> 分支：`feat/mobile-support`；代码尚未合入 `main`，未打 tag、未部署；Android Chrome 真机核验待用户执行。
>
> 本轮移动自动化使用现有 `tests/global-setup.ts` 的真实后端、真实沙箱和独立静态源。没有新增 Playwright project，也没有新增 mock 后端；`scratch/` 未提交。

## 任务与提交

| 任务 | 状态 | 主要提交 |
|---|---|---|
| 01 设备分叉与路由地基 | done | `95eb5f4`、`26d08b6` |
| 02 手机工作台骨架与视口 | done | `f6de59f` |
| 03 两个手机全屏页与设置内容抽取 | done | `9bdbd39`、`7f8d77b` |
| 04 手机输入属性与触控目标 | done | `c0a35e2` |
| 05 终端功能键条与统一按键编码 | done | `c72ce80`、`34ac3b4` |
| 06 触摸终端滚动 | done | `0e14678` |
| 07 视口、语音与 Android 收口 | done（Android 真机项待用户核验） | `a53b6c7`、`d621add` |
| 08 移动 e2e、最终回归与文档收口 | done（Android 真机项待用户核验） | `9813708`（spec）、`7c83828`（文档收口） |

## 移动 spec

文件：[22-mobile-support.spec.ts](/home/sankabox/code/DevSandbox/apps/web/frontend/tests/specs/22-mobile-support.spec.ts)。使用局部 `test.use({ ...devices['Pixel 7'], hasTouch: true })`，6 条用例复用同一个随机真实沙箱；未增加全局 project。

| 用例 | 结果 | 覆盖 |
|---|---|---|
| 手机工作台布局：顶栏、标签栏与终端占满剩余空间 | 通过 | `<1024px`、44px 顶栏、42px 标签栏、36px 终端标签、终端占满剩余空间、桌面侧栏 / 文件窗格 / Obsidian 排除、触控目标 |
| 沙箱列表页：头部顺序正确，点击列表项直接进入终端 | 通过 | 汉堡路由、关闭 / 标题 / 主题 / 设置顺序、主体只有列表、直接进入终端且无详情抽屉 |
| 返回链：终端 → 列表 → 设置 → 列表 → 原终端，无历史时回工作台 | 通过 | 应用内 `history.back()` 返回链；新页面直达 `#/settings` 关闭后 `replace` 到 `#/` |
| 设置页：四个堆叠区块在场，无 tablist，缓存表可横向滚动 | 通过 | general / proxy / templates / voice、既有控件、缓存镜像表 `scrollWidth > clientWidth` |
| 功能键条静态布局：375px 下八键两行四列且每键至少 32px | 通过 | 仅用 visualViewport 缩减模拟键盘态；八键顺序、无额外直键、四列两行、最小尺寸；不作为真实软键盘证据 |
| 触摸滚动：纵向手势进入 WheelEvent，横向手势放行且终端保持可用 | 通过 | 纵向 / 横向 TouchEvent 手势、纵向合成 WheelEvent、横向不增加 wheel、无页面异常 |

移动 spec 定向复跑最终结果：**6 passed / 0 failed，35.71s**。第一次尝试曾因测试沙箱名超过后端 24 字符限制失败，缩短测试名后已只复跑该 spec；这不是产品失败。

## 最终回归

以下是按任务指定顺序执行的门禁记录。Playwright globalSetup 默认语音端口 `8300` 被用户已有 `scratch/voice-capture-proxy/server.mjs`（PID `3274962`）占用；未杀该进程，Playwright 命令显式使用 `VOICE_TEST_PORT=8301`。8100 / 8200 未发现冲突。

| 顺序 | 命令 | 结果 | 耗时 |
|---:|---|---|---:|
| 1 | `cd apps/web/frontend && pnpm run test` | **90 files passed，1297 tests passed** | Vitest 报告 `10.53s` |
| 2 | `cd apps/web/frontend && pnpm run typecheck` | **通过，0 errors** | `4.08s` |
| 3 | `cd apps/web/frontend && pnpm run typecheck:tests` | **通过，0 errors** | `1.41s` |
| 4 | `cd apps/web/frontend && pnpm run build` | **通过**；2954 modules transformed，Vite build `3.73s` | `8.05s` |
| 5 | `cd apps/web/frontend && VOICE_TEST_PORT=8301 pnpm exec playwright test --config=tests/playwright.config.ts tests/specs/22-mobile-support.spec.ts` | **6 passed / 0 failed** | `35.71s` |
| 6 | `cd apps/web/frontend && VOICE_TEST_PORT=8301 pnpm run test:acceptance` | **105 passed / 4 failed（109 total）**；包含新增移动 6 条，全部通过 | Playwright 报告 `18.6m`；命令 elapsed `1115.69s` |

补充：第 6 项全量 e2e 后仅针对失败 spec 定向复跑一次：`01-lifecycle + 08-file-injection + 12-file-transfer` 共 **10 passed / 4 failed（14 total）**，命令 elapsed `343.76s`；4 个失败与全量完全相同，没有再次跑全量。

全量门禁期间的非失败 stderr / warning：Vitest 的 jsdom 环境对 xterm 初始化打印既有 `HTMLCanvasElement.prototype.getContext` 未实现提示；build 打印既有主 chunk 超过 500 kB 的建议；两者均不影响退出码。

## 失败归类

### 本轮引入并已修复

- 移动 spec 初版随机沙箱名超过后端 24 字符限制：已缩短为合法名称，并在最终移动 spec 定向结果中 6/6 通过。
- 移动 spec 初版对 Pixel 7 设备像素取整、当前沙箱 session 保留、同页面路由栈和 CSS computed grid 文本的断言过严：已修正为实际产品契约；最终移动 spec 6/6 通过。

### 既有已知 / 与本轮无关

- `01-lifecycle`：删除弹窗 `waitDialogSettled` 进场动画在 10 秒内不稳定；全量和定向复跑均失败。移动任务只新增移动 spec，未改桌面删除弹窗或该 helper。
- `08-file-injection`：两条用例均在真实终端内未看到注入文件 marker；全量和定向复跑均失败。与本轮无关；任务历史 / current-state 已登记该 spec 的全量资源并发问题（含偶发退出码 137），本轮不伪装修复。
- `12-file-transfer`：根 breadcrumb 静态断言仍多收到一次列目录响应（期望 3、实际 4）；全量和定向复跑均失败，属于 current-state 已登记的脆化断言。

### 环境缺失 / 环境事件

- 默认 `VOICE_TEST_PORT=8300` 被用户 scratch 进程占用，移动 spec 首次 globalSetup 在测试前退出；改用空闲 `VOICE_TEST_PORT=8301` 后正常完成。未杀用户进程。
- 第一次错误地在仓库根目录运行 `pnpm run test`，因根目录没有 package manifest 退出；随后在指定 `apps/web/frontend` 目录按顺序成功执行，不能计入代码失败。
- 未发现 Docker、镜像、sudo 或真沙箱前置缺失；真实沙箱 e2e 能够运行。

## PRD「验收标准」逐条核销

共 **34 条**。主证据档位统计：**单测 15 条、移动 e2e 12 条、Android 真机（待用户核验）4 条、遗留（本轮不做）3 条**。单测档位引用 01～07 的定向记录与最终全量 Vitest；移动 e2e 档位只引用最终 6 条移动用例；Playwright 模拟 visualViewport 不冒充真实软键盘。

| # | PRD 验收标准（按原文顺序） | 档位 | 结果 / 证据 |
|---:|---|---|---|
| 1 | `≥1024px` 桌面布局、抽屉、设置 tab、hover、终端行为与基线一致 | 单测 | 桌面路径定向单测、最终 e2e 105 条通过；另有既有 `01/08/12` 失败，见失败归类，不归因于本轮 |
| 2 | `<1024px` 出现 44px 顶栏、42px 标签栏、剩余终端且标题为「沙箱控制台」 | 移动 e2e | 用例 1 通过；Pixel 7 光栅允许 1px 标签栏取整误差 |
| 3 | 软键盘弹起时顶栏 / 标签栏可见，终端底部不被遮挡 | Android 真机（待用户核验） | Playwright 只模拟 visualViewport，真实键盘遮挡待 Android Chrome |
| 4 | 手机终端标签 36px；关闭、新建、全屏等目标至少 32px | 移动 e2e | 用例 1 实测通过；任务 04 单测 / 尺寸清单补充 |
| 5 | 手机关键路径不依赖 hover，桌面 hover 保持 | 移动 e2e | 用例 2、3 直接点击关键入口；桌面行为由既有 e2e 回归覆盖（含既有失败注记） |
| 6 | 自研哈希路由解析两条新路由与沙箱子级，不引入路由库 | 单测 | `router.test.ts` 27 条通过；实现仍是自研 hash router |
| 7 | 手机全屏页独立渲染；关闭优先 back，无历史 replace 到 `#/` | 移动 e2e | 用例 3 两条关闭路径通过；router 单测亦覆盖 |
| 8 | 手机返回链严格为终端 → 列表 → 设置 → 列表 → 原终端 | 移动 e2e | 用例 3 通过并核对原 session hash |
| 9 | 点击手机沙箱项直接激活终端且不出现详情抽屉 | 移动 e2e | 用例 2 通过；当前沙箱保留 session 上下文符合实现口径 |
| 10 | 桌面访问新地址归一化到 `#/`，抽屉 / 设置由组件状态控制且桌面 e2e 无回归 | 单测 | router 桌面归一化单测通过；最终桌面 e2e 有 105/109 通过，4 条为既有失败，已如实保留 |
| 11 | 汉堡列表头部顺序为关闭、标题、主题、设置，主体只有列表 | 移动 e2e | 用例 2 通过并核对 DOM 顺序 |
| 12 | 设置页完整堆叠通用、代理（含缓存表）、模板清单 | 单测 | `SettingsContent` / `MobileSettingsPage` 定向单测通过；用例 4 也核对四区块与关键控件 |
| 13 | 设置页无子路由；宽表可横向滚动，未适配控件原样存在 | 移动 e2e | 用例 4 通过：无 tablist、缓存表横向滚动；既有控件 test id 保留 |
| 14 | 触屏且软键盘弹起显示固定八键，收起隐藏 | 单测 | `TerminalKeyBar` / `mobile-keyboard` 单测通过；真实软键盘显示条件仍需 Android |
| 15 | 宽度不足两行四列，375px 八键顺序固定 | 移动 e2e | 用例 5 通过，8 键、4 列、2 行、顺序和尺寸均核对 |
| 16 | Ctrl / Shift 粘滞、高亮、取消、下一次输入复位、Ctrl+Shift | 单测 | 任务 05 定向单测 131 条及任务 07 修补记录通过 |
| 17 | 方向键长按约 100ms 连发，普通 / 应用光标模式编码正确 | 单测 | 任务 05 编码矩阵、长按清理与组件测试通过；真机手感另列 Android |
| 18 | 虚拟键复用既有键盘 / kitty CSI-u / `sendInput` 路径，不专拼字节 | 单测 | 任务 05 实现记录与 131 条定向测试；最终 Vitest 通过 |
| 19 | 真机点击功能键不收起软键盘（阻塞项） | Android 真机（待用户核验） | `pointerdown.preventDefault` 有单测，但 Playwright 不核销真实键盘 |
| 20 | 纵向位移阈值约 8~10px 且 `|dy| > |dx|` 才滚动 | 单测 | 任务 06 触摸阈值 / 横向边界单测通过；移动用例也覆盖手势入口 |
| 21 | 捕获阶段、`passive:false`，不与 xterm 双倍处理 | 单测 | 任务 06 监听选项与真实 xterm DOM 测试通过 |
| 22 | 合成 WheelEvent 进入 xterm，覆盖回溯 / SGR / 无回溯三分支且不手拼序列 | 单测 | 任务 06 纯逻辑、字段和组件边界测试通过；移动用例核对 wheel 入口 |
| 23 | 无惯性，按整行换算并累计小数余量 | 单测 | 任务 06 余量累计与无惯性单测通过 |
| 24 | 功能键条 / 语音浮层覆盖区触摸不触发终端滚动 | 单测 | 任务 06 `composedPath` 浮层排除测试通过 |
| 25 | iOS Safari 合成 wheel 实际表现与无双倍滚动 | 遗留（本轮不做） | 按任务集硬约束明确登记，不以 Android 或 Playwright 替代 |
| 26 | 根容器跟随 visualViewport，避免固定 h-screen 遮挡 | 单测 | 任务 02 / 07 视口 hook、CSS 变量、rAF 清理单测通过；移动布局用例通过 |
| 27 | 键盘态只隐藏语音浮层，顶栏 / 标签栏常驻，收键盘恢复 | Android 真机（待用户核验） | 任务 07 单测证明状态保持；真实软键盘与终端底部待 Android |
| 28 | 手机语音两步操作，绑定语义与 voice-input 一致 | Android 真机（待用户核验） | 代码沿用既有 voice hook / session binding；需 Android Chrome 实机操作 |
| 29 | iOS 中文输入法组合态与 xterm 5.5 兼容 | 遗留（本轮不做） | 明确登记 iOS 遗留 |
| 30 | Safari 工具栏 / 软键盘变化下 visualViewport 无阻塞抖动 | 遗留（本轮不做） | 明确登记 iOS Safari 工具栏遗留 |
| 31 | Playwright 移动视口 / 触摸覆盖布局、路由、返回链、直接激活、键条、触摸滚动 | 移动 e2e | 新 spec 6/6 通过，局部 Pixel 7 + touch，复用一个真实沙箱 |
| 32 | Playwright 不把软键盘本身当自动化通过证据 | 移动 e2e | 用例 5 明确只模拟 visualViewport；真实软键盘三项均未被核销 |
| 33 | 单测覆盖路由、归一化、修饰键、布局、触摸阈值 / 余量 / 排除 / WheelEvent | 单测 | 01～07 定向记录 + 最终 Vitest 90 文件 / 1297 条通过 |
| 34 | 更新 router 注释、任务索引、current-state，且不提交 scratch | 单测（文档核对） | 本次文档提交完成；`scratch/` 保持未跟踪、未进入提交 |

## Android Chrome 真机待核验清单

设备 / Android 版本：待填写；Chrome 版本：待填写；核验日期：待填写。以下清单从任务 07 原样搬入，全部保持待用户执行：

- [ ] 八个功能键 `Esc`、`Ctrl`、`Shift`、`Tab`、`↑`、`↓`、`←`、`→` 逐个点击，软键盘不收起。
- [ ] `Ctrl` 单独粘滞与取消。
- [ ] `Shift` 单独粘滞与取消。
- [ ] `Ctrl+Shift` 组合修饰键有效，并在下一次输入后复位。
- [ ] `Tab` / `Esc` 输入路径。
- [ ] 四方向键输入路径。
- [ ] 方向键长按约 100ms 间隔连发。
- [ ] 普通 shell 与应用光标键模式程序分别验证两种编码。
- [ ] 纵向滑动、横向滑动、短距离滑动行为正确，且无双倍滚动。
- [ ] 功能键条覆盖区与语音浮层覆盖区内的触摸不触发终端滚动。
- [ ] 终端底部输入行不被软键盘遮挡。
- [ ] 顶栏 44px 与标签栏 42px 在键盘态常驻、不隐藏。
- [ ] 键盘弹起时语音浮层隐藏，键盘收起后自动恢复。
- [ ] 浏览器工具栏收起 / 展开变化无阻塞级跳动。

## 已知遗留

- iOS Safari 合成 wheel 的实际滚动与无双倍滚动：本轮不做。
- iOS 中文输入法组合态与 xterm 5.5：本轮不做。
- iOS Safari 工具栏收起 / 展开时的 visualViewport 抖动：本轮不做。
- 剪贴板：手机触屏没有右键，长按被 xterm 文本选择占用；本轮不实现长按菜单或补偿按钮，也不以 Playwright 验证剪贴板。
- 设置页暂不专门改造既有交互控件：通用终端交互开关、连接地址 / 令牌表单、代理刷新 / 重启、缓存清单搜索 / 刷新、模板刷新 / 重命名 / 删除确认、语音 Account ID / Token / 语言 / 测试密钥 / 开关均原样复用；缓存宽表只做横向滚动。
- 桌面全量 e2e 的既有失败：`01-lifecycle` 删除弹窗动画、`08-file-injection` 两条注入终端 marker、`12-file-transfer` 根 breadcrumb 计数；本轮没有改它们。

## 收口结论

代码与自动化验收已在 `feat/mobile-support` 收口；任务 01～08 状态统一为 `done`。Android Chrome 的阻塞级软键盘行为、逐键输入、长按 / 模式编码、语音浮层和浏览器工具栏清单仍需用户在真实设备执行并回填。合入、打 tag、部署均未执行。
