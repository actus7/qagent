import { t } from '@extension/i18n';
import { ProviderTypeEnum } from '@extension/storage';
import { PANEL_CLASS, SECTION_CARD_CLASS, SELECT_CLASS } from './constants';
import { NOTICE_CLASS } from '../notice';
import { ModelOptions } from './ModelOptions';
import type { AvailableModel, ProviderMap } from './types';

interface SpeechToTextSectionProps {
  selectedModel: string;
  availableModels: AvailableModel[];
  providers: ProviderMap;
  onModelChange: (modelValue: string) => void;
}

/** Speech-to-text card. Only Gemini models are offered. */
export function SpeechToTextSection({
  selectedModel,
  availableModels,
  providers,
  onModelChange,
}: SpeechToTextSectionProps) {
  const geminiModels = availableModels.filter(({ provider }) => providers[provider]?.type === ProviderTypeEnum.Gemini);
  const hasGeminiModels = geminiModels.length > 0;

  return (
    <div className={SECTION_CARD_CLASS}>
      <h2 className="mb-4 text-left text-xl font-semibold text-foreground">
        {t('options_models_speechToText_header')}
      </h2>
      <p className="mb-2 text-sm text-muted-foreground">{t('options_models_stt_desc')}</p>
      {!hasGeminiModels && <p className={`mb-4 ${NOTICE_CLASS}`}>{t('options_models_stt_requiresGemini')}</p>}

      <div className={PANEL_CLASS}>
        <div className="flex items-center">
          <label htmlFor="speech-to-text-model" className="w-24 text-sm font-medium text-foreground">
            {t('options_models_labels_model')}
          </label>
          <select
            id="speech-to-text-model"
            className={SELECT_CLASS}
            disabled={!hasGeminiModels}
            value={selectedModel}
            onChange={e => onModelChange(e.target.value)}>
            <option value="">{t('options_models_chooseModel')}</option>
            <ModelOptions models={geminiModels} />
          </select>
        </div>
      </div>
    </div>
  );
}
