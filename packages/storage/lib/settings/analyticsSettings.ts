import { StorageEnum } from '../base/enums';
import { createStorage } from '../base/base';
import type { BaseStorage } from '../base/types';

// Interface for analytics settings configuration
interface AnalyticsSettingsConfig {
  enabled: boolean;
  anonymousUserId: string;
}

type AnalyticsSettingsStorage = BaseStorage<AnalyticsSettingsConfig> & {
  updateSettings: (settings: Partial<AnalyticsSettingsConfig>) => Promise<void>;
  getSettings: () => Promise<AnalyticsSettingsConfig>;
  resetToDefaults: () => Promise<void>;
  generateAnonymousUserId: () => string;
};

// Generate a random anonymous user ID
function generateAnonymousUserId(): string {
  return 'anon_' + Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
}

// Default settings - opt-in, so the store privacy declaration ("no data collected") holds
const DEFAULT_ANALYTICS_SETTINGS: AnalyticsSettingsConfig = {
  enabled: false,
  anonymousUserId: '',
};

const storage = createStorage<AnalyticsSettingsConfig>('analytics-settings', DEFAULT_ANALYTICS_SETTINGS, {
  storageEnum: StorageEnum.Local,
  liveUpdate: true,
});

export const analyticsSettingsStore: AnalyticsSettingsStorage = {
  ...storage,
  async updateSettings(settings: Partial<AnalyticsSettingsConfig>) {
    await storage.set(prev => ({ ...(prev || DEFAULT_ANALYTICS_SETTINGS), ...settings }));
  },
  async getSettings() {
    const settings = await storage.get();
    if (settings?.anonymousUserId) {
      return { ...DEFAULT_ANALYTICS_SETTINGS, ...settings };
    }

    // Generate the ID inside the queued updater: it re-reads the stored value, so concurrent callers keep the first ID.
    let resolved: AnalyticsSettingsConfig | undefined;
    await storage.set(prev => {
      resolved = {
        ...DEFAULT_ANALYTICS_SETTINGS,
        ...prev,
        anonymousUserId: prev?.anonymousUserId || generateAnonymousUserId(),
      };
      return resolved;
    });
    return resolved as AnalyticsSettingsConfig;
  },
  async resetToDefaults() {
    // Keep the same user ID when resetting to defaults
    const currentSettings = await storage.get();
    const resetSettings = {
      ...DEFAULT_ANALYTICS_SETTINGS,
      anonymousUserId: currentSettings?.anonymousUserId || generateAnonymousUserId(),
    };
    await storage.set(resetSettings);
  },
  generateAnonymousUserId,
};
