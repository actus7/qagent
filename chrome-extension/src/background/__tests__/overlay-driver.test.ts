import { describe, expect, it } from 'vitest';
import { t } from '@extension/i18n';
import { driverForCliRunner, driverForMcpClient, overlayIdentity } from '../overlay/overlayDriver';

describe('driverForMcpClient', () => {
  it('maps Claude clients to the claude driver whatever their exact name', () => {
    expect(driverForMcpClient('claude-code')).toBe('claude');
    expect(driverForMcpClient('Claude Desktop')).toBe('claude');
  });

  it('maps Codex clients to the codex driver', () => {
    expect(driverForMcpClient('codex-mcp-client')).toBe('codex');
    expect(driverForMcpClient('Codex')).toBe('codex');
  });

  it('falls back to the neutral external driver for unknown or missing names', () => {
    expect(driverForMcpClient('cursor')).toBe('external');
    expect(driverForMcpClient('')).toBe('external');
    expect(driverForMcpClient(undefined)).toBe('external');
  });
});

describe('driverForCliRunner', () => {
  it('colours a CLI task by the CLI that runs it', () => {
    expect(driverForCliRunner('claude')).toBe('claude');
    expect(driverForCliRunner('codex')).toBe('codex');
  });
});

describe('overlayIdentity', () => {
  it('names the agent piloting the browser for the identity tag', () => {
    expect(overlayIdentity('claude')).toMatchObject({ pilotName: 'Claude', pilotText: t('overlay_pilot_driving') });
    expect(overlayIdentity('codex')).toMatchObject({ pilotName: 'Codex', pilotText: t('overlay_pilot_driving') });
  });

  it('says QAgent is in control of its own tasks, and labels unknown MCP clients as external', () => {
    expect(overlayIdentity('qagent')).toMatchObject({ pilotName: 'QAgent', pilotText: t('overlay_pilot_self') });
    expect(overlayIdentity('external').pilotName).toBe(t('overlay_pilot_external'));
  });
});
