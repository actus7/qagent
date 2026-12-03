import { inferMode, isManagedProviderAllowed, resolveMode, type AssistantMode, type AssistantTaskOptions } from '@extension/shared';
import { jevStore } from '@extension/storage';
import { generateText } from 'ai';
import { createLogger } from '../log';
import { loadAssistantModel } from './assistant-model';
import { getManagedPolicy } from '../state/managedPolicyState';

const logger = createLogger('mode-classifier');

const SHORT_REPLY_WORDS = 3;
const LLM_TIMEOUT_MS = 8000;

const routerPrompt = (previous: AssistantMode) =>
  'You route messages sent to a browser assistant. Reply with exactly one word: act, plan or chat.\n' +
  'act: the user wants something done in the browser (go to a page or section, open, click, fill, submit, ' +
  'search, buy, download, log in, record or test a flow).\n' +
  'plan: the user wants a plan or a list of steps written down, not executed.\n' +
  'A question whose answer needs another page, section or item opened first (e.g. "how many lessons are in the ' +
  'last module?" asked from a dashboard) is act.\n' +
  'chat: a question, explanation, summary, comparison or opinion about what the open pages already show, or small ' +
  'talk.\n' +
  `The previous message used "${previous}"; a short follow-up such as "yes" or "continue" keeps it.`;

/**
 * Decides whether a message is answered from the pages (chat), planned (plan) or executed in the browser (act).
 * Cheap and certain first: the verb heuristic when it matched, then Jev when configured, then the user's own
 * model with a one-word reply. The heuristic's 'chat' default is only used when everything else is unavailable.
 */
export async function classifyMode(
  text: string,
  previous: AssistantMode,
  modelAgent: AssistantTaskOptions['modelAgent'],
): Promise<AssistantMode> {
  const guess = inferMode(text, previous);
  const isShortReply = text.trim().split(/\s+/).length <= SHORT_REPLY_WORDS;
  if (guess !== 'chat' || isShortReply) return guess;

  const jev = await jevStore.getConfig().catch(() => null);
  // An organisation that restricts providers must list Jev before message text is sent to it.
  const jevAllowed = isManagedProviderAllowed({ id: 'jev', type: 'jev' }, getManagedPolicy());
  if (jev?.apiKey && jevAllowed) {
    const jevMode = await resolveMode(text, previous, jev, error => logger.error('Jev mode inference failed:', error));
    if (jevMode) return jevMode;
  }

  try {
    const model = await loadAssistantModel(modelAgent);
    const reply = await generateText({
      model: model.model,
      ...model.settings,
      instructions: routerPrompt(previous),
      prompt: text,
      abortSignal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      maxRetries: 0,
    });
    const word = reply.text.toLowerCase().match(/\b(act|plan|chat)\b/)?.[1];
    if (word) return word as AssistantMode;
    logger.warning('Model mode reply was not one of act/plan/chat; using the heuristic');
  } catch (error) {
    logger.error('Model mode inference failed; using the heuristic:', error);
  }
  return guess;
}
