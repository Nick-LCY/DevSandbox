import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Plus } from 'lucide-react';

import { api } from '../api/client';
import type { TerminalSessionRecord } from '../api/types';
import { cn } from '../lib/cn';
import { readStoredVaultRoot } from '../lib/obsidian-vault';
import type { WorkspaceView } from '../lib/router';
import {
  FILE_PANE_COLLAPSED_WIDTH_PX,
  FILE_PANE_DEFAULT_WIDTH_PX,
  FILE_PANE_MIN_TERMINAL_WIDTH_PX,
  FILE_PANE_MIN_WIDTH_PX,
  clampFilePaneWidth,
  filePaneWidthFromDrag,
  shouldShowFilePane,
  type WorkspaceTabKind,
} from '../lib/file-pane';
import { useFilePaneCollapsed } from '../lib/file-pane-collapsed';
import {
  DEFAULT_TERMINAL_PREFERENCES,
  type TerminalPreferences,
} from '../lib/terminal-preferences';
import { nextPollFailure } from '../lib/poll';
import { sessionNumbering, sortSessionsByCreation } from '../lib/sessions';
import { resolveActiveSession, type TerminalRefreshState } from '../lib/terminal-active';
import {
  claimFeedback,
  clearFeedback,
  createFeedbackLedger,
  feedbackForState,
  feedbackKey,
  type FeedbackLedger,
} from '../lib/terminal-feedback';
import {
  focusInsideTerminalSurface,
  isInsideTerminalSurface,
  resolveTerminalFocus,
} from '../lib/terminal-focus';
import { clearSessionPwd } from '../lib/terminal-pwd';
import { TerminalStack, type TerminalStackHandle } from './TerminalStack';
import { RetryableLazy } from './LazyLoadBoundary';
import type { TerminalState, TerminalStatus } from './TerminalView';
import { useToast } from './Toast';
import { CloseSessionDialog } from './workbench/CloseSessionDialog';
const LazyObsidianWorkspace = () =>
  import('./workbench/ObsidianWorkspace').then(({ ObsidianWorkspace }) => ({
    default: ObsidianWorkspace,
  }));
const LazyFileBrowserPanel = () =>
  import('./workbench/FileBrowserPanel').then(({ FileBrowserPanel }) => ({
    default: FileBrowserPanel,
  }));
import { SplitHandle } from './workbench/SplitHandle';
import { TerminalTabs, type TerminalTabItem } from './workbench/TerminalTabs';
import { MobileWorkspaceTabs } from './workbench/MobileWorkspaceTabs';
import { MobileWorkspaceTabPicker } from './workbench/MobileWorkspaceTabPicker';
import { MobileFileBrowserView } from './workbench/MobileFileBrowserView';
import { VoiceOverlay } from './workbench/VoiceOverlay';

/** 状态标签文案。 */
const STATUS_LABEL: Record<TerminalStatus, string> = {
  connecting: '连接中',
  connected: '已连接',
  reconnecting: '重连中',
  closed: '已结束',
  invalid: '会话失效',
  warning: '有告警',
  failed: '重连失败',
};

/** 后端会话表里的两种状态。 */
const SESSION_STATE_RUNNING = 'running';

/** 会话表的轻轮询间隔（毫秒）：让关闭确认弹窗拿到较新的会话状态。 */
const SESSION_POLL_INTERVAL = 10000;

function LoadingRing({ className = '' }: { className?: string }) {
  return (
    <svg className={`console-loading-spinner ${className}`} viewBox="0 0 32 32" aria-hidden="true">
      <circle className="console-loading-spinner-track" cx="16" cy="16" r="11" />
      <circle className="console-loading-spinner-arc" cx="16" cy="16" r="11" />
    </svg>
  );
}

function ObsidianLoadingFallback({ mobile = false }: { mobile?: boolean }) {
  return (
    <div
      className={cn(
        'flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-card',
        mobile ? 'h-full w-full rounded-none border-0' : 'rounded-xl border border-border',
      )}
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-testid="page-sandbox-detail-obsidian-loading"
    >
      <LoadingRing className="size-6" />
    </div>
  );
}

function FileBrowserLoadingFallback({ fullscreen = false }: { fullscreen?: boolean }) {
  return (
    <div
      className={cn(
        'flex h-full min-h-0 w-full items-center justify-center overflow-hidden border border-border bg-card',
        fullscreen ? 'rounded-none' : 'rounded-r-xl',
      )}
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-testid="page-file-pane-content-loading"
    >
      <LoadingRing className="size-5" />
    </div>
  );
}

/**
 * 标签视角的会话是不是还在跑。
 *
 * 标签报「已结束」或「会话失效」之外的状态（连接中 / 已连接 / 重连中 /
 * 告警 / 重连失败）都按「还在跑」处理：标签的状态可能滞后于后端。
 */
function tabSaysRunning(status: TerminalStatus | undefined): boolean {
  if (status === undefined) {
    return false;
  }
  return status !== 'closed' && status !== 'invalid';
}

/** 一个会话的连接状态。 */
interface SessionState {
  status: TerminalStatus;
  message: string;
}

