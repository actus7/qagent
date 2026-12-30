import { useEffect, useState } from 'react';
import {
  DEFAULT_MCP_BRIDGE_CONFIG,
  isValidMcpBridgeToken,
  mcpBridgeStore,
  type McpBridgeCliAgent,
  type McpBridgeConfig,
} from '@extension/storage';
import { mcpSetupSubstitutions } from '@extension/shared';
import { t } from '@extension/i18n';
import { NOTICE_CLASS } from './notice';

const toggleClass =
  "peer h-6 w-11 rounded-full bg-input peer-checked:bg-primary peer-focus:ring-4 peer-focus:ring-ring peer-focus:outline-hidden after:absolute after:top-[2px] after:left-[2px] after:size-5 after:rounded-full after:border after:border-input after:bg-card after:transition-all after:content-[''] peer-checked:after:translate-x-full peer-checked:after:border-card";
const inputClass = 'rounded-md border border-input bg-card px-3 py-2 text-foreground';
const buttonClass =
  'rounded-md border border-input bg-card px-3 py-2 text-sm text-foreground hover:bg-muted disabled:opacity-50';

/** 32 random bytes as 64 hex characters. */
function generateToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Instructions the user pastes into a CLI agent chat so the agent pairs the `qagent` bridge and registers its MCP server. */
function buildAgentSetupPrompt({ token, port }: McpBridgeConfig): string {
  return t('options_mcp_setupPrompt', mcpSetupSubstitutions(token, port));
}

/** What the background publishes to session storage (services/mcpBridge/status.ts). */
interface BridgeStatus {
  connected?: boolean;
  reason?: 'offline' | 'token';
}

/** The connection state in words, with the next step when the bridge is not connected. */
function describeStatus(config: McpBridgeConfig, status: BridgeStatus): { text: string; className: string } {
  if (!config.enabled) return { text: t('options_mcp_status_off'), className: 'text-muted-foreground' };
  if (status.connected) return { text: t('options_mcp_status_connected'), className: 'text-primary' };
  switch (status.reason) {
    case 'offline':
      return { text: t('options_mcp_status_offline', String(config.port)), className: 'text-destructive' };
    case 'token':
      return { text: t('options_mcp_status_token'), className: 'text-destructive' };
    default:
      return { text: t('options_mcp_status_disconnected'), className: 'text-muted-foreground' };
  }
}

