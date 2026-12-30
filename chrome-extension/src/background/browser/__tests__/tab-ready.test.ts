import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitForTabReady } from '../tab-ready';

const TAB_ID = 7;
const CAP_MS = 5000;

describe('waitForTabReady', () => {
  const get = vi.fn();
  const executeScript = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('chrome', { tabs: { get }, scripting: { executeScript } });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    get.mockReset();
    executeScript.mockReset();
  });

  /** Milliseconds until the wait settled. */
  const elapsed = async (): Promise<number> => {
    const start = Date.now();
    let settledAt: number | null = null;
    const wait = waitForTabReady(TAB_ID, CAP_MS).then(() => (settledAt = Date.now()));
    await vi.runAllTimersAsync();
    await wait;
    return (settledAt ?? Infinity) - start;
  };

  it('does not wait for the load event once the document answers a script', async () => {
    get.mockResolvedValue({ status: 'loading', url: 'https://example.com/' });
    executeScript.mockResolvedValue([{ result: 'interactive' }]);
    expect(await elapsed()).toBeLessThan(CAP_MS / 10);
  });

  it('keeps waiting while the tab still shows the previous document', async () => {
    get.mockResolvedValueOnce({ status: 'complete', url: 'https://old.test/', pendingUrl: 'https://new.test/' });
    get.mockResolvedValue({ status: 'complete', url: 'https://new.test/' });
    expect(await elapsed()).toBeGreaterThan(0);
    expect(executeScript).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('treats a rejected script as not ready yet', async () => {
    get.mockResolvedValue({ status: 'loading', url: 'https://example.com/' });
    executeScript.mockRejectedValueOnce(new Error('Frame was removed')).mockResolvedValue([{ result: 'interactive' }]);
    await elapsed();
    expect(executeScript).toHaveBeenCalledTimes(2);
  });

  it('gives up quietly at the cap when the document never answers', async () => {
    get.mockResolvedValue({ status: 'loading', url: 'https://example.com/' });
    executeScript.mockReturnValue(new Promise(() => {}));
    const ms = await elapsed();
    expect(ms).toBeGreaterThanOrEqual(CAP_MS);
    expect(ms).toBeLessThan(CAP_MS + 500);
  });

  it('rejects when the tab is gone', async () => {
    get.mockRejectedValue(new Error('No tab with id: 7'));
    await expect(waitForTabReady(TAB_ID, CAP_MS)).rejects.toThrow('No tab with id');
  });
});