interface TerminalPanelProps {
  sandboxName: string;
  /** 沙箱是否在运行：停止的沙箱起不了终端会话。 */
  sandboxRunning: boolean;
  /** 当前选中的终端会话标识（路由里的第三段）。 */
  activeSessionId: string | null;
  /** 选中终端会话发生变化（点标签、新建会话、关掉当前会话）。 */
  onActiveSessionChange: (sessionId: string | null) => void;
  /** 沙箱工作目录（metadata `workdir`）：文件窗格定位 fallback 链的第二级。 */
  sandboxWorkdir?: string;
  /** 是否运行在桌面壳里（桌面形态下载 = 原生保存框 + Rust 落盘）。 */
  desktop?: boolean;
  /** 是否运行在手机工作台：隐藏文件窗格 / Obsidian，并让终端占满内容区。 */
  mobile?: boolean;
  /** 终端交互偏好；由工作台持有，未传时使用默认关闭值。 */
  terminalPreferences?: TerminalPreferences;
  /** 手机路由工作区视图；桌面端不读取也不改变内部 tab 状态。 */
  mobileView?: WorkspaceView;
  /** 手机进入文件 / Obsidian 等视图时的路由回调。 */
  onMobileNavigate?: (view: WorkspaceView, sessionId: string | null) => void;
  /** 语音偏好由工作台持有；测试未通过或开关关闭时悬浮框不渲染。 */
  voicePreferences?: import('../lib/voice-preferences').VoicePreferences;
  onVoicePreferencesChange?: (patch: Partial<import('../lib/voice-preferences').VoicePreferences>) => void;
  /**
   * 当前生效连接配置下的语音目标。
   *
   * 停用时（自托管且手动切到了别的后端 / 明文 HTTP 无麦克风能力）悬浮框
   * **不渲染**：语音密钥不会发出去，界面在设置页给出停用原因。
   */
  voiceTarget?: import('../lib/voice-target').VoiceTarget;
}

/**
 * 网页终端面板。
 *
 * 标签条的数据源就是后端的会话表（`GET /api/terminal/sessions?sandbox=<名>`）：
 * **一个标签就是一个后端会话**，没有第二份「后端保留会话」列表。
 *
 * - 点标签 = 附着到该会话（重新连上它的 WebSocket，服务端回放现场缓冲）；
 * - 标签尾的 × = 关闭会话（会终止容器内该会话的进程树），先弹确认；
 * - 关闭的是真会话：后端先关进程再删记录，标签随记录一起消失。
 */
