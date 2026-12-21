import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { api } from '../../api/client';
import type { ProxyRestartResult, ProxyStatus } from '../../api/types';
import { formatBytes, formatTimestamp } from '../../lib/format';
import {
  defaultBackendBaseUrl,
  isDesktopRuntime,
  normalizeBaseUrl,
  reloadDesktopDocument,
  syncDesktopBackend,
  validateBaseUrl,
  type ConnectionConfig,
} from '../../lib/connection';
import { DESKTOP_RELEASES_URL } from '../../lib/desktop-releases';
import { restartForwardListeners } from '../../lib/desktop-forward';
import { verifyVoiceCredentials, VoiceApiError, VoiceUnavailableError } from '../../api/voice';
import { useVoiceTarget } from '../../hooks/useVoiceTarget';
import {
  normalizeVoiceAccountId,
  normalizeVoiceCredential,
  readVoicePreferences,
  validateVoiceCredentialFormat,
  writeVoicePreferences,
  type VoicePreferences,
} from '../../lib/voice-preferences';
import type { TerminalPreferences } from '../../lib/terminal-preferences';
import {
  evaluateCompatibility,
  formatVersionInfo,
  lastKnownServerVersionInfo,
  readClientVersionInfo,
  readServerVersionInfo,
  subscribeServerVersionInfo,
  SUPPORTED_API_VERSIONS,
  type ServerVersionInfo,
} from '../../lib/version';
import {
  describeCaOutcome,
  describeCertificate,
  describeContainerState,
  describeHealth,
  describeRestartOutcome,
  describeTcp,
} from '../../lib/proxy';
import { useToast } from '../Toast';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import { Tabs, TabsList, TabsPanel, TabsTab } from '../ui/tabs';
import { CacheImagesTable } from './CacheImagesTable';
import { TemplateManager } from './TemplateManager';

/** 重启期间的提示文案：代理不可达时依赖镜像拉取失败是预期行为，不做降级。 */
const RESTARTING_NOTICE = '代理正在重启，重启期间依赖镜像拉取会失败，属预期行为。';

/**
 * 重启已开启的本机监听，收集失败原因。
 *
 * **逐条独立**：一条失败不影响其它条，也不中断后面的保存流程。
 * 失败原因逐条返回（由调用方逐条弹提示）。
 */
async function collectListenerRestartFailures(config: ConnectionConfig): Promise<string[]> {
  const failures: string[] = [];
  try {
    const restarts = await restartForwardListeners(config);
    for (const item of restarts) {
      if (!item.ok) {
        failures.push(`本机监听重启失败：${item.message ?? '未知原因'}`);
      }
    }
  } catch (exc) {
    failures.push(`本机监听重启失败：${exc instanceof Error ? exc.message : String(exc)}`);
  }
  return failures;
}

/** 详情里的一行：左标签右值。 */
function Field({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[11.5px] text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-[13px] break-all" data-testid={testId}>
        {value}
      </div>
    </div>
  );
}

/**
 * 设置业务内容：桌面使用四个 keepMounted tab，手机使用四区块垂直堆叠。
 *
 * - **代理** tab：代理设置（状态展示 + 刷新状态 + 重启 + CA 重装结果）+ 缓存
 *   镜像清单（只读表格，打开加载 + 手动刷新，零轮询）。顶部的代理设置区
 *   **有界且自己滚**（重启结果很长时滚这一块，不裁掉），清单表格撑满剩余
 *   高度、内容超出时表格内部滚（表头吸顶）。
 * - **模板** tab：启动模板管理区（列表 / 行内重命名 / 删除）。
 * - **通用设置** tab：终端交互开关 + 连接配置（后端地址 + 访问令牌 + 测试连接 + 保存配置）。
 *
 * 面板一律 `keepMounted`（隐藏的 tab 不卸载）：打开抽屉即全量加载，清单与
 * 模板列表都是打开抽屉那一次拉，不靠切 tab 触发。
 *
 * 「刷新状态」与「重启代理」两个按钮**在代理 tab 里**（状态字段区之后），不再挂在
 * 整个抽屉的全局页脚：抽屉页脚只放跟整张抽屉相关的动作，这两个按钮只管代理，
 * 放在代理设置区里更挨着它管的东西（抽屉因此没有页脚）。
 *
 * 定位标识除已退役的三个（顶部摘要、CA 可取回、状态明细）外全部保留。
 */
