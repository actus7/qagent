import { useEffect, useState } from 'react';
import { analyticsSettingsStore } from '@extension/storage';
import { t } from '@extension/i18n';
import { SECTION_CARD_CLASS } from './model-settings/constants';
import { SettingToggle } from './SettingToggle';

/** Opt-in usage statistics. Off by default; the background only sends events while this is on. */
export const PrivacySettings = () => {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let active = true;
    analyticsSettingsStore
      .getSettings()
      .then(settings => {
        if (active) setEnabled(settings.enabled);
      })
      .catch(error => console.error('Failed to load analytics settings:', error));
    return () => {
      active = false;
    };
  }, []);

  const handleChange = async (next: boolean) => {
    setEnabled(next);
    try {
      await analyticsSettingsStore.updateSettings({ enabled: next });
    } catch (error) {
      console.error('Failed to update analytics settings:', error);
      setEnabled(!next);
    }
  };

  return (
    <section className={SECTION_CARD_CLASS}>
      <h2 className="mb-4 text-xl font-semibold text-foreground">{t('options_general_privacy_header')}</h2>
      <SettingToggle
        id="analyticsEnabled"
        title={t('options_general_analytics')}
        description={t('options_general_analytics_desc')}
        checked={enabled}
        onChange={value => void handleChange(value)}
      />
    </section>
  );
};
