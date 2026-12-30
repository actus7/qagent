import { memo } from 'react';
import { FiDownload, FiFileText, FiSettings, FiSun, FiMoon, FiMonitor } from 'react-icons/fi';
import { PiPlusBold } from 'react-icons/pi';
import { GrHistory } from 'react-icons/gr';
import type { Theme } from '@extension/shared';
import { t } from '@extension/i18n';
import { Button } from '@extension/ui';

interface AssistantHeaderProps {
  showHistory: boolean;
  showStopButton: boolean;
  theme: Theme;
  onCycleTheme: () => void;
  onBackToChat: () => void;
  onNewChat: () => void;
  onLoadHistory: () => void;
  hasSession: boolean;
  onExportReport: (format: 'html' | 'markdown') => void;
  onOpenSettings: () => void;
}

const ThemeIcon = ({ theme }: { theme: Theme }) => {
  const Icon = theme === 'dark' ? FiMoon : theme === 'light' ? FiSun : FiMonitor;
  return <Icon size={17} />;
};

function AssistantHeader({
  showHistory,
  showStopButton,
  theme,
  onCycleTheme,
  onBackToChat,
  onNewChat,
  onLoadHistory,
  hasSession,
  onExportReport,
  onOpenSettings,
}: AssistantHeaderProps) {
  return (
    <header className="assistant-header">
      <div className="assistant-brand">
        <span className="assistant-brand-mark">Q</span>
        <span>QAgent</span>
        <span className="assistant-brand-caption">BROWSER</span>
      </div>
      <div className="assistant-header-actions">
        {showHistory ? (
          // eslint-disable-next-line jsx-a11y-x/no-autofocus -- the button that opened the history is gone, so the focus would be lost
          <Button autoFocus className="assistant-header-back" variant="ghost" size="sm" onClick={onBackToChat}>
            {t('nav_back')}
          </Button>
        ) : (
          <>
            <Button
              variant="ghost"
              size="icon"
              disabled={showStopButton}
              onClick={onNewChat}
              aria-label={t('nav_newChat_a11y')}
              title={t('nav_newChat_a11y')}>
              <PiPlusBold size={17} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              disabled={showStopButton}
              onClick={onLoadHistory}
              aria-label={t('nav_loadHistory_a11y')}
              title={t('nav_loadHistory_a11y')}>
              <GrHistory size={16} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              disabled={!hasSession}
              onClick={() => onExportReport('html')}
              aria-label={t('report_exportHtml_a11y')}
              title={t('report_exportHtml_a11y')}>
              <FiDownload size={16} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              disabled={!hasSession}
              onClick={() => onExportReport('markdown')}
              aria-label={t('report_exportMd_a11y')}
              title={t('report_exportMd_a11y')}>
              <FiFileText size={16} />
            </Button>
          </>
        )}
        <Button
          variant="ghost"
          size="icon"
          onClick={onCycleTheme}
          aria-label={t('nav_theme_a11y', [theme])}
          title={t('nav_theme_a11y', [theme])}>
          <ThemeIcon theme={theme} />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          onClick={onOpenSettings}
          aria-label={t('nav_settings_a11y')}
          title={t('nav_settings_a11y')}>
          <FiSettings size={17} />
        </Button>
      </div>
    </header>
  );
}

export default memo(AssistantHeader);