export interface SettingsContentProps {
  layout: 'tabs' | 'stacked';
  open: boolean;
  /** 当前连接配置。 */
  connection: ConnectionConfig;
  /** 改连接配置（落盘 + 桌面侧同步动态 CSP）。 */
  onConnectionChange: (next: ConnectionConfig) => void;
  /** 当前终端交互偏好，由工作台持有唯一状态源。 */
  terminalPreferences: TerminalPreferences;
  /** 以完整对象上提终端交互偏好变化。 */
  onTerminalPreferencesChange: (next: TerminalPreferences) => void;
}

export function SettingsContent({
  layout,
  open,
  connection,
  onConnectionChange,
  terminalPreferences,
  onTerminalPreferencesChange,
}: SettingsContentProps) {
  const { show } = useToast();
  const [status, setStatus] = useState<ProxyStatus | null>(null);
  const [restart, setRestart] = useState<ProxyRestartResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [restarting, setRestarting] = useState(false);

  /* ------------------------------------------------------- 连接配置（通用设置 tab） */

  /** 连接配置的草稿值：没保存前不动生效中的配置。 */
  // 基址恒非空：配置里是空串（存量数据）时归一为默认地址（归一规则只有
  // `normalizeBaseUrl` 这一处，草稿初值与 `DEFAULT_CONNECTION_CONFIG` 一致）。
  const [baseUrl, setBaseUrl] = useState(normalizeBaseUrl(connection.backendBaseUrl));
  const [token, setToken] = useState(connection.token);
  /** 连接配置的本地校验红字（就地展示，不走 toast）。 */
  const [connectionError, setConnectionError] = useState('');
  /** 「测试连接」进行中。 */
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  /**
   * 服务端版本信息（最近一次拿到的；还没拿到时为 null）。
   *
   * 连接区的版本展示读它：客户端版本是构建期注入的（恒有），服务端版本与
   * 接口版本靠健康检查拿——**拿不到就降级展示**（未获取 / 未知），不报错。
   *
   * 来源两处：「测试连接」的当场结果（优先）与工作台健康轮询的进程内缓存
   * （打开设置时就能看到当前后端的版本）。
   */
  const [testedServerVersion, setTestedServerVersion] = useState<{
    backendBaseUrl: string;
    info: ServerVersionInfo;
  } | null>(null);

  /**
   * 工作台健康轮询拿到的服务端版本信息（按后端基址区分）。
   *
   * 订阅它：轮询拿到新版本时，版本展示跟着更新（不必重开设置）。切换后端后，
   * 旧基址对应的缓存不会出现在当前连接区。
   */
  const polledServerVersion = useSyncExternalStore(
    subscribeServerVersionInfo,
    () => lastKnownServerVersionInfo(normalizeBaseUrl(baseUrl)),
    () => lastKnownServerVersionInfo(normalizeBaseUrl(baseUrl)),
  );
  const [voicePreferences, setVoicePreferences] = useState<VoicePreferences>(() =>
    readVoicePreferences(),
  );
  const voicePreferencesRef = useRef(voicePreferences);
  const [voiceTokenVisible, setVoiceTokenVisible] = useState(false);
  const [voiceTesting, setVoiceTesting] = useState(false);
  const voiceTestRequestRef = useRef(0);
  /**
   * 当前生效连接配置下的**语音目标**。
   *
   * 停用时（自托管且手动切到了别的后端 / 明文 HTTP 无麦克风能力）界面**明确
   * 给出原因**，并且不发起任何请求（语音密钥不会发出去）。
   */
  const voiceTarget = useVoiceTarget(connection);
  const voiceDisabledReason = voiceTarget.kind === 'disabled' ? voiceTarget.reason : null;
  /** 桌面形态（只有桌面壳里才需要走 CSP 同步那一步）。 */
  const desktop = useMemo(() => isDesktopRuntime(), []);

  /**
   * 接口版本那一行的文案（兼容结论就在这里）。
   *
   * **兼容按接口版本判**：对得上写「兼容」，对不上写「不兼容」并报出客户端
   * 支持的版本；服务端没给接口版本写「未知」（信息缺失降级展示，不报错）。
   */
  const currentServerVersion = useMemo(() => {
    const backendBaseUrl = normalizeBaseUrl(baseUrl);
    if (testedServerVersion?.backendBaseUrl === backendBaseUrl) {
      return testedServerVersion.info;
    }
    return polledServerVersion;
  }, [baseUrl, polledServerVersion, testedServerVersion]);

  const apiVersionLabel = useMemo(() => {
    const server = currentServerVersion;
    if (!server) {
      return '未获取';
    }
    const compatibility = evaluateCompatibility(server);
    if (compatibility.state === 'compatible') {
      return `${compatibility.apiVersion}（兼容）`;
    }
    if (compatibility.state === 'incompatible') {
      return `${compatibility.apiVersion}（不兼容，客户端支持 ${SUPPORTED_API_VERSIONS.join('、')}）`;
    }
    return '未知（服务端未提供）';
  }, [currentServerVersion]);

  /** 服务端版本那一行的文案（拿不到就写「未获取」，不编内容）。 */
  const serverVersionLabel = useMemo(() => {
    return currentServerVersion ? formatVersionInfo(currentServerVersion) : '未获取';
  }, [currentServerVersion]);

  const updateVoicePreferences = useCallback((patch: Partial<VoicePreferences>) => {
    const next = {
      ...voicePreferencesRef.current,
      ...patch,
    };
    const normalized = {
      ...next,
      accountId: normalizeVoiceAccountId(next.accountId),
      token: normalizeVoiceCredential(next.token),
    };
    voicePreferencesRef.current = normalized;
    writeVoicePreferences(normalized);
    setVoicePreferences(normalized);
  }, []);

  const invalidateVoiceTest = useCallback(
    (patch: Partial<VoicePreferences>) => {
      voiceTestRequestRef.current += 1;
      setVoiceTesting(false);
      updateVoicePreferences({ ...patch, enabled: false, lastTestPassed: false });
    },
    [updateVoicePreferences],
  );

  const testVoiceCredentials = useCallback(async () => {
    if (voiceDisabledReason) {
      show('error', voiceDisabledReason, { source: 'voice-settings' });
      return;
    }
    const validation = validateVoiceCredentialFormat(
      voicePreferencesRef.current.accountId,
      voicePreferencesRef.current.token,
    );
    if (!validation.valid) {
      updateVoicePreferences({ enabled: false, lastTestPassed: false });
      show('error', validation.message, { source: 'voice-settings' });
      return;
    }
    const { accountId, token: voiceToken } = validation;
    updateVoicePreferences({ accountId, token: voiceToken });
    const requestId = voiceTestRequestRef.current + 1;
    voiceTestRequestRef.current = requestId;
    setVoiceTesting(true);
    try {
      await verifyVoiceCredentials({ accountId, token: voiceToken });
      if (requestId !== voiceTestRequestRef.current) {
        return;
      }
      updateVoicePreferences({ lastTestPassed: true, enabled: false });
      show('success', '语音密钥可用，现已可以开启语音输入。', { source: 'voice-settings' });
    } catch (error) {
      if (requestId !== voiceTestRequestRef.current) {
        return;
      }
      const message =
        error instanceof VoiceApiError || error instanceof VoiceUnavailableError
          ? error.message
          : '语音转写失败，请稍后重试；如问题持续，请检查你的 Cloudflare 账户。';
      updateVoicePreferences({ lastTestPassed: false, enabled: false });
      show('error', message, { source: 'voice-settings' });
    } finally {
      if (requestId === voiceTestRequestRef.current) {
        setVoiceTesting(false);
      }
    }
  }, [show, updateVoicePreferences, voiceDisabledReason]);

  // 打开抽屉时把草稿重置成生效中的配置（关闭期间改的草稿不粘到下一次）。
  useEffect(() => {
    if (!open) {
      return;
    }
    setBaseUrl(normalizeBaseUrl(connection.backendBaseUrl));
    setToken(connection.token);
    setConnectionError('');
    const storedVoicePreferences = readVoicePreferences();
    voicePreferencesRef.current = storedVoicePreferences;
    setVoicePreferences(storedVoicePreferences);
    setVoiceTokenVisible(false);
  }, [open, connection]);

  /** 校验草稿：返回空串表示合法。 */
  const validateDraft = useCallback((): string => {
    // 基址必填 + 形状合法（通用必填校验，网页形态与桌面形态一个口径）。
    const baseError = validateBaseUrl(baseUrl);
    if (baseError) {
      return baseError;
    }
    if (token.trim() === '') {
      return '请填写访问令牌';
    }
    return '';
  }, [baseUrl, token]);

  /** 草稿值 → 连接配置（基址恒非空：空值在配置层归一为默认地址）。 */
  const draftConfig = useCallback(
    (): ConnectionConfig => ({
      backendBaseUrl: baseUrl.trim(),
      token: token.trim(),
    }),
    [baseUrl, token],
  );

  /** 「测试连接」：拿草稿值打一次健康检查，结果按 toast 规范反馈。 */
  const testConnection = useCallback(async () => {
    const error = validateDraft();
    if (error) {
      setConnectionError(error);
      return;
    }
    setConnectionError('');
    setTesting(true);
    try {
      const health = await api.health(draftConfig());
      // 服务端版本与接口版本记下来（连接区的版本展示读它）。
      const server = readServerVersionInfo(health);
      setTestedServerVersion({ backendBaseUrl: normalizeBaseUrl(baseUrl), info: server });
      // 兼容按接口版本判：对不上时明确提示该升级哪一端（**不阻断**：配置照常可用）。
      const compatibility = evaluateCompatibility(server);
      if (compatibility.state === 'incompatible') {
        show('error', `已连接，但${compatibility.message}`, { source: 'connection' });
      } else if (compatibility.state === 'unknown') {
        show('info', `已连接，但${compatibility.message}`, { source: 'connection' });
      } else {
        show('success', '连接成功', { source: 'connection' });
      }
    } catch (exc) {
      show(
        'error',
        `连接失败：${exc instanceof Error ? exc.message : '无法连接后端服务'}`,
        { source: 'connection' },
      );
    } finally {
      setTesting(false);
    }
  }, [draftConfig, show, validateDraft]);

  /**
   * 「保存配置」：落盘（并同步桌面侧的动态 CSP）。
   *
   * 顺序是硬要求：**先落盘，再同步**——同步可能要重载主文档（桌面壳的主文档
   * CSP 里要带上后端主机），重载后配置得还在。
   *
   * 基址**恒非空**（决策 D）：留空由通用必填校验就地红字拦下（网页形态与桌面
   * 形态一个口径），不进保存流程。
   */
  const saveConnection = useCallback(async () => {
    if (savingRef.current) {
      return;
    }
    const error = validateDraft();
    if (error) {
      setConnectionError(error);
      return;
    }
    setConnectionError('');
    const next = draftConfig();
    savingRef.current = true;
    setSaving(true);
    try {
      onConnectionChange(next);
    // 桌面形态：**先把已开启的本机监听用新凭据重启一遍**（令牌与后端基址是
    // 开启监听那一刻的快照——不重启的话，旧监听仍拿着旧凭据，隧道会以
    // 1008（策略违规）收场）。逐条独立：一条失败不影响其它条。
    const failures = desktop ? await collectListenerRestartFailures(next) : [];
    if (desktop) {
      // 同步的基址恒为「非空且已归一」：用户可能填了漏 scheme 的 `10.0.0.5:8000`，
      // 原串送进 Rust 侧的 `Url::parse` 会解析失败 → CSP 静默拦死那台主机。
      const outcome = await syncDesktopBackend(normalizeBaseUrl(next.backendBaseUrl));
      if (outcome === 'needs-reload') {
        // 主文档重载由保存动作显式执行；同步查询不自行触发副作用。
        reloadDesktopDocument();
        return;
      }
    }
    show('success', '连接配置已保存', { source: 'connection' });
    // 失败提示**放在成功之后弹**：toast 同时只留最新一条，失败那条更该被看见。
    for (const message of failures) {
      show('error', message, { source: 'port-forward' });
    }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [desktop, draftConfig, onConnectionChange, show, validateDraft]);

  const load = useCallback(
    async (options?: { quiet?: boolean }) => {
      setLoading(true);
      try {
        setStatus(await api.proxyStatus());
      } catch (exc) {
        // 读取代理状态失败：弹失败 toast（抽屉里不再挂失败横幅）。
        // quiet 模式不弹：重启已经报过更具体的失败，不能被这条顶掉。
        if (!options?.quiet) {
          show('error', exc instanceof Error ? exc.message : '读取代理状态失败', {
            source: 'proxy-settings',
          });
        }
      } finally {
        setLoading(false);
      }
    },
    [show],
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    setRestart(null);
    void load();
  }, [open, load]);

  const restartProxy = useCallback(async () => {
    setRestarting(true);
    setRestart(null);
    // 重启进行中：弹 info toast（抽屉里不再挂蓝条）。
    // toast 5 秒后消失，重启还没完时按钮自身的「正在重启」加载态仍在。
    show('info', RESTARTING_NOTICE, { source: 'proxy-settings' });
    // 本轮是否已经报过失败：报过就不让后续的状态刷新失败再顶一条。
    let reportedFailure = false;
    try {
      const result = await api.restartProxy();
      setRestart(result);
      setStatus(result);
      // 重启结果：成功 / 失败都走 toast（抽屉里的明细面板照旧保留）。
      show(result.restarted ? 'success' : 'error', describeRestartOutcome(result), {
        source: 'proxy-settings',
      });
      reportedFailure = !result.restarted;
    } catch (exc) {
      // 重启代理失败：弹失败 toast。
      reportedFailure = true;
      show('error', exc instanceof Error ? exc.message : '重启代理失败', {
        source: 'proxy-settings',
      });
    } finally {
      setRestarting(false);
      // 重启后刷新一次状态：即使重启接口失败，状态页也拿到最新快照。
      // 刷新也失败时不再弹 toast：更具体的「重启代理失败」不能被它顶掉。
      void load({ quiet: reportedFailure });
    }
  }, [load, show]);

  const proxyPanel = (
    <>
          {/*
            代理设置顶部区（状态字段 + 按钮 + 重启结果）：**自己管滚动**。

            重启代理后这一块会长到约 480px；矮视口（≈600px 高 / 150% 缩放 /
            矮窗口）下它会把下方的清单挤出面板，而正文区是 overflow-hidden
            ——底下的重启结果被裁掉且够不着（旧版整体滚动没有此问题）。
            现在这一块**有界且自己滚**：内容再高也够得着，退化行为是
            「这个块自己滚」而不是「裁掉」。
          */}
          <section
            aria-label="代理设置"
            data-testid="page-settings-proxy-section"
            className="min-h-0 max-h-[70vh] shrink overflow-y-auto mb-4"
          >
            <h3 className="mb-2 text-[13px] font-semibold text-foreground">代理设置</h3>

            {loading && !status && (
              <p className="text-[12.5px] text-muted-foreground" data-testid="page-settings-loading">
                正在读取代理状态…
              </p>
            )}

            {status && (
              <div>
                <div className="grid grid-cols-2 gap-x-6 gap-y-3.5">
                  <Field
                    label="容器运行状态"
                    value={describeContainerState(status.container)}
                    testId="page-settings-container-running"
                  />
                  <Field label="健康状态" value={describeHealth(status.healthy)} testId="page-settings-healthy" />
                  <Field label="端口连通" value={describeTcp(status.tcp_ok)} testId="page-settings-tcp-ok" />
                  <Field
                    label="缓存目录占用"
                    value={formatBytes(status.cache_size_bytes)}
                    testId="page-settings-cache-size"
                  />
                  <Field
                    label="证书就绪状态"
                    value={describeCertificate(status.certificate_ready)}
                    testId="page-settings-certificate-ready"
                  />
                  <Field label="代理访问地址" value={status.proxy_url} testId="page-settings-proxy-url" />
                </div>
              </div>
            )}

            {/* 代理区的两个动作按钮：紧跟状态字段区，右对齐。 */}
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => void load()}
                disabled={loading || restarting}
                data-testid="page-settings-refresh-button"
                className="inline-flex h-8 items-center justify-center rounded-lg border border-border bg-background px-3 text-[13px] text-foreground transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
              >
                刷新状态
              </button>
              <button
                type="button"
                onClick={() => void restartProxy()}
                disabled={restarting}
                data-testid="page-settings-restart-button"
                className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-transparent bg-primary px-3 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-primary/80 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
              >
                {restarting ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                    正在重启
                  </>
                ) : (
                  '重启代理'
                )}
              </button>
            </div>

            {restart && (
              <div className="mt-5 border-t border-border pt-4" data-testid="page-settings-restart-result">
                <div className="grid grid-cols-2 gap-x-6 gap-y-3.5">
                  <Field
                    label="重启结果"
                    value={restart.restarted ? '已重启并恢复健康' : '重启未成功'}
                    testId="page-settings-restarted"
                  />
                  <Field label="结论" value={describeRestartOutcome(restart)} testId="page-settings-restart-message" />
                  <Field
                    label="CA 指纹是否变更"
                    value={restart.ca_changed ? '已变更' : '未变更'}
                    testId="page-settings-ca-changed"
                  />
                  <Field
                    label="合并证书链是否重装"
                    value={restart.ca_reinstalled ? '已重装' : '未重装'}
                    testId="page-settings-ca-reinstalled"
                  />
                  <Field label="CA 处理结论" value={describeCaOutcome(restart)} testId="page-settings-ca-conclusion" />
                  <Field
                    label="已重装用户"
                    value={restart.reinstalled_users.length > 0 ? restart.reinstalled_users.join('、') : '（无）'}
                    testId="page-settings-reinstalled-users"
                  />
                  <Field
                    label="重装失败用户"
                    value={restart.failed_users.length > 0 ? restart.failed_users.join('、') : '（无）'}
                    testId="page-settings-failed-users"
                  />
                </div>
                <p className="mt-3 text-[12px] text-muted-foreground">
                  代理状态采集时间：{formatTimestamp(new Date().toISOString())}
                </p>
              </div>
            )}
          </section>

          {/* 缓存镜像清单（打开加载 + 手动刷新，零轮询）：撑满剩余高度，表格内部滚。 */}
          <CacheImagesTable open={open} layout={layout} />
    </>
  );

  const templatesPanel = (
    <>
          <section aria-label="启动模板">
            <TemplateManager />
          </section>
    </>
  );

  const voicePanel = (
    <>
          <section aria-label="语音设置" data-testid="page-settings-voice-section">
            <h3 className="mb-2 text-[13px] font-semibold text-foreground">语音设置</h3>
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="settings-voice-account-id"
                  className="mb-1.5 block text-[12.5px] font-medium text-foreground"
                >
                  Account ID
                </label>
                <Input
                  id="settings-voice-account-id"
                  value={voicePreferences.accountId}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  onChange={(event) =>
                    invalidateVoiceTest({ accountId: normalizeVoiceAccountId(event.target.value) })
                  }
                  data-testid="page-settings-voice-account-id-input"
                />
              </div>
              <div>
                <label
                  htmlFor="settings-voice-token"
                  className="mb-1.5 block text-[12.5px] font-medium text-foreground"
                >
                  API Token
                </label>
                <div className="relative">
                  <Input
                    id="settings-voice-token"
                    type={voiceTokenVisible ? 'text' : 'password'}
                    value={voicePreferences.token}
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    className="pr-10"
                    onChange={(event) =>
                      invalidateVoiceTest({ token: normalizeVoiceCredential(event.target.value) })
                    }
                    data-testid="page-settings-voice-token-input"
                  />
                  <button
                    type="button"
                    aria-label={voiceTokenVisible ? '隐藏 API Token' : '显示 API Token'}
                    onClick={() => setVoiceTokenVisible((visible) => !visible)}
                    className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-desktop:size-8 max-desktop:p-0"
                    data-testid="page-settings-voice-token-visibility-button"
                  >
                    {voiceTokenVisible ? <EyeOff className="size-3.5" aria-hidden="true" /> : <Eye className="size-3.5" aria-hidden="true" />}
                  </button>
                </div>
              </div>
              <div>
                <label
                  htmlFor="settings-voice-language"
                  className="mb-1.5 block text-[12.5px] font-medium text-foreground"
                >
                  语言
                </label>
                <select
                  id="settings-voice-language"
                  value={voicePreferences.language}
                  onChange={(event) =>
                    invalidateVoiceTest({ language: event.target.value as VoicePreferences['language'] })
                  }
                  data-testid="page-settings-voice-language-select"
                  className="h-8 w-full rounded-lg border border-input bg-background px-2 text-[13px] text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  <option value="zh">中文 (zh)</option>
                  <option value="en">English (en)</option>
                  <option value="auto">自动检测</option>
                </select>
              </div>
            </div>
            <p className="mt-3 text-[12px] text-muted-foreground" data-testid="page-settings-voice-storage-warning">
              凭据会以明文存储在浏览器 localStorage 中，存在被同源脚本或共享设备读取的风险。建议只创建包含 Workers AI 权限的专用 Token。
            </p>
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => void testVoiceCredentials()}
                disabled={
                  voiceTesting ||
                  voiceDisabledReason !== null ||
                  !voicePreferences.accountId.trim() ||
                  !voicePreferences.token.trim()
                }
                data-testid="page-settings-voice-test-button"
                className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-3 text-[13px] text-foreground transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
              >
                {voiceTesting ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                    正在测试
                  </>
                ) : (
                  '测试密钥'
                )}
              </button>
            </div>
            {voiceDisabledReason && (
              <p className="mt-2 text-[12px] text-muted-foreground" data-testid="page-settings-voice-disabled-reason">
                {voiceDisabledReason}
              </p>
            )}
            <div className="mt-4 border-t border-border pt-3">
              <label className="flex min-h-10 items-center justify-between gap-4">
                <span className="text-[13px] text-foreground">语音输入</span>
                <Switch
                  checked={voicePreferences.enabled}
                  disabled={
                    !voicePreferences.lastTestPassed ||
                    !validateVoiceCredentialFormat(voicePreferences.accountId, voicePreferences.token).valid ||
                    voiceTesting ||
                    voiceDisabledReason !== null
                  }
                  onCheckedChange={(enabled) => updateVoicePreferences({ enabled })}
                  aria-label="语音输入"
                  data-testid="page-settings-voice-switch"
                />
              </label>
              {!voicePreferences.lastTestPassed && (
                <p className="mt-1 text-[12px] text-muted-foreground" data-testid="page-settings-voice-switch-reason">
                  请先测试密钥成功后再开启语音输入。
                </p>
              )}
            </div>
          </section>
    </>
  );

  const generalPanel = (
    <>
          <section aria-label="终端交互" data-testid="page-settings-terminal-interaction">
            <h3 className="mb-2 text-[13px] font-semibold text-foreground">终端交互</h3>
            <div className="divide-y divide-border">
              <label className="flex min-h-10 items-center justify-between gap-4 py-2">
                <span className="text-[13px] text-foreground">Shift+Enter 换行</span>
                <Switch
                  checked={terminalPreferences.shiftEnterEscape}
                  onCheckedChange={(enabled) =>
                    onTerminalPreferencesChange({
                      ...terminalPreferences,
                      shiftEnterEscape: enabled,
                    })
                  }
                  aria-label="Shift+Enter 换行"
                  data-testid="page-settings-terminal-shift-enter-switch"
                />
              </label>
              <label className="flex min-h-10 items-center justify-between gap-4 py-2">
                <span className="text-[13px] text-foreground">右键复制 / 粘贴</span>
                <Switch
                  checked={terminalPreferences.rightClickClipboard}
                  onCheckedChange={(enabled) =>
                    onTerminalPreferencesChange({
                      ...terminalPreferences,
                      rightClickClipboard: enabled,
                    })
                  }
                  aria-label="右键复制 / 粘贴"
                  data-testid="page-settings-terminal-right-click-switch"
                />
              </label>
            </div>
          </section>

          <section aria-label="连接配置" className="mt-6">
            <h3 className="mb-2 text-[13px] font-semibold text-foreground">连接配置</h3>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void saveConnection();
              }}
            >
              <div className="space-y-3">
              <div>
                <label
                  htmlFor="settings-connection-base-url"
                  className="mb-1.5 block text-[12.5px] font-medium text-foreground"
                >
                  后端地址
                </label>
                <Input
                  id="settings-connection-base-url"
                  value={baseUrl}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder={defaultBackendBaseUrl()}
                  onChange={(event) => setBaseUrl(event.target.value)}
                  data-testid="page-settings-connection-base-url-input"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-connection-token"
                  className="mb-1.5 block text-[12.5px] font-medium text-foreground"
                >
                  访问令牌
                </label>
                <Input
                  id="settings-connection-token"
                  type="password"
                  value={token}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="粘贴后端部署处的访问令牌"
                  onChange={(event) => setToken(event.target.value)}
                  data-testid="page-settings-connection-token-input"
                />
              </div>
            </div>

            {connectionError && (
              <p
                className="mt-3 text-[12.5px] text-destructive"
                role="alert"
                data-testid="page-settings-connection-error"
              >
                {connectionError}
              </p>
            )}

            {/*
              版本区（客户端与服务端）：跟着连接配置放在一块儿。

              客户端版本与构建短哈希是构建期注入的（恒有）；服务端版本、构建
              短哈希与接口版本靠健康检查拿——**拿不到就降级展示**（未获取 /
              未知），不报错。兼容按接口版本判，结论写在接口版本那一行。
            */}
            <div className="mt-4 border-t border-border pt-3" data-testid="page-settings-version">
              <div className="grid grid-cols-2 gap-x-6 gap-y-3.5">
                <Field
                  label="客户端版本"
                  value={formatVersionInfo(readClientVersionInfo())}
                  testId="page-settings-client-version"
                />
                <Field
                  label="服务端版本"
                  value={serverVersionLabel}
                  testId="page-settings-server-version"
                />
                <Field
                  label="接口版本"
                  value={apiVersionLabel}
                  testId="page-settings-api-version"
                />
              </div>
            </div>

              <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => void testConnection()}
                  disabled={testing || saving}
                  data-testid="page-settings-connection-test-button"
                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-3 text-[13px] text-foreground transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
                >
                  {testing ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                      正在测试
                    </>
                  ) : (
                    '测试连接'
                  )}
                </button>
                <button
                  type="submit"
                  disabled={testing || saving}
                  data-testid="page-settings-connection-save-button"
                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-transparent bg-primary px-3 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-primary/80 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
                >
                  保存配置
                </button>
                <a
                  href={DESKTOP_RELEASES_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="page-settings-connection-download-link"
                  className="inline-flex h-8 items-center justify-center rounded-lg px-3 text-[12.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  安装桌面端
                </a>
              </div>
            </form>
          </section>
    </>
  );

  return layout === 'tabs' ? (
    <Tabs defaultValue="general" className="flex min-h-0 flex-1 flex-col">
      <TabsList data-testid="page-settings-tabs">
        <TabsTab value="general" data-testid="page-settings-tab-general">
          通用设置
        </TabsTab>
        <TabsTab value="proxy" data-testid="page-settings-tab-proxy">
          代理
        </TabsTab>
        <TabsTab value="templates" data-testid="page-settings-tab-templates">
          模板
        </TabsTab>
        <TabsTab value="voice" data-testid="page-settings-tab-voice">
          语音
        </TabsTab>
      </TabsList>
      <TabsPanel value="proxy" keepMounted className="flex min-h-0 flex-1 flex-col">
        {proxyPanel}
      </TabsPanel>
      <TabsPanel value="templates" keepMounted className="min-h-0 flex-1 overflow-y-auto">
        {templatesPanel}
      </TabsPanel>
      <TabsPanel value="voice" keepMounted className="min-h-0 flex-1 overflow-y-auto">
        {voicePanel}
      </TabsPanel>
      <TabsPanel value="general" keepMounted className="min-h-0 flex-1 overflow-y-auto">
        {generalPanel}
      </TabsPanel>
    </Tabs>
  ) : (
    <div
      data-testid="page-settings-stacked-content"
      className="min-w-0 space-y-8 p-4 pb-8"
    >
      <section data-testid="page-settings-general-section" aria-label="通用设置">
        {generalPanel}
      </section>
      <section data-testid="page-settings-proxy-stack" aria-label="代理设置区">
        {proxyPanel}
      </section>
      <section data-testid="page-settings-templates-section" aria-label="启动模板区">
        {templatesPanel}
      </section>
      <section data-testid="page-settings-voice-stack" aria-label="语音设置区">
        {voicePanel}
      </section>
    </div>
  );
}
