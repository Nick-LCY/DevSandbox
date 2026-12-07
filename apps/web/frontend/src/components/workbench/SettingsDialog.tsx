import type { ConnectionConfig } from '../../lib/connection';
import type { TerminalPreferences } from '../../lib/terminal-preferences';
import { DrawerShell } from './DrawerShell';
import { SettingsContent } from './SettingsContent';

/** 桌面设置抽屉：外壳与 tab 语义保持不变，业务内容由 SettingsContent 共用。 */
export function SettingsDialog({
  open,
  onOpenChange,
  widthVw,
  onWidthChange,
  connection,
  onConnectionChange,
  terminalPreferences,
  onTerminalPreferencesChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 抽屉宽度（视口宽度的百分比）。 */
  widthVw: number;
  /** 宽度变化回调（工作台负责持久化）。 */
  onWidthChange: (vw: number) => void;
  /** 当前连接配置。 */
  connection: ConnectionConfig;
  /** 改连接配置（落盘 + 桌面侧同步动态 CSP）。 */
  onConnectionChange: (next: ConnectionConfig) => void;
  /** 当前终端交互偏好，由工作台持有唯一状态源。 */
  terminalPreferences: TerminalPreferences;
  /** 以完整对象上提终端交互偏好变化。 */
  onTerminalPreferencesChange: (next: TerminalPreferences) => void;
}) {
  return (
    <DrawerShell
      open={open}
      title="设置"
      testId="page-settings-dialog"
      onOpenChange={onOpenChange}
      widthVw={widthVw}
      onWidthChange={onWidthChange}
      // 内容区由 tabs/panel 自己负责滚动；保持桌面抽屉的原有高度语义。
      scrollable={false}
      contentClassName="flex flex-col overflow-hidden"
    >
      <h2 className="sr-only" data-testid="page-settings-title">
        设置
      </h2>
      <SettingsContent
        layout="tabs"
        open={open}
        connection={connection}
        onConnectionChange={onConnectionChange}
        terminalPreferences={terminalPreferences}
        onTerminalPreferencesChange={onTerminalPreferencesChange}
      />
    </DrawerShell>
  );
}
