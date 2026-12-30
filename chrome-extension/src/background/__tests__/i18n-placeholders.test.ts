import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MessageKey } from '@extension/i18n/lib/type';
import { mcpSetupSubstitutions } from '@extension/shared/lib/utils/mcp-setup';

describe('i18n placeholder replacement', () => {
  afterEach(() => {
    vi.doUnmock('@extension/i18n/lib/getMessageFromLocale');
    vi.resetModules();
  });

  it('replaces every repeated occurrence of $1 for string substitutions', async () => {
    vi.doMock('@extension/i18n/lib/getMessageFromLocale', () => ({
      defaultLocale: 'en',
      getMessageFromLocale: () => ({
        repeated_placeholder_key: {
          message: '$1 + $1 = $1',
        },
      }),
    }));

    const { t } = await import('@extension/i18n/lib/i18n');
    const key = 'repeated_placeholder_key' as unknown as MessageKey;

    expect(t(key, 'x')).toBe('x + x = x');
  });

  it('replaces repeated indexed placeholders for array substitutions', async () => {
    vi.doMock('@extension/i18n/lib/getMessageFromLocale', () => ({
      defaultLocale: 'en',
      getMessageFromLocale: () => ({
        repeated_multi_placeholder_key: {
          message: '$1 -> $2 -> $1',
        },
      }),
    }));

    const { t } = await import('@extension/i18n/lib/i18n');
    const key = 'repeated_multi_placeholder_key' as unknown as MessageKey;

    expect(t(key, ['A', 'B'])).toBe('A -> B -> A');
  });
});

describe('MCP agent setup instructions', () => {
  async function setupPrompt(locale: 'en' | 'pt_BR' | 'zh_TW', port: number): Promise<string> {
    const { t } = await import('@extension/i18n/lib/i18n');
    t.devLocale = locale;
    return t('options_mcp_setupPrompt', mcpSetupSubstitutions('a'.repeat(64), port));
  }

  it.each(['en', 'pt_BR', 'zh_TW'] as const)('orders the steps so each one can succeed (%s)', async locale => {
    const prompt = await setupPrompt(locale, 9224);
    const steps = [
      'npm install -g',
      'qagent stop',
      'a'.repeat(64),
      'claude mcp add qagent -- qagent mcp',
      'claude mcp add qagent -- cmd /c qagent mcp',
      'codex mcp add qagent -- qagent mcp',
      'qagent_get_status',
      'qagent status',
    ];
    const positions = steps.map(step => prompt.indexOf(step));

    expect(positions).not.toContain(-1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(prompt).not.toContain('QAGENT_MCP_PORT');
    expect(prompt).not.toContain('$');
  });

  it.each(['en', 'pt_BR', 'zh_TW'] as const)('registers a non-default port with both CLIs (%s)', async locale => {
    const prompt = await setupPrompt(locale, 9333);

    expect(prompt).toContain('claude mcp add qagent -e QAGENT_MCP_PORT=9333 -- qagent mcp');
    expect(prompt).toContain('claude mcp add qagent -e QAGENT_MCP_PORT=9333 -- cmd /c qagent mcp');
    expect(prompt).toContain('codex mcp add qagent --env QAGENT_MCP_PORT=9333 -- qagent mcp');
  });
});
