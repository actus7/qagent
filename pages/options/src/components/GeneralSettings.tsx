import { useState, useEffect } from 'react';
import { type GeneralSettingsConfig, generalSettingsStore, DEFAULT_GENERAL_SETTINGS } from '@extension/storage';
import { t } from '@extension/i18n';
import { useLanguage } from '@extension/shared';
import type { Language } from '@extension/shared';
import { Button } from '@extension/ui';
import { ClampedIntegerInput } from './ClampedIntegerInput';
import { PrivacySettings } from './PrivacySettings';
import { SettingToggle } from './SettingToggle';
import { SECTION_CARD_CLASS, SELECT_CLASS } from './model-settings/constants';

type ClampedIntegerKey = 'maxSteps' | 'maxActionsPerStep' | 'maxFailures' | 'planningInterval' | 'minWaitPageLoad';
type ToggleKey = 'useVision' | 'replayHistoricalTasks';

/** Settings that only matter to agent tuning; "Restaurar padrões" resets exactly these. */
type AdvancedKey =
  | 'maxSteps'
  | 'maxActionsPerStep'
  | 'maxFailures'
  | 'useVision'
  | 'planningInterval'
  | 'minWaitPageLoad'
  | 'replayHistoricalTasks';

const LANGUAGE_CODES: readonly Language[] = ['auto', 'en', 'pt_BR', 'zh_TW'];
const LANGUAGE_NATIVE_NAMES: Partial<Record<Language, string>> = {
  en: 'English',
  pt_BR: 'Português (Brasil)',
  zh_TW: '繁體中文',
};

// Shows the same notification the background sends, so the user can check that Chrome displays them.
function sendTestNotification(): void {
  chrome.notifications.create(`qagent-test-${Date.now()}`, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icon-128.png'),
    title: t('options_general_testNotification_title'),
    message: t('options_general_testNotification_body'),
  });
}

