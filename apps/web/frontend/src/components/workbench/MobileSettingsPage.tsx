import { closeMobileFullscreenRoute } from '../../lib/router';
import type { ConnectionConfig } from '../../lib/connection';
import type { TerminalPreferences } from '../../lib/terminal-preferences';
import { MobilePageShell } from './MobilePageShell';
import { SettingsContent } from './SettingsContent';

interface MobileSettingsPageProps {
  connection: ConnectionConfig;
  onConnectionChange: (next: ConnectionConfig) => void;
  terminalPreferences: TerminalPreferences;
  onTerminalPreferencesChange: (next: TerminalPreferences) => void;
}

/** `#/settings` 手机全屏页：设置内容按通用、代理、模板、语音顺序垂直堆叠。 */
export function MobileSettingsPage({
  connection,
  onConnectionChange,
  terminalPreferences,
  onTerminalPreferencesChange,
}: MobileSettingsPageProps) {
  return (
    <MobilePageShell title="设置" onClose={closeMobileFullscreenRoute} testId="mobile-settings-page">
      <SettingsContent
        layout="stacked"
        open
        connection={connection}
        onConnectionChange={onConnectionChange}
        terminalPreferences={terminalPreferences}
        onTerminalPreferencesChange={onTerminalPreferencesChange}
      />
    </MobilePageShell>
  );
}
