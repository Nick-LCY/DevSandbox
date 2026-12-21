import { Loader2, Plug } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '../../api/client';
import type { HealthResponse } from '../../api/types';
import {
  clearPendingConnection,
  defaultBackendBaseUrl,
  describeHealthFailure,
  normalizeBaseUrl,
  readPendingConnection,
  reloadDesktopDocument,
  syncDesktopBackend,
  validateBaseUrl,
  writePendingConnection,
  type ConnectionConfig,
} from '../../lib/connection';
import { DESKTOP_RELEASES_URL } from '../../lib/desktop-releases';
import {
  evaluateCompatibility,
  readServerVersionInfo,
} from '../../lib/version';
import { useToast } from '../Toast';
import { Input } from '../ui/input';

interface ConnectionSetupProps {
  /** 当前已存的连接配置（引导面板拿它做初值）。 */
  config: ConnectionConfig;
  /**
   * 是否运行在桌面壳里。
   *
   * 只管**桌面运行时的那一套**（CSP 同步与待验证配置的体检流程）——配置层
   * **没有形态差异**：后端地址两种形态都能填，基址恒非空（默认值同款）。
   */
  desktop: boolean;
  /** 保存配置（保存后工作台才挂载）。 */
  onSave: (next: ConnectionConfig) => void;
}

/**
 * 未配置态的引导面板：后端地址 + 访问令牌 + 「保存并连接」。
 *
 * **这是页面状态，不是路由**：地址栏仍然是 `#/`，刷新页面回到这里。
 *
 * 配置口径（决策 D：**基址恒非空**）：
 * - 后端地址**默认值随形态而定**（`defaultBackendBaseUrl()`）：自托管是当前
 *   页面所属实例的 origin（首次连接只要粘令牌），官方网页 / 桌面壳是
 *   `http://127.0.0.1:8000`；允许编辑，**不允许置空**（网页形态与桌面形态
 *   一个口径）；
 * - 访问令牌必填（后端对全部 `/api` 生效，没有令牌就换不到数据）。
 *
 * 「保存并连接」的动作口径：**先体检再保存**——只有健康检查通过才保存配置、
 * 才挂载工作台；不通过就**就地红字**报错（区分「令牌无效」与「后端不可达」），
 * 配置不落盘、工作台不挂载。
 *
 * 桌面形态还有一步「先同步 CSP 再体检」：后端主机是运行期才知道的，桌面壳按它
 * 生成主文档的 `connect-src`；主文档的 CSP 变了就得重载主文档，重载后才谈得上
 * 跨主机的健康检查。草稿先落在「待验证配置」里，重载回来时用它体检——
 * 时序契约见 `apps/desktop/README.md` 的「CSP」一节。
 */
