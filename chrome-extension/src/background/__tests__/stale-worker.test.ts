import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import packageJson from '../../../package.json';
import rootPackageJson from '../../../../package.json';
import { reloadStaleWorker } from '../staleWorker';

describe('reloadStaleWorker', () => {
  const reload = vi.fn();

  beforeEach(() => {
    reload.mockClear();
    const stored: Record<string, unknown> = {};
    vi.stubGlobal('chrome', {
      runtime: { getManifest: () => ({ version: '0.4.0' }), reload },
      storage: {
        local: { get: async () => ({ ...stored }), set: async (items: object) => Object.assign(stored, items) },
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reloads once when the manifest is newer than the code that runs', async () => {
    await reloadStaleWorker('0.3.9');
    await reloadStaleWorker('0.3.9');
    expect(reload).toHaveBeenCalledOnce();
  });

  it('does nothing when they match', async () => {
    await reloadStaleWorker('0.4.0');
    expect(reload).not.toHaveBeenCalled();
  });

  it('compares with the version the manifest is built from', () => {
    expect(packageJson.version).toBe(rootPackageJson.version);
  });
});