export const GeneralSettings = () => {
  const [settings, setSettings] = useState<GeneralSettingsConfig>(DEFAULT_GENERAL_SETTINGS);
  const { language, changeLanguage } = useLanguage();
  // Native names stay as they are; only the automatic option is translated.
  const languageOptions: { value: Language; label: string }[] = LANGUAGE_CODES.map(code => ({
    value: code,
    label: code === 'auto' ? t('settings_language_auto') : (LANGUAGE_NATIVE_NAMES[code] ?? code),
  }));

  useEffect(() => {
    let active = true;

    const loadSettings = async () => {
      try {
        const loadedSettings = await generalSettingsStore.getSettings();
        if (!active) {
          return;
        }
        setSettings(loadedSettings);
      } catch (error) {
        console.error('Failed to load general settings:', error);
      }
    };

    const unsubscribe = generalSettingsStore.subscribe(() => {
      if (!active) {
        return;
      }
      const snapshot = generalSettingsStore.getSnapshot();
      if (!snapshot) {
        return;
      }
      setSettings(snapshot);
    });

    void loadSettings();

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const updateSetting = async <K extends keyof GeneralSettingsConfig>(key: K, value: GeneralSettingsConfig[K]) => {
    setSettings(prevSettings => ({ ...prevSettings, [key]: value }));

    try {
      await generalSettingsStore.updateSettings({ [key]: value } as Partial<GeneralSettingsConfig>);
    } catch (error) {
      console.error('Failed to update general setting:', error);
      const latestSettings = await generalSettingsStore.getSettings();
      setSettings(latestSettings);
    }
  };

  /** Resets only the advanced keys; notifications, language and debug keep their values. */
  const restoreAdvancedDefaults = async () => {
    const defaults: Pick<GeneralSettingsConfig, AdvancedKey> = {
      maxSteps: DEFAULT_GENERAL_SETTINGS.maxSteps,
      maxActionsPerStep: DEFAULT_GENERAL_SETTINGS.maxActionsPerStep,
      maxFailures: DEFAULT_GENERAL_SETTINGS.maxFailures,
      useVision: DEFAULT_GENERAL_SETTINGS.useVision,
      planningInterval: DEFAULT_GENERAL_SETTINGS.planningInterval,
      minWaitPageLoad: DEFAULT_GENERAL_SETTINGS.minWaitPageLoad,
      replayHistoricalTasks: DEFAULT_GENERAL_SETTINGS.replayHistoricalTasks,
    };
    setSettings(prevSettings => ({ ...prevSettings, ...defaults }));
    try {
      await generalSettingsStore.updateSettings(defaults);
    } catch (error) {
      console.error('Failed to restore advanced settings:', error);
      setSettings(await generalSettingsStore.getSettings());
    }
  };

  const clampedIntegerRow = (
    key: ClampedIntegerKey,
    title: string,
    description: string,
    min: number,
    max: number,
    step?: number,
  ) => (
    <div className="flex items-center justify-between gap-4">
      <div>
        <h3 className="text-base font-medium text-foreground">{title}</h3>
        <p className="text-sm font-normal text-muted-foreground">{description}</p>
      </div>
      <ClampedIntegerInput
        id={key}
        label={title}
        value={settings[key]}
        min={min}
        max={max}
        step={step}
        onCommit={value => void updateSetting(key, value as GeneralSettingsConfig[ClampedIntegerKey])}
      />
    </div>
  );

  const toggleRow = (key: ToggleKey, title: string, description: string) => (
    <SettingToggle
      id={key}
      title={title}
      description={description}
      checked={settings[key]}
      onChange={value => void updateSetting(key, value)}
    />
  );

  // The store forces displayHighlights on while vision is enabled, so the toggle is locked in that case
  const isHighlightsLocked = settings.useVision;

  return (
    <section className="space-y-6">
      <div className={SECTION_CARD_CLASS}>
        <h2 className="mb-4 text-xl font-semibold text-foreground">{t('options_general_preferences_header')}</h2>
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <label htmlFor="optionsLanguage" className="text-base font-medium text-foreground">
                {t('settings_language')}
              </label>
              <p className="text-sm font-normal text-muted-foreground">{t('options_general_language_desc')}</p>
            </div>
            <select
              id="optionsLanguage"
              value={language}
              onChange={e => void changeLanguage(e.target.value as Language)}
              className={`w-56 ${SELECT_CLASS}`}>
              {languageOptions.map(option => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <SettingToggle
            id="chatDebugMode"
            title={t('settings_debugMode')}
            description={t('settings_debugMode_desc')}
            checked={settings.chatDebugMode}
            onChange={value => void updateSetting('chatDebugMode', value)}
          />
        </div>
      </div>

      <div className={SECTION_CARD_CLASS}>
        <div className="space-y-4">
          <SettingToggle
            id="notifyOnCompletion"
            title={t('options_general_notifyOnCompletion')}
            description={t('options_general_notifyOnCompletion_desc')}
            checked={settings.notifyOnCompletion}
            onChange={value => void updateSetting('notifyOnCompletion', value)}>
            <Button
              size="compact"
              variant="ghost"
              className="mt-2 h-auto p-0 text-sm text-primary underline"
              onClick={sendTestNotification}>
              {t('options_general_testNotification')}
            </Button>
          </SettingToggle>

          <SettingToggle
            id="displayHighlights"
            title={t('options_general_displayHighlights')}
            description={
              isHighlightsLocked
                ? t('options_general_displayHighlights_visionLocked')
                : t('options_general_displayHighlights_desc')
            }
            checked={settings.displayHighlights}
            disabled={isHighlightsLocked}
            onChange={value => void updateSetting('displayHighlights', value)}
          />
        </div>
      </div>

      <PrivacySettings />

      <details className={SECTION_CARD_CLASS}>
        <summary className="cursor-pointer text-xl font-semibold text-foreground">
          {t('options_general_advanced_header')}
        </summary>
        <div className="mt-4 space-y-4">
          <p className="text-sm text-muted-foreground">{t('options_general_advanced_desc')}</p>

          {clampedIntegerRow('maxSteps', t('options_general_maxSteps'), t('options_general_maxSteps_desc'), 1, 200)}
          {clampedIntegerRow(
            'maxActionsPerStep',
            t('options_general_maxActions'),
            t('options_general_maxActions_desc'),
            1,
            50,
          )}
          {clampedIntegerRow(
            'maxFailures',
            t('options_general_maxFailures'),
            t('options_general_maxFailures_desc'),
            1,
            10,
          )}
          {toggleRow('useVision', t('options_general_enableVision'), t('options_general_enableVision_desc'))}
          {clampedIntegerRow(
            'planningInterval',
            t('options_general_planningInterval'),
            t('options_general_planningInterval_desc'),
            1,
            20,
          )}
          {clampedIntegerRow(
            'minWaitPageLoad',
            t('options_general_minWaitPageLoad'),
            t('options_general_minWaitPageLoad_desc'),
            250,
            5000,
            50,
          )}
          {toggleRow(
            'replayHistoricalTasks',
            t('options_general_replayHistoricalTasks'),
            t('options_general_replayHistoricalTasks_desc'),
          )}

          <div className="flex justify-end">
            <Button size="compact" variant="secondary" onClick={() => void restoreAdvancedDefaults()}>
              {t('options_general_restoreDefaults')}
            </Button>
          </div>
        </div>
      </details>
    </section>
  );
};
