import { t } from '@extension/i18n';
import type { McpBridgeCliRunner } from '@extension/shared';

// Who is driving the browser. The page overlay shows it as a colour (see pages/content/src/overlay.css).
export type OverlayDriver = 'qagent' | 'claude' | 'codex' | 'external';

export const DEFAULT_OVERLAY_DRIVER: OverlayDriver = 'qagent';

const CLI_DRIVERS: Record<McpBridgeCliRunner, OverlayDriver> = { claude: 'claude', codex: 'codex' };

/** The driver of a CLI agent task: the CLI chosen in options. */
export function driverForCliRunner(runner: McpBridgeCliRunner): OverlayDriver {
  return CLI_DRIVERS[runner];
}

/**
 * Maps the MCP client name from `initialize` (clientInfo.name, e.g. "claude-code" or "codex-mcp-client") to a
 * driver. Any name not recognised is the neutral 'external' driver.
 */
export function driverForMcpClient(clientName: string | undefined): OverlayDriver {
  const name = clientName?.toLowerCase() ?? '';
  if (name.includes('claude')) return 'claude';
  if (name.includes('codex')) return 'codex';
  return 'external';
}

/** What the page overlay shows about its driver: the colour key, who is piloting, and the stop button label. */
export interface OverlayIdentity {
  driver: OverlayDriver;
  pilotName: string;
  pilotText: string;
  stopLabel: string;
}

// Product names are not translated; only the phrase around them is.
const PILOT_NAMES: Record<Exclude<OverlayDriver, 'external'>, string> = {
  qagent: 'QAgent',
  claude: 'Claude',
  codex: 'Codex',
};

/** The overlay's identity tag, localized here because the content script bundle does not carry the i18n package. */
export function overlayIdentity(driver: OverlayDriver): OverlayIdentity {
  return {
    driver,
    pilotName: driver === 'external' ? t('overlay_pilot_external') : PILOT_NAMES[driver],
    pilotText: driver === 'qagent' ? t('overlay_pilot_self') : t('overlay_pilot_driving'),
    stopLabel: t('overlay_stop'),
  };
}
