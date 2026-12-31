import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  contexts: [] as { contextType: string }[],
  monitors: [] as { status: string }[],
  recording: 'idle',
  reload: vi.fn(),
  versionName: '0.3.6 local' as string | undefined,
}));

vi.mock('../monitors', () => ({ listMonitors: async () => mocks.monitors }));
vi.mock('../workflowRecording', () => ({ workflowRecorder: { snapshot: async () => ({ status: mocks.recording }) } }));

import { canReload, noteClientCall, reloadWhenIdle } from '../mcpBridge/selfUpdate';

describe('reload of the copy the daemon updates', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.now() + 60 * 60_000 });
    Object.assign(mocks, { contexts: [{ contextType: 'BACKGROUND' }], monitors: [], recording: 'idle' });
    mocks.versionName = '0.3.6 local';
    mocks.reload.mockClear();
    vi.stubGlobal('chrome', {
      runtime: {
        getManifest: () => ({ version: '0.3.6', version_name: mocks.versionName }),
        getContexts: async () => mocks.contexts,
        reload: mocks.reload,
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('happens once the answer has left, when nobody uses the extension', async () => {
    expect(await reloadWhenIdle(false)).toEqual({ reloading: true });
    expect(mocks.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.reload).toHaveBeenCalledOnce();
  });

  it.each([
    ['a task runs', () => {}, true],
    ['the panel is open', () => mocks.contexts.push({ contextType: 'SIDE_PANEL' }), false],
    ['the options page is open', () => mocks.contexts.push({ contextType: 'TAB' }), false],
    ['a monitor watches a page', () => mocks.monitors.push({ status: 'watching' }), false],
    ['a workflow is being recorded', () => (mocks.recording = 'recording'), false],
    ['an MCP client acted a moment ago', () => noteClientCall(), false],
  ])('waits while %s', async (_case, arrange, isBusy) => {
    arrange();
    expect(await reloadWhenIdle(isBusy)).toEqual({ reloading: false });
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.reload).not.toHaveBeenCalled();
  });

  it('never happens in a store copy or a build loaded by hand', async () => {
    mocks.versionName = undefined;
    expect(await canReload(false)).toBeUndefined();
    expect(await reloadWhenIdle(false)).toEqual({ reloading: false });
  });
});