export function ConnectionSetup({ config, desktop, onSave }: ConnectionSetupProps) {
  const { show } = useToast();
  // 基址恒非空：配置里是空串（存量数据）时归一为默认地址（归一规则只有
  // `normalizeBaseUrl` 这一处，草稿初值与 `DEFAULT_CONNECTION_CONFIG` 一致）。
  const [baseUrl, setBaseUrl] = useState(normalizeBaseUrl(config.backendBaseUrl));
  const [token, setToken] = useState(config.token);
  /** 本地表单校验红字（就地展示，不走 toast）。 */
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const savingRef = useRef(false);
  /** 重载回来后的体检进行中。 */
  const [verifying, setVerifying] = useState(false);
  /** 体检只跑一次（挂载时那一轮）：避免依赖 effect 的依赖数组。 */
  const verifiedRef = useRef(false);

  /**
   * 体检通过后的反馈：连接成功 + 接口版本兼容结论。
   *
   * **兼容按接口版本判**（不按构建号或发布时间猜）：对不上时明确提示该升级
   * 哪一端，但**不阻断连接**——控制台照常可用，提示说清原因。
   * 服务端没给接口版本（历史后端）时给出兼容性未知的信息提示，不阻断连接。
   */
  const reportConnected = useCallback(
    (health: HealthResponse) => {
      const compatibility = evaluateCompatibility(readServerVersionInfo(health));
      if (compatibility.state === 'incompatible') {
        show('error', `已连接，但${compatibility.message}`, { source: 'connection' });
        return;
      }
      if (compatibility.state === 'unknown') {
        show('info', `已连接，但${compatibility.message}`, { source: 'connection' });
        return;
      }
      show('success', '连接成功', { source: 'connection' });
    },
    [show],
  );

  /**
   * 桌面形态：重载回来时体检「待验证配置」。
   *
   * 待验证配置是桌面形态首次保存时写下的草稿：主文档重载前写的，
   * 重载后这一版 CSP 已经放行了后端主机，这时才体检得动。
   * **体检通过才提升为生效配置**（不通过就不保存、不挂载工作台）。
   */
  useEffect(() => {
    if (!desktop || verifiedRef.current) {
      return;
    }
    const pending = readPendingConnection();
    if (!pending) {
      return;
    }
    verifiedRef.current = true;
    setVerifying(true);
    void (async () => {
      try {
        const health = await api.health(pending);
        clearPendingConnection();
        onSave(pending);
        reportConnected(health);
      } catch (exc) {
        // 体检没过：配置不落盘、工作台不挂载，错误就地展示。
        clearPendingConnection();
        setError(describeHealthFailure(exc));
        // 把草稿回填进表单：用户改一下令牌就能再试。
        setBaseUrl(pending.backendBaseUrl);
        setToken(pending.token);
      } finally {
        setVerifying(false);
      }
    })();
  }, [desktop, onSave, reportConnected]);

  const save = useCallback(async () => {
    // 基址必填 + 形状合法（通用必填校验，网页形态与桌面形态一个口径）。
    const baseError = validateBaseUrl(baseUrl);
    if (baseError) {
      setError(baseError);
      return;
    }
    if (token.trim() === '') {
      setError('请填写访问令牌');
      return;
    }
    if (savingRef.current) {
      return;
    }
    setError('');
    setBusy(true);
    savingRef.current = true;
    const next: ConnectionConfig = {
      backendBaseUrl: baseUrl.trim(),
      token: token.trim(),
    };
    try {
      if (desktop) {
        // 桌面形态：先把后端主机告诉桌面壳（动态 CSP 跟着连接配置走）。
        // 草稿先落盘：主文档重载会清掉内存状态，重载回来时靠它体检。
        writePendingConnection(next);
        // 同步的基址恒为「非空且已归一」：用户可能填了漏 scheme 的 `10.0.0.5:8000`，
        // 原串送进 Rust 侧的 `Url::parse` 会解析失败 → CSP 静默拦死那台主机。
        const outcome = await syncDesktopBackend(normalizeBaseUrl(next.backendBaseUrl));
        if (outcome === 'needs-reload') {
          // 主文档重载由当前保存动作显式执行；同步查询本身不产生副作用。
          reloadDesktopDocument();
          return;
        }
      }
      // 体检：通过才保存（后端不可达 / 令牌无效 → 就地红字，不保存、不挂载工作台）。
      let health: HealthResponse;
      try {
        health = await api.health(next);
      } catch (exc) {
        clearPendingConnection();
        setError(describeHealthFailure(exc));
        return;
      }
      clearPendingConnection();
      onSave(next);
      reportConnected(health);
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }, [baseUrl, desktop, onSave, reportConnected, token]);

  return (
    <div
      data-console-shell=""
      className="flex h-screen items-center justify-center bg-background p-6 text-foreground"
      data-testid="page-connection-setup"
    >
      <div className="w-full max-w-[440px] rounded-xl border border-border bg-card p-6 shadow-md">
        <div className="mb-3 flex items-center gap-2.5">
          <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
            <Plug className="size-4" aria-hidden="true" />
          </div>
          <h1 className="text-[15px] font-semibold">连接后端服务</h1>
        </div>
        <form
          className="mt-5 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div>
            <label
              htmlFor="connection-base-url"
              className="mb-1.5 block text-[12.5px] font-medium text-foreground"
            >
              后端地址
            </label>
            <Input
              id="connection-base-url"
              value={baseUrl}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder={defaultBackendBaseUrl()}
              onChange={(event) => setBaseUrl(event.target.value)}
              data-testid="page-connection-base-url-input"
            />
          </div>

          <div>
            <label
              htmlFor="connection-token"
              className="mb-1.5 block text-[12.5px] font-medium text-foreground"
            >
              访问令牌
            </label>
            <Input
              id="connection-token"
              type="password"
              value={token}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="粘贴后端部署处的访问令牌"
              onChange={(event) => setToken(event.target.value)}
              data-testid="page-connection-token-input"
            />
          </div>

        {error && (
          <p
            className="mt-3 text-[12.5px] text-destructive"
            role="alert"
            data-testid="page-connection-error"
          >
            {error}
          </p>
        )}

        <div className="mt-5 flex flex-col gap-2">
          <button
            type="submit"
            disabled={busy || verifying}
            data-testid="page-connection-submit-button"
            className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-transparent bg-primary px-4 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-primary/80 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
          >
            {busy || verifying ? (
              <>
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                正在连接
              </>
            ) : (
              '保存并连接'
            )}
          </button>
          <a
            href={DESKTOP_RELEASES_URL}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="page-connection-download-link"
            className="inline-flex h-8 items-center justify-center rounded-lg px-3 text-[12.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            安装桌面端
          </a>
        </div>
        </form>
      </div>
    </div>
  );
}
