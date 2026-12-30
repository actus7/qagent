import { lazy, Suspense, useEffect, useState } from 'react';
import { Button } from '@extension/ui';
import { useTheme, withErrorBoundary, withSuspense, useLanguage } from '@extension/shared';
import { t } from '@extension/i18n';
import { FiSettings, FiCpu, FiClock, FiTool, FiServer } from 'react-icons/fi';

const TAB_IDS = ['general', 'models', 'schedules', 'plugins', 'mcp'] as const;
type TabTypes = (typeof TAB_IDS)[number];

/** The tab named by the URL hash, so other pages can link to one, e.g. `options/index.html#schedules`. */
const tabFromHash = (): TabTypes => TAB_IDS.find(id => location.hash === `#${id}`) ?? 'models';

const GeneralSettingsTab = lazy(async () => {
  const module = await import('./components/GeneralSettings');
  return { default: module.GeneralSettings };
});

const ModelSettingsTab = lazy(async () => {
  const module = await import('./components/model-settings/ModelSettings');
  return { default: module.ModelSettings };
});

const ScheduledTasksTab = lazy(async () => {
  const module = await import('./components/ScheduledTasksSettings');
  return { default: module.ScheduledTasksSettings };
});

const BrowserPluginsTab = lazy(async () => {
  const module = await import('./components/BrowserPluginsSettings');
  return { default: module.BrowserPluginsSettings };
});

const McpServersTab = lazy(async () => {
  const module = await import('./components/McpServersSettings');
  return { default: module.McpServersSettings };
});

const McpBridgeTab = lazy(async () => {
  const module = await import('./components/McpBridgeSettings');
  return { default: module.McpBridgeSettings };
});

const Options = () => {
  const { currentLocale } = useLanguage();
  // Applies the `.dark` class to <html>; the token CSS and every component read from it.
  useTheme();
  const [activeTab, setActiveTab] = useState<TabTypes>(tabFromHash);

  useEffect(() => {
    const onHashChange = () => setActiveTab(tabFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const tabs: { id: TabTypes; icon: React.ComponentType<{ className?: string }>; label: string }[] = [
    { id: 'general', icon: FiSettings, label: t('options_tabs_general') },
    { id: 'models', icon: FiCpu, label: t('options_tabs_models') },
    { id: 'schedules', icon: FiClock, label: t('options_tabs_schedules') },
    { id: 'plugins', icon: FiTool, label: t('options_tabs_plugins') },
    { id: 'mcp', icon: FiServer, label: t('options_tabs_mcp') },
  ];

  const handleTabClick = (tabId: TabTypes) => {
    location.hash = tabId;
  };

  const renderTabContent = () => {
    switch (activeTab) {
      case 'general':
        return <GeneralSettingsTab />;
      case 'models':
        return <ModelSettingsTab />;
      case 'schedules':
        return <ScheduledTasksTab />;
      case 'plugins':
        return <BrowserPluginsTab />;
      case 'mcp':
        return (
          <div className="space-y-6">
            <McpServersTab />
            <McpBridgeTab />
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <div data-locale={currentLocale} className="flex min-h-screen bg-background text-foreground">
      {/* Vertical Navigation Bar */}
      <nav aria-label={t('options_nav_header')} className="w-56 shrink-0 border-r border-border bg-card">
        <div className="p-4">
          <h1 className="mb-6 px-2 text-xl font-bold text-foreground">{t('options_nav_header')}</h1>
          <ul className="space-y-1">
            {tabs.map(item => (
              <li key={item.id}>
                <Button
                  size="compact"
                  variant="ghost"
                  aria-current={activeTab === item.id ? 'page' : undefined}
                  onClick={() => handleTabClick(item.id)}
                  className={`flex w-full items-center justify-start gap-3 rounded-lg px-3 py-2 text-left text-base whitespace-nowrap ${
                    activeTab === item.id
                      ? 'bg-accent font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}>
                  <item.icon className="size-4 shrink-0" />
                  <span>{item.label}</span>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      </nav>

      {/* Main Content Area */}
      <main className="min-w-0 flex-1 p-8">
        <div className="mx-auto w-full max-w-(--breakpoint-lg)">
          <Suspense fallback={<div>{t('options_common_loading')}</div>}>{renderTabContent()}</Suspense>
        </div>
      </main>
    </div>
  );
};

export default withErrorBoundary(
  withSuspense(Options, <div>{t('options_common_loading')}</div>),
  <div>{t('options_common_errorOccurred')}</div>,
);
