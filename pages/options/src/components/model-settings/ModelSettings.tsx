import { t } from '@extension/i18n';
import { AgentNameEnum } from '@extension/storage';
import { AgentModelsSection } from './AgentModelsSection';
import { JevSection } from './JevSection';
import { ProviderSection } from './ProviderSection';
import { SECTION_CARD_CLASS } from './constants';
import { SpeechToTextSection } from './SpeechToTextSection';
import { useAgentModelSettings } from './useAgentModelSettings';
import { useProviderSettings } from './useProviderSettings';
import { useSpeechToTextSettings } from './useSpeechToTextSettings';

/** Options page "Models" tab: providers, per-agent model selection, speech-to-text, and the optional Jev shortcuts. */
export const ModelSettings = () => {
  const agentSettings = useAgentModelSettings();
  const providerSettings = useProviderSettings({
    onAgentModelsReset: agentSettings.reloadAgentModels,
    assignDefaultNavigatorModel: modelValue => agentSettings.assignModelIfUnset(AgentNameEnum.Navigator, modelValue),
  });
  const speechToText = useSpeechToTextSettings();

  return (
    <section className="space-y-6">
      <ProviderSection settings={providerSettings} />

      <AgentModelsSection
        availableModels={providerSettings.availableModels}
        catalogProviders={providerSettings.providersWithoutModels}
        onLoadCatalog={providerSettings.loadCatalogModels}
        agentSettings={agentSettings}
      />

      <SpeechToTextSection
        selectedModel={speechToText.selectedSpeechToTextModel}
        availableModels={providerSettings.availableModels}
        providers={providerSettings.providers}
        onModelChange={speechToText.handleSpeechToTextModelChange}
      />

      <details className={SECTION_CARD_CLASS}>
        <summary className="cursor-pointer text-left text-xl font-semibold text-foreground">
          {t('options_models_advanced_header')}
        </summary>
        <div className="mt-4">
          <JevSection />
        </div>
      </details>
    </section>
  );
};