/** Opt-in control of the extension by local MCP clients. Off by default; host is fixed to loopback. */
export const McpBridgeSettings = () => {
  const [config, setConfig] = useState<McpBridgeConfig>(DEFAULT_MCP_BRIDGE_CONFIG);
  const [portDraft, setPortDraft] = useState(String(DEFAULT_MCP_BRIDGE_CONFIG.port));
  const [tokenDraft, setTokenDraft] = useState('');
  const [copied, setCopied] = useState(false);
  const [setupCopied, setSetupCopied] = useState(false);
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatus>({});

  useEffect(() => {
    // The background publishes the connection state to session storage; the options page only reads it.
    const readStatus = (value: unknown) => setBridgeStatus((value as BridgeStatus | undefined) ?? {});
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'session' && changes.mcpBridgeStatus) readStatus(changes.mcpBridgeStatus.newValue);
    };
    void chrome.storage.session
      .get('mcpBridgeStatus')
      .then(stored => readStatus(stored.mcpBridgeStatus))
      .catch(() => setBridgeStatus({}));
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);

  useEffect(() => {
    let active = true;
    void mcpBridgeStore.getConfig().then(loaded => {
      if (!active) return;
      setConfig(loaded);
      setPortDraft(String(loaded.port));
      setTokenDraft(loaded.token);
    });
    return () => {
      active = false;
    };
  }, []);

  const save = async (settings: Partial<McpBridgeConfig>) => {
    // The copied instructions carry the token and the port, so they may no longer match.
    setSetupCopied(false);
    try {
      await mcpBridgeStore.updateConfig(settings);
      setConfig(await mcpBridgeStore.getConfig());
    } catch (error) {
      console.error('Failed to save MCP bridge settings:', error);
    }
  };

  const commitPort = () => {
    const port = Number.parseInt(portDraft, 10);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      setPortDraft(String(config.port));
      return;
    }
    if (port !== config.port) void save({ port });
  };

  const tokenValid = isValidMcpBridgeToken(tokenDraft.trim());
  const statusView = describeStatus(config, bridgeStatus);

  const onGenerate = () => {
    const token = generateToken();
    setTokenDraft(token);
    setCopied(false);
    void save({ token });
  };

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(tokenDraft);
      setCopied(true);
    } catch (error) {
      console.error('Failed to copy MCP bridge token:', error);
    }
  };

  const onCopySetup = async () => {
    try {
      // The field is empty until the settings load; the stored token must not be replaced then.
      const token = tokenDraft.trim() || (await mcpBridgeStore.getConfig()).token;
      await mcpBridgeStore.updateConfig({
        enabled: true,
        token: isValidMcpBridgeToken(token) ? token : generateToken(),
      });
      const saved = await mcpBridgeStore.getConfig();
      setConfig(saved);
      setTokenDraft(saved.token);
      await navigator.clipboard.writeText(buildAgentSetupPrompt(saved));
      setSetupCopied(true);
    } catch (error) {
      console.error('Failed to copy MCP agent setup instructions:', error);
    }
  };

  return (
    <div className="rounded-lg border border-border bg-card p-6 text-left shadow-xs">
      <h2 className="mb-2 text-xl font-semibold text-foreground">{t('options_mcp_header')}</h2>
      <p className="mb-4 text-sm font-normal text-muted-foreground">{t('options_mcp_desc')}</p>

      <div className="space-y-4">
        <div>
          <h3 className="text-base font-medium text-foreground">{t('options_mcp_status_label')}</h3>
          <p className={`text-sm font-normal ${statusView.className}`} role="status">
            {statusView.text}
          </p>
        </div>

        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-medium text-foreground">{t('options_mcp_setup')}</h3>
            <p className="text-sm font-normal text-muted-foreground">{t('options_mcp_setup_desc')}</p>
          </div>
          <button type="button" className={`shrink-0 ${buttonClass}`} onClick={() => void onCopySetup()}>
            {setupCopied ? t('options_mcp_token_copied') : t('options_mcp_setup_copy')}
          </button>
        </div>

        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-medium text-foreground">{t('options_mcp_enable')}</h3>
            <p className="text-sm font-normal text-muted-foreground">{t('options_mcp_enable_desc')}</p>
            {!config.enabled && !isValidMcpBridgeToken(config.token) && (
              <p className={NOTICE_CLASS}>{t('options_mcp_enable_needs_token')}</p>
            )}
          </div>
          <div className="relative inline-flex cursor-pointer items-center">
            <input
              id="mcpBridgeEnabled"
              type="checkbox"
              checked={config.enabled}
              disabled={!config.enabled && !isValidMcpBridgeToken(config.token)}
              onChange={e => void save({ enabled: e.target.checked })}
              className="peer sr-only"
            />
            <label htmlFor="mcpBridgeEnabled" className={toggleClass}>
              <span className="sr-only">{t('options_mcp_enable')}</span>
            </label>
          </div>
        </div>

        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-medium text-foreground">{t('options_mcp_address')}</h3>
            <p className="text-sm font-normal text-muted-foreground">{t('options_mcp_address_desc')}</p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">{config.host}</span>
            <label htmlFor="mcpBridgePort" className="sr-only">
              {t('options_mcp_port')}
            </label>
            <input
              id="mcpBridgePort"
              type="number"
              min={1024}
              max={65535}
              value={portDraft}
              onChange={e => setPortDraft(e.target.value)}
              onBlur={commitPort}
              onKeyDown={e => {
                if (e.key === 'Enter') commitPort();
              }}
              className={`w-24 ${inputClass}`}
            />
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-base font-medium text-foreground">{t('options_mcp_cli_label')}</h3>
              <p className="text-sm font-normal text-muted-foreground">{t('options_mcp_cli_desc')}</p>
            </div>
            <select
              id="mcpBridgeCliAgent"
              value={config.cliAgent}
              onChange={e => void save({ cliAgent: e.target.value as McpBridgeCliAgent })}
              className={inputClass}>
              <option value="off">{t('options_mcp_cli_off')}</option>
              <option value="claude">{t('options_mcp_cli_claude')}</option>
              <option value="codex">{t('options_mcp_cli_codex')}</option>
            </select>
          </div>
          <p className={NOTICE_CLASS}>{t('options_mcp_cli_warning')}</p>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-medium text-foreground">{t('options_mcp_token')}</h3>
              <p className="text-sm font-normal text-muted-foreground">{t('options_mcp_token_desc')}</p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <label htmlFor="mcpBridgeToken" className="sr-only">
                {t('options_mcp_token')}
              </label>
              <input
                id="mcpBridgeToken"
                type="password"
                autoComplete="off"
                value={tokenDraft}
                onChange={e => {
                  setTokenDraft(e.target.value);
                  setCopied(false);
                }}
                onBlur={() => {
                  if (tokenDraft !== config.token) void save({ token: tokenDraft });
                }}
                className={`w-56 ${inputClass}`}
              />
              <button type="button" className={buttonClass} onClick={onGenerate}>
                {t('options_mcp_token_generate')}
              </button>
              <button type="button" className={buttonClass} onClick={() => void onCopy()} disabled={!tokenDraft}>
                {copied ? t('options_mcp_token_copied') : t('options_mcp_token_copy')}
              </button>
            </div>
          </div>
          {!tokenValid && (
            <p className="text-sm font-normal text-destructive" role="alert">
              {t('options_mcp_token_hint')}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