export function TerminalPanel({
  sandboxName,
  sandboxRunning,
  activeSessionId,
  onActiveSessionChange,
  sandboxWorkdir,
  desktop = false,
  mobile = false,
  terminalPreferences = DEFAULT_TERMINAL_PREFERENCES,
  voicePreferences,
  onVoicePreferencesChange,
  voiceTarget,
  mobileView = 'terminal',
  onMobileNavigate,
}: TerminalPanelProps) {
  const { show } = useToast();
  /**
   * 后端会话表（标签条的数据源）。
   *
   * 连沙箱名一起存：切换沙箱的那一帧里，上一个沙箱的会话不能还挂在标签条上。
   */
  const [sessionTable, setSessionTable] = useState<{
    sandboxName: string;
    records: TerminalSessionRecord[];
  }>({ sandboxName, records: [] });
  const records = sessionTable.sandboxName === sandboxName ? sessionTable.records : [];
  /**
   * 每个会话的连接状态。
   *
   * 按会话标识存，不放单一状态：切换标签的瞬间，状态栏必须立刻反映新标签，
   * 不能还挂着上一个会话的「已连接」。
   */
  const [sessionStates, setSessionStates] = useState<Record<string, SessionState>>({});
  const [busy, setBusy] = useState(false);
  /**
   * 终端是否全屏（面板覆盖整页）。
   *
   * 只在本地：不入路由、不入 localStorage——刷新页面回到常规布局。
   */
  const [fullscreenState, setFullscreen] = useState(false);
  // 手机布局没有全屏能力；即使从桌面切过来时旧 state 还没清掉，也不能渲染覆盖层。
  const fullscreen = !mobile && fullscreenState;
  /**
   * 会话表这一轮的状态（还没读到 / 读到了 / 读失败）。
   *
   * 读失败时表不可信：选中的会话要沿用上一轮（不能因为读不到就跳走，
   * 跳一次就是一次终端切换，焦点也跟着丢一次）。
   */
  const [refreshState, setRefreshState] = useState<TerminalRefreshState>('pending');
  /** 正在等确认的会话（关标签时弹确认）。 */
  const [closing, setClosing] = useState<{ sessionId: string; running: boolean } | null>(null);
  /** 删除进行中：确认按钮禁用，弹窗不接受关闭。 */
  const [closingBusy, setClosingBusy] = useState(false);
  /** 每个会话的重试令牌：手动点重试时自增，终端视图据此重建连接。 */
  const [retryTokens, setRetryTokens] = useState<Record<string, number>>({});
  /**
   * 每个会话的焦点回填请求序号：自增，终端视图据此回填一次焦点。
   *
   * 终端实例常驻之后，「把焦点还给这个终端」不再是一次挂载事件，而是一次
   * **请求**：序号才能表达「同一个会话第二次激活」，且一次请求只回填一次。
   */
  const [focusRequests, setFocusRequests] = useState<Record<string, number>>({});
  /**
   * 当前激活的工作区 tab 类型。
   *
   * 06 轮起 tabs 条最左有一个**固定的 Obsidian tab**（与终端会话无关），
   * 终端会话标签与它二选一。文件窗格是**终端 tab 的伴生物**：激活 Obsidian
   * tab 时窗格整体不出现（口径见 `shouldShowFilePane`），切回终端 tab 时
   * 窗格按 `paneCollapsed` 的**原折叠态**恢复（折叠态在同一挂载内持有，切 tab
   * 不重置）。
   */
  const [activeTabKind, setActiveTabKind] = useState<WorkspaceTabKind>('terminal');
  /** 手机浮层开关只在组件内，不写 URL。 */
  const [mobilePickerOpen, setMobilePickerOpen] = useState(false);
  /**
   * 文件窗格宽度（像素）：默认 340px，分隔条拖拽可改。
   *
   * **只在本次挂载内有效**（宽度不入存储；折叠态才需要持久，见 PRD FP-03）。
   */
  const [paneWidth, setPaneWidth] = useState<number>(FILE_PANE_DEFAULT_WIDTH_PX);
  /** 文件窗格折叠态（前端本地记忆，跨会话关闭 / 重开保持）。 */
  const { collapsed: paneCollapsed, toggle: togglePaneCollapsed } = useFilePaneCollapsed();
  /** 分屏容器（量内容区宽度用）。 */
  const splitRef = useRef<HTMLDivElement | null>(null);
  const terminalStackRef = useRef<TerminalStackHandle | null>(null);
  /** 拖拽分隔条的进行中状态（起点指针位置 + 起点窗格宽度）。 */
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  /** 窗格宽度的最新值（按下分隔条时取，避免闭包里拿到旧值）。 */
  const paneWidthRef = useRef<number>(paneWidth);
  /** 刷新令牌：自增。旧响应回来时令牌对不上，一律丢弃。 */
  const refreshTokenRef = useRef(0);
  /**
   * 上一轮选中的会话标识。
   *
   * 刷新失败时用它沿用选中（见 `src/lib/terminal-active.ts`）。
   */
  const lastActiveIdRef = useRef<string | null>(null);
  /**
   * 焦点回填意图：用户刚点了标签、点了终端表面或新建了会话时置 true，
   * 消费一次后清掉。
   */
  const focusIntentRef = useRef(false);
  /**
   * **切换那一刻**焦点是不是在终端表面内。
   *
   * 判定当下的焦点位置是**活读** `document.activeElement`（口径见
   * `src/lib/terminal-focus.ts`）：判定发生在**渲染期**——此刻旧终端还在
   * DOM 里，焦点宿主仍连着文档，读到的就是「切换之前焦点在哪」。
   *
   * 只在「激活会话相对上一轮真的变了」的那一轮写（别的轮次写了也没用：
   * 没有切换就没有回填这回事）。
   */
  const focusInsideAtSwitchRef = useRef(false);
  /**
   * 焦点宿主：最后一次 `focusin` 的落点。
   *
   * 记它是为了认出「宿主已经被摘出 DOM」：终端实例常驻之后，切标签只是
   * `display:none` 藏起来（DOM 仍连着文档），但**整块分屏卸载**（切到
   * Obsidian tab 再回来、面板卸载）仍会把 xterm 的 helper textarea 摘掉，
   * 浏览器把焦点复位到 body 且**不派发 `focusin`**——只靠事件跟踪记下来的
   * 标志会永远停在 true（门控退化成「永远回填」）。
   */
  const focusHostRef = useRef<Element | null>(null);
  /** 本沙箱的标签序号登记表：序号跟会话身份绑定，关掉标签不重排。 */
  const numbering = useMemo(() => sessionNumbering(sandboxName), [sandboxName]);
  /** 已弹过的状态提示（会话标识 → 提示键集合）：同一句话不重复弹。 */
  const warnedRef = useRef<FeedbackLedger>(createFeedbackLedger());
  /** 后台轮询连续失败次数：到阈值弹一条失败 toast，任一次成功即清零。 */
  const pollFailuresRef = useRef(0);

  /** 刷新会话列表；返回失败原因（成功返回 null）。 */
  const refresh = useCallback(async (): Promise<string | null> => {
    const token = refreshTokenRef.current + 1;
    refreshTokenRef.current = token;
    try {
      const list = await api.listTerminalSessions(sandboxName);
      if (token !== refreshTokenRef.current) {
        // 过期响应：已经有更新的刷新在飞，直接丢掉，别覆盖当前沙箱的标签条。
        return null;
      }
      // 首次见到的会话按创建时间顺序分配标签序号（之后不再变）。
      for (const record of sortSessionsByCreation(list)) {
        numbering.numberOf(record.session_id);
      }
      setSessionTable({ sandboxName, records: list });
      setRefreshState('ok');
      return null;
    } catch (exc) {
      if (token !== refreshTokenRef.current) {
        return null;
      }
      // 读失败：会话表保持上一轮成功的版本（标签不清空），
      // 只把「这一轮失败」记下来——选中会话据此沿用上一轮。
      setRefreshState('failed');
      return exc instanceof Error ? exc.message : '读取终端会话列表失败';
    }
  }, [sandboxName, numbering]);

  // 换沙箱：清空上一个沙箱的会话表与状态，重新拉一次。
  useEffect(() => {
    setSessionTable({ sandboxName, records: [] });
    setSessionStates({});
    setRetryTokens({});
    setRefreshState('pending');
    lastActiveIdRef.current = null;
    pollFailuresRef.current = 0;
    void refresh().then((failure) => {
      if (failure) {
        show('error', failure, { source: 'terminal-sessions' });
      }
    });
  }, [refresh, show]);

  // 轻轮询：会话表的变化（别的终端关掉了会话、后端重启后会话作废）能及时反映到标签条，
  // 关闭确认弹窗的「还在跑」判定也能拿到较新的记录。
  // 轮询失败逐次不弹（会刷屏）：连续 3 次失败弹一条，任一次成功即清零。
  useEffect(() => {
    const timer = window.setInterval(() => {
      // 页面不可见时不轮询：省一次往返，也不让后台标签页堆积请求。
      if (document.visibilityState !== 'visible') {
        return;
      }
      void refresh().then((failure) => {
        const step = nextPollFailure(pollFailuresRef.current, failure === null);
        pollFailuresRef.current = step.count;
        if (!step.shouldToast) {
          return;
        }
        show('error', `读取终端会话列表失败（连续 3 次轮询）：${failure}`, {
          source: 'terminal-sessions',
        });
      });
    }, SESSION_POLL_INTERVAL);
    return () => window.clearInterval(timer);
  }, [refresh, show]);

  /**
   * 换沙箱：退出全屏。
   *
   * 全屏是「当前沙箱终端」的局部状态：换沙箱时退出来，
   * 别让新沙箱的终端顶着一个覆盖整页的全屏面板。
   */
  useEffect(() => {
    setFullscreen(false);
  }, [sandboxName, mobile]);

  /**
   * 焦点跟踪：焦点宿主在哪、焦点在不在终端表面内。
   *
   * - `focusin`（冒泡到 document）：记下焦点宿主；焦点落在终端表面内就是
   *   「原位」，落到别处（抽屉输入框、其他控件）就把之前的回填意图作废——
   *   不能把焦点从抽屉输入框抢回终端；
   * - `pointerdown`：桌面端点在终端表面上就是一次明确意图（置 true，用完即消费）。
   *   手机端终端点击由 TerminalView 阻止 xterm 聚焦，不产生回填意图。
   */
  useEffect(() => {
    const handleFocusIn = (event: FocusEvent): void => {
      const inside = isInsideTerminalSurface(event.target);
      focusHostRef.current =
        event.target && typeof (event.target as Element).closest === 'function'
          ? (event.target as Element)
          : null;
      if (!inside) {
        focusIntentRef.current = false;
      }
    };
    const handlePointerDown = (event: PointerEvent): void => {
      if (!mobile && isInsideTerminalSurface(event.target)) {
        focusIntentRef.current = true;
      }
    };
    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [mobile]);

  /**
   * 标签：会话表按创建时间定序，序号取自会话自己的登记号。
   *
   * 序号跟会话身份绑定：关掉中间一个标签，其余标签的序号不动。
   */
  const tabs = useMemo<TerminalTabItem[]>(
    () =>
      sortSessionsByCreation(records).map((record) => ({
        id: record.session_id,
        title: `终端 ${numbering.numberOf(record.session_id)}`,
        state: record.state === SESSION_STATE_RUNNING ? 'running' : 'exited',
      })),
    [records, numbering],
  );

  /**
   * 当前选中的标签。
   *
   * 口径在 `src/lib/terminal-active.ts`（纯函数，可单测）：路由指定的会话在表里
   * 就用它；不在表里且会话表还不可信（首轮还没读到 / 这一轮读失败）就沿用上一轮；
   * 不在表里且会话表是权威的（这一轮读到了，会话真消失）就回落一次到第一个标签，
   * 并把回落结果同步回路由——否则选中的会话会在两次轮询之间来回跳，
   * 每跳一次终端就切换一次（实例不重建，但可见性与焦点会跟着跳）。
   */
  const active = resolveActiveSession({
    routeSessionId: activeSessionId,
    tableSessionIds: tabs.map((tab) => tab.id),
    lastActiveId: lastActiveIdRef.current,
    refreshState,
  });
  const activeId = active.activeId;
  /**
   * 要不要把回落结果同步回路由（拆成原始值）。
   *
   * `active` 是每次渲染新建的对象，直接进依赖数组会让这个 effect 每次渲染
   * 都重跑一遍（虽然内容没变）。依赖改成原始值后，只有「该不该同步」或
   * 「同步哪个会话」真的变了才重跑。
   */
  const activeSyncRoute = active.syncRoute;

  /** 记下本轮选中的会话：下一轮刷新失败时用它沿用。 */
  useEffect(() => {
    lastActiveIdRef.current = activeId;
  });

  /** 回落结果同步回路由：会话真的消失了，路由得跟着走。 */
  useEffect(() => {
    if (!activeSyncRoute || activeId === activeSessionId) {
      return;
    }
    onActiveSessionChange(activeId);
  }, [activeSyncRoute, activeId, activeSessionId, onActiveSessionChange]);

  /**
   * 焦点回填的结论。
   *
   * 判定当下的焦点位置是**活读** `document.activeElement`（口径见
   * `src/lib/terminal-focus.ts`）：终端实例的宿主被摘出 DOM 时（切到
   * Obsidian tab 再回来、面板卸载——普通切标签只 `display:none`，不摘 DOM），
   * 浏览器把焦点复位到 body 且不派发 `focusin`——只靠事件跟踪记下来的标志
   * 会永远停在 true，门控退化成「永远回填」。
   *
   * 活读发生在渲染期：此刻旧终端还在 DOM 里，焦点宿主仍连着文档，
   * 读到的就是「切换之前焦点在哪」。只在激活会话真的变了的那一轮写。
   */
  if (activeId !== lastActiveIdRef.current) {
    focusInsideAtSwitchRef.current = focusInsideTerminalSurface(
      document.activeElement,
      focusHostRef.current,
    );
  }

  /**
   * 激活判定：这一轮要不要给新激活的会话发一次焦点回填请求。
   *
   * 口径在 `src/lib/terminal-focus.ts`（纯函数）：有操作意图（用户刚点了标签 /
   * 点了终端表面 / 新建了会话）或判定当下焦点就在终端表面内 ⇒ 回填；
   * 焦点在别处（抽屉输入框等）且没有意图 ⇒ 不回填（绝不抢别处的焦点）。
   *
   * 回填以**请求序号**的形式发给那个会话（`focusRequests`）：终端实例常驻，
   * 「把焦点还给这个终端」是一次请求，不是一次挂载。
   */
  useEffect(() => {
    if (!activeId) {
      focusIntentRef.current = false;
      return;
    }
    const shouldFocus = resolveTerminalFocus({
      intent: focusIntentRef.current,
      focusInsideTerminal: focusInsideAtSwitchRef.current,
    });
    // 意图只对下一次激活生效（消费掉）。
    focusIntentRef.current = false;
    if (!shouldFocus) {
      return;
    }
    setFocusRequests((previous) => ({
      ...previous,
      [activeId]: (previous[activeId] ?? 0) + 1,
    }));
  }, [activeId]);

  /** 当前标签的连接状态：没有记录时按「连接中」算。 */
  const activeState = activeId ? sessionStates[activeId] : undefined;
  const activeStatus: TerminalStatus = activeState?.status ?? 'connecting';
  const activeSessionTab = tabs.find((tab) => tab.id === activeId) ?? null;
  const mobileTerminalVisible = !mobile || mobileView === 'terminal';
  const [mobileVaultRootSet, setMobileVaultRootSet] = useState(
    () => readStoredVaultRoot(sandboxName) !== null,
  );
  useEffect(() => {
    if (!mobile) {
      return undefined;
    }
    setMobileVaultRootSet(readStoredVaultRoot(sandboxName) !== null);
    const handleVaultRootChange = (event: Event): void => {
      const sandbox = (event as CustomEvent<{ sandbox?: string }>).detail?.sandbox;
      if (sandbox === sandboxName) {
        setMobileVaultRootSet(readStoredVaultRoot(sandboxName) !== null);
      }
    };
    window.addEventListener('sandbox-console-obsidian-root-change', handleVaultRootChange);
    return () => window.removeEventListener('sandbox-console-obsidian-root-change', handleVaultRootChange);
  }, [mobile, sandboxName]);

  /**
   * 终端视图上报状态：存进会话状态表，并把需要告知用户的终态弹成 toast。
   *
   * 同一会话的同一条提示不重复弹（服务端可能反复推同一个 error 帧）；
   * 连接恢复后清掉记录，下一轮失败能重新提示。
   */
  const handleStateChange = useCallback(
    (sessionId: string, state: TerminalState) => {
      setSessionStates((previous) => ({ ...previous, [sessionId]: state }));
      const feedback = feedbackForState(state);
      if (!feedback) {
        // 连接恢复：清掉这个会话的「已提示过」记录，下一轮失败能重新提示。
        if (state.status === 'connected') {
          clearFeedback(warnedRef.current, sessionId);
        }
        return;
      }
      if (!claimFeedback(warnedRef.current, sessionId, feedbackKey(state))) {
        // 同一会话的同一条提示已经弹过了：不重复弹。
        return;
      }
      show(feedback.kind, feedback.text, { source: 'terminal-status' });
    },
    [show],
  );

  const createTerminal = useCallback(async () => {
    setBusy(true);
    try {
      const session = await api.createTerminalSession(sandboxName, 80, 24);
      const failure = await refresh();
      if (failure) {
        show('error', failure, { source: 'terminal-sessions' });
      }
      // 新会话直接选中：路由带上会话标识，刷新页面也能回到这个终端。
      // 新建会话是明确的用户操作意图：新终端挂载（或切回可见）后要把焦点
      // 还给用户（否则新终端成了看得见、敲不进 pty 的「空心光标」）。
      focusIntentRef.current = true;
      // 新建会话必然落在终端 tab 上（Obsidian tab 与终端会话无关）。
      setActiveTabKind('terminal');
      setMobilePickerOpen(false);
      onActiveSessionChange(session.session_id);
    } catch (exc) {
      show('error', exc instanceof Error ? exc.message : '新建终端会话失败', {
        source: 'terminal-sessions',
      });
    } finally {
      setBusy(false);
    }
  }, [sandboxName, refresh, onActiveSessionChange, show]);

  /**
   * 点标签尾的 ×：先算清楚这个会话是不是还在跑（决定确认弹窗的文案），
   * 再弹确认。运行中的会话关掉会终止容器内的现场，不能一点就删。
   */
  const requestClose = useCallback(
    (sessionId: string) => {
      const record = records.find((item) => item.session_id === sessionId);
      const recordRunning = record?.state === SESSION_STATE_RUNNING;
      // 保守口径：标签状态与后端记录任一 running 即按运行中处理。
      const tabRunning = tabSaysRunning(sessionStates[sessionId]?.status);
      setClosing({ sessionId, running: recordRunning || tabRunning });
    },
    [records, sessionStates],
  );

  /** 确认关闭：后端先关掉再删记录，成功后标签消失。 */
  const confirmClose = useCallback(async () => {
    if (!closing) {
      return;
    }
    const sessionId = closing.sessionId;
    setClosingBusy(true);
    try {
      const result = await api.deleteTerminalSession(sessionId);
      // 会话**真的被关掉了** ⇒ 这条会话的 pwd 缓存作废（纯前端内存缓存，
      // 只增不减会一直占着旧会话的目录）。
      clearSessionPwd(sessionId);
      setClosing(null);
      // 标签立刻消失：记录已经被删掉了，列表刷新失败也不能让标签留着。
      setSessionTable((previous) => ({
        sandboxName: previous.sandboxName,
        records: previous.records.filter((item) => item.session_id !== sessionId),
      }));
      setSessionStates((previous) => {
        const next = { ...previous };
        delete next[sessionId];
        return next;
      });
      const notes: string[] = [];
      if (!result.removed) {
        notes.push('记录已不存在（可能已被删除）');
      } else if (!result.closed) {
        notes.push('会话记录已删除，但关闭流程未走完（容器内可能仍有残留进程）');
      }
      // 删除本体已经成功：列表刷新失败单独提示，不覆盖成功语义
      const failure = await refresh();
      if (failure) {
        notes.push(`会话列表刷新失败：${failure}`);
      }
      if (notes.length > 0) {
        show('info', notes.join('；'), { source: 'terminal-sessions' });
      }
      if (activeId === sessionId) {
        const next = tabs.find((tab) => tab.id !== sessionId);
        onActiveSessionChange(next?.id ?? null);
      }
    } catch (exc) {
      show('error', exc instanceof Error ? exc.message : '删除终端会话失败', {
        source: 'terminal-sessions',
      });
    } finally {
      setClosingBusy(false);
    }
  }, [closing, refresh, activeId, tabs, onActiveSessionChange, show]);

  /** 手动重试：令牌自增，终端视图重建连接并把失败计数清零。 */
  const retryActive = useCallback(() => {
    if (!activeId) {
      return;
    }
    // 用户主动重试：清掉这个会话的「已提示过」记录，再失败时能重新提示。
    warnedRef.current.delete(activeId);
    setRetryTokens((previous) => ({
      ...previous,
      [activeId]: (previous[activeId] ?? 0) + 1,
    }));
  }, [activeId]);

  /**
   * 点标签：选会话 + 记一次焦点回填意图。
   *
   * 点标签后终端实例**不重建**（旧实例只是被 `display:none` 藏起来），
   * 但浏览器焦点会落到标签按钮上——这次意图就是告诉终端「切回来之后
   * 把焦点还给我」。
   */
  const selectSession = useCallback(
    (sessionId: string) => {
      focusIntentRef.current = true;
      // 点终端标签 = 切回终端 tab（从 Obsidian tab 回来时窗格随之恢复）。
      setActiveTabKind('terminal');
      onActiveSessionChange(sessionId);
    },
    [onActiveSessionChange],
  );

  /** 切 tab：Obsidian tab 与终端会话 tab 二选一（终端 tab 由点标签本身驱动）。 */
  const selectTabKind = useCallback((kind: WorkspaceTabKind) => {
    setActiveTabKind(kind);
  }, []);

  const navigateMobileView = useCallback(
    (view: WorkspaceView, sessionId: string | null = activeId) => {
      onMobileNavigate?.(view, sessionId);
    },
    [activeId, onMobileNavigate],
  );

  const navigateMobileObsidianView = useCallback(
    (view: import('./workbench/ObsidianWorkspace').ObsidianMobileView) => {
      navigateMobileView(view === 'preview' ? 'obsidian' : 'tree', null);
    },
    [navigateMobileView],
  );
  const selectMobileSession = useCallback(
    (sessionId: string) => {
      focusIntentRef.current = true;
      if (onMobileNavigate) {
        onMobileNavigate('terminal', sessionId);
      } else {
        onActiveSessionChange(sessionId);
      }
    },
    [onActiveSessionChange, onMobileNavigate],
  );

  const selectMobileObsidian = useCallback(() => {
    navigateMobileView('obsidian', null);
  }, [navigateMobileView]);

  /** 全屏开关：退出全屏就是再点同一个按钮（不绑 Esc / F11）。 */
  const toggleFullscreen = useCallback(() => {
    if (mobile) {
      return;
    }
    setFullscreen((previous) => !previous);
  }, [mobile]);

  /* ---------------------------------------------------------- 分屏与窗格 */

  /** 窗格宽度的最新值：跟随 state，供按下分隔条时读取。 */
  useEffect(() => {
    paneWidthRef.current = paneWidth;
  }, [paneWidth]);

  /**
   * 文件窗格出不出现在分屏里。
   *
   * 口径（PRD FP-04）：窗格是**终端 tab 的伴生物**——只在「存在终端会话」
   * **且**「激活的是终端 tab」时存在；关掉全部会话 ⇒ 窗格整体消失。
   */
  const paneVisible =
    !mobile &&
    shouldShowFilePane({
      tabKind: activeTabKind,
      hasActiveSession: activeId !== null,
    });

  /** 分隔条按下：记下起点（指针横坐标 + 当前窗格宽度）。 */
  const handleSplitPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: paneWidthRef.current,
    };
    // 指针捕获：拖出分隔条也不丢事件。环境不支持时跳过（不影响其余逻辑）。
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  }, []);

  /** 拖拽中：按指针位置算新宽度（钳位口径在 `filePaneWidthFromDrag` 里）。 */
  const handleSplitPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    const container = splitRef.current;
    if (!container) {
      return;
    }
    setPaneWidth(
      filePaneWidthFromDrag({
        startWidth: drag.startWidth,
        startX: drag.startX,
        pointerX: event.clientX,
        containerWidth: container.getBoundingClientRect().width,
        minTerminalWidth: FILE_PANE_MIN_TERMINAL_WIDTH_PX,
      }),
    );
  }, []);

  /** 松手（或指针捕获丢失）：拖拽收口。 */
  const handleSplitPointerUp = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
    }
    if (
      typeof event.currentTarget.hasPointerCapture === 'function' &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  /** 按方向键调宽（每次 16px）：分隔条能用键盘操作。 */
  const handleSplitKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
      return;
    }
    event.preventDefault();
    const container = splitRef.current;
    setPaneWidth((current) =>
      clampFilePaneWidth(current + (event.key === 'ArrowLeft' ? 16 : -16), {
        containerWidth: container ? container.getBoundingClientRect().width : null,
        minTerminalWidth: FILE_PANE_MIN_TERMINAL_WIDTH_PX,
      }),
    );
  }, []);

  /**
   * 分隔条的可调上限（`aria-valuemax`）。
   *
   * 直接问钳位函数「这个容器宽下最大能到多少」（传一个足够大的期望值，
   * 返回值就是上限）：`min(720, 容器宽 − 终端最小宽)`；容器宽拿不到时是 720。
   * 量容器宽是渲染期活读，拖动 / 键盘调宽导致的重渲染会带上当时的容器宽；
   * **不挂 ResizeObserver**（窄窗口适配是本轮非目标，见 PRD）。
   */
  const paneMaxWidth = clampFilePaneWidth(Number.MAX_SAFE_INTEGER, {
    containerWidth: splitRef.current?.getBoundingClientRect().width ?? null,
    minTerminalWidth: FILE_PANE_MIN_TERMINAL_WIDTH_PX,
  });

  const statusLabel = activeId ? STATUS_LABEL[activeStatus] : '未打开终端';

  return (
    <section
      className={
        fullscreen
          ? // 全屏：覆盖整页。**必须保留 flex 列布局**（面板内部是 flex 列：
            // 终端表面靠 flex-1 撑满剩余高度；少了它终端会缩成一小块）。
            'fixed inset-0 z-40 flex min-h-0 min-w-0 flex-col overflow-hidden bg-background'
          : 'relative flex min-h-0 min-w-0 flex-1 flex-col'
      }
      data-testid="page-sandbox-detail-terminal-panel"
    >
      {mobile ? (
        <MobileWorkspaceTabs
          view={mobileView}
          activeSession={activeSessionTab}
          vaultRootSet={mobileVaultRootSet}
          onMainView={() => navigateMobileView(mobileView === 'obsidian' || mobileView === 'tree' ? 'obsidian' : 'terminal')}
          onSecondaryView={() => navigateMobileView(mobileView === 'obsidian' || mobileView === 'tree' ? 'tree' : 'files')}
          onOpenPicker={() => setMobilePickerOpen(true)}
        />
      ) : (
        <TerminalTabs
          tabs={tabs}
          activeId={activeId}
          statusLabel={statusLabel}
          busy={busy}
          sandboxRunning={sandboxRunning}
          fullscreen={fullscreen}
          activeTabKind={activeTabKind}
          onSelect={selectSession}
          onClose={requestClose}
          onNew={() => void createTerminal()}
          onSelectTabKind={selectTabKind}
          onToggleFullscreen={toggleFullscreen}
        />
      )}

      {/*
        内容区（**tabs 条下方**）：

        - 终端 tab：三段式——左终端面板 + 中可拖拽分隔条 + 右文件窗格；
        - Obsidian tab：全宽双栏（左 vault 树 + 右预览区）。

        两种内容**二选一渲染**：激活 Obsidian tab 时终端分屏整体不出现
        （窗格与分隔条随之消失，`shouldShowFilePane` 已在条件里算上 tab 维度）。
        全屏时这一整块被 `fixed` 覆盖（Obsidian 双栏也在全屏层内）。
      */}
      <div
        className={cn(
          'relative flex min-h-0 min-w-0 flex-1 flex-col',
          mobile
            ? 'max-desktop:gap-0 max-desktop:p-0 max-desktop:m-0'
            : fullscreen
              ? 'gap-0 p-0'
              : 'gap-3 p-4',
        )}
      >
      <div
        className={cn(
          'pointer-events-none absolute z-10 flex min-h-0',
          mobile ? 'max-desktop:inset-0' : fullscreen ? 'inset-0' : 'inset-y-4 left-4',
          activeId && ((!mobile && activeTabKind === 'terminal') || mobileTerminalVisible) && 'pointer-events-auto',
          ((!mobile && activeTabKind !== 'terminal') || (mobile && !mobileTerminalVisible)) && 'hidden',
        )}
        style={{
          // 普通桌面内容区有 16px 内缩；折叠态绝对层要把它算进 right，避免覆盖竖条。
          right: paneVisible
            ? `${(paneCollapsed ? FILE_PANE_COLLAPSED_WIDTH_PX + (fullscreen ? 0 : 16) : paneWidth) + (paneCollapsed || fullscreen ? 0 : 12)}px`
            : mobile || fullscreen
              ? '0'
              : '1rem',
        }}
      >
        {activeId && (
          <TerminalStack
            ref={terminalStackRef}
            sessionIds={tabs.map((tab) => tab.id)}
            activeId={activeId}
            retryTokens={retryTokens}
            focusRequests={focusRequests}
            terminalPreferences={terminalPreferences}
            mobile={mobile}
            fullscreen={fullscreen}
            flushRight={!mobile && !fullscreen && paneVisible && paneCollapsed}
            visible={mobile || activeTabKind === 'terminal'}
            workspaceVisible={mobileTerminalVisible}
            onStateChange={handleStateChange}
          />
        )}
      </div>
        {!mobile && activeTabKind === 'obsidian' && (
          <RetryableLazy
            key={sandboxName}
            load={LazyObsidianWorkspace}
            fallback={<ObsidianLoadingFallback />}
            props={{
              sandbox: sandboxName,
              workdir: sandboxWorkdir ?? '',
            }}
          />
        )}
        {mobile && (mobileView === 'obsidian' || mobileView === 'tree') && (
          <div className="flex min-h-0 min-w-0 flex-1" data-testid="page-mobile-obsidian-view">
            <RetryableLazy
              key={sandboxName}
              load={LazyObsidianWorkspace}
              fallback={<ObsidianLoadingFallback mobile={mobile} />}
              props={{
                sandbox: sandboxName,
                workdir: sandboxWorkdir ?? '',
                mobile: true,
                mobileView: mobileView === 'tree' ? 'tree' : 'preview',
                onMobileViewChange: navigateMobileObsidianView,
              }}
            />
          </div>
        )}
        {mobile && mobileView === 'files' && (
          <MobileFileBrowserView
            sandbox={sandboxName}
            sessionId={activeId}
            workdir={sandboxWorkdir ?? ''}
            desktop={desktop}
          />
        )}
        {((!mobile && activeTabKind === 'terminal') || (mobile && mobileView === 'terminal')) && (
          <div
            className={cn(
              'flex min-h-0 min-w-0 flex-1 flex-col',
              fullscreen ? 'gap-0' : mobile ? 'max-desktop:gap-0' : 'gap-3',
            )}
          >
            <>
            {activeId && activeStatus === 'failed' && (
              <div>
                <button
                  type="button"
                  onClick={retryActive}
                  data-testid="page-sandbox-detail-terminal-retry-button"
                  className="inline-flex h-7 items-center justify-center rounded-lg border border-border bg-card px-2.5 text-[12.5px] text-foreground transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  重试连接
                </button>
              </div>
            )}

            <div
              ref={splitRef}
              className="flex min-h-0 min-w-0 flex-1"
              data-testid="page-terminal-split"
            >
              {/*
                左：终端面板。**最小宽度钳位**（`minWidth`）——拖分隔条时
                终端不会被压没（钳位口径在 `src/lib/file-pane.ts`）。

                `paneCollapsed` 通过 `flushRight` 显式传到 TerminalStack / TerminalView，
                只让桌面非全屏且折叠窗格时的终端表面收成右直角。
              */}
              <div
                className="flex min-h-0 min-w-0 flex-1 flex-col"
                style={{ minWidth: FILE_PANE_MIN_TERMINAL_WIDTH_PX }}
                data-testid="page-terminal-split-terminal"
              >
                  {activeId ? null : (

                  /*
                    没有会话：内容区空态（标题「没有终端会话」+ 新建会话入口）。
                    窗格此时**整体不出现**（它是终端会话的伴生物）；激活
                    Obsidian tab 时整个分屏都不渲染，空态自然也不出现。
                  */
                  <div
                    className="flex h-full min-h-0 items-center justify-center rounded-xl border border-border bg-terminal-bg p-3 max-desktop:rounded-none max-desktop:border-0 max-desktop:p-0"
                    data-testid="page-sandbox-detail-terminal-placeholder"
                  >
                    <div className="flex flex-col items-center gap-3">
                      <span
                        className="text-[13px] text-terminal-fg/80"
                        data-testid="page-sandbox-detail-terminal-empty-title"
                      >
                        没有终端会话
                      </span>
                      <button
                        type="button"
                        onClick={() => void createTerminal()}
                        disabled={busy || !sandboxRunning}
                        title={sandboxRunning ? '新建终端会话' : '沙箱未运行，无法新建终端会话'}
                        data-testid="page-sandbox-detail-terminal-empty-create-button"
                        className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-[13px] text-foreground transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
                      >
                        {busy ? (
                          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Plus className="size-4" aria-hidden="true" />
                        )}
                        新建会话
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/*
                中：接缝上的**骑缝拖拽把手**（共用组件 `SplitHandle`，与 Obsidian
                双栏的分隔线同一视觉）。

                复验修复轮·第二批 #2 / #6：把手从「hover 显形」改为**固定常显
                区域**（把手带 `bg-muted` 与抓握图标静置就可见，交互提示更清楚），
                本体与 hover 高亮都**去圆角**（直角，与周围直角环境一致）；仍骑在
                接缝上（审查收敛后 `-mx-1.5 w-3`、每侧压入 6px，不占布局宽度；
                从每侧 8px 收窄——终端右缘字符遮挡减半，但仍可能压到边缘字符列，
                属骑缝设计的固有代价，请真机定夺），role / aria / 指针拖拽 /
                键盘调宽语义零改动。
                折叠态不出把手（竖条上只有展开按钮，没有可拖的东西）。
              */}
              {paneVisible && !paneCollapsed && (
                <SplitHandle
                  label="调整文件窗格宽度"
                  min={FILE_PANE_MIN_WIDTH_PX}
                  max={paneMaxWidth}
                  value={paneWidth}
                  testId="page-terminal-split-handle"
                  onPointerDown={handleSplitPointerDown}
                  onPointerMove={handleSplitPointerMove}
                  onPointerUp={handleSplitPointerUp}
                  onPointerCancel={handleSplitPointerUp}
                  onKeyDown={handleSplitKeyDown}
                />
              )}

              {/*
                右：文件窗格（默认 340px；折叠态是右缘 36px 纯图标竖条）。
                宽度由分隔条拖拽决定，**不入存储**（折叠态才持久）。
              */}
              {paneVisible && (
                <div
                  className={cn(
                    'flex-none',
                    fullscreen &&
                      '[&_[data-testid=page-file-pane-content]]:rounded-none [&_[data-testid=page-file-pane-collapsed]]:rounded-none',
                  )}
                  style={{
                    width: paneCollapsed ? FILE_PANE_COLLAPSED_WIDTH_PX : paneWidth,
                  }}
                  data-testid="page-file-pane"
                >
                  {/*
                    按「沙箱:会话」强制重挂载：path / entries / 定位标记都是
                    组件内部状态，换会话或换沙箱时必须归零——否则同起点
                    （都兜底 `/`）时 applyPath 走同路径分支不清 entries，旧会话 /
                    旧沙箱的行会一直挂到新查询返回，期间点行还会把旧路径发给新
                    沙箱。折叠态与窗格宽度在父组件持有，不受重挂载影响。
                  */}
                  <RetryableLazy
                    key={`${sandboxName}:${activeId ?? 'none'}`}
                    load={LazyFileBrowserPanel}
                    fallback={<FileBrowserLoadingFallback fullscreen={fullscreen} />}
                    props={{
                      sandbox: sandboxName,
                      sessionId: activeId,
                      workdir: sandboxWorkdir ?? '',
                      collapsed: paneCollapsed,
                      onToggleCollapsed: togglePaneCollapsed,
                      desktop,
                    }}
                  />
                </div>
              )}
            </div>
          </>
          </div>
        )}
      </div>
      {voicePreferences && onVoicePreferencesChange && voiceTarget?.kind !== 'disabled' && (
        <VoiceOverlay
          preferences={voicePreferences}
          sessionId={activeId}
          sandboxName={sandboxName}
          mobile={mobile}
          workspaceVisible={mobileTerminalVisible}
          terminalStackRef={terminalStackRef}
          onPreferencesChange={onVoicePreferencesChange}
        />
      )}
      <MobileWorkspaceTabPicker
        open={mobile && mobilePickerOpen}
        view={mobileView}
        activeSessionId={activeId}
        tabs={tabs}
        busy={busy}
        sandboxRunning={sandboxRunning}
        onOpenChange={setMobilePickerOpen}
        onSelectSession={selectMobileSession}
        onSelectObsidian={selectMobileObsidian}
        onCloseSession={requestClose}
        onNewSession={() => void createTerminal()}
      />
      <CloseSessionDialog
        open={closing !== null}
        running={closing?.running ?? false}
        busy={closingBusy}
        onConfirm={() => void confirmClose()}
        onCancel={() => setClosing(null)}
      />
    </section>
  );
}
