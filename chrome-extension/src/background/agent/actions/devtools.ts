// DevTools-style QA actions: request detail, emulation, network mocks and performance. All need the debugger engine.
import { ActionResult, type AgentContext } from '@src/background/agent/types';
import { t } from '@extension/i18n';
import type { z } from 'zod';
import { formatRequestDetail } from '../../browser/page-telemetry';
import { describeEmulation, hasEmulationSettings, type EmulationSettings } from '../../browser/page-emulation';
import { formatPerformanceReport } from '../../browser/page-performance';
import { Actors, ExecutionState } from '../event/types';
import { wrapUntrustedContent } from '../messages/utils';
import { Action } from './action';
import { actionErrorResult, actionFailedResult, engineUnsupportedResult } from './shared';
import {
  emulateActionSchema,
  getNetworkRequestActionSchema,
  measurePerformanceActionSchema,
  mockNetworkActionSchema,
} from './schemas';

async function okResult(context: AgentContext, msg: string, content = msg): Promise<ActionResult> {
  await context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_OK, msg);
  return new ActionResult({ extractedContent: content, includeInMemory: true });
}

export function createGetNetworkRequestAction(context: AgentContext) {
  return new Action(async (input: z.infer<typeof getNetworkRequestActionSchema.schema>) => {
    const intent = input.intent || t('act_getNetworkRequest_start', [String(input.id)]);
    context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, intent);
    const page = await context.browserContext.getCurrentPage();
    if (!page.readNetworkRequestDetail) return engineUnsupportedResult(context);
    const detail = await page.readNetworkRequestDetail(input.id);
    if (!detail) return actionErrorResult(context, t('act_getNetworkRequest_notFound', [String(input.id)]));
    return okResult(
      context,
      t('act_getNetworkRequest_ok', [String(input.id)]),
      wrapUntrustedContent(formatRequestDetail(detail)),
    );
  }, getNetworkRequestActionSchema);
}

export function createEmulateAction(context: AgentContext) {
  return new Action(async (input: z.infer<typeof emulateActionSchema.schema>) => {
    const page = await context.browserContext.getCurrentPage();
    if (!page.emulate || !page.resetEmulation) return engineUnsupportedResult(context);
    try {
      if (input.reset) {
        context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, input.intent || t('act_emulate_reset'));
        await page.resetEmulation();
        return okResult(context, t('act_emulate_reset'));
      }
      const settings: EmulationSettings = {
        network: input.network,
        cpuSlowdown: input.cpu_slowdown,
        colorScheme: input.color_scheme,
        reducedMotion: input.reduced_motion,
      };
      if (!hasEmulationSettings(settings)) return actionErrorResult(context, t('act_emulate_needInput'));
      const summary = describeEmulation(settings);
      context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, input.intent || t('act_emulate_start', [summary]));
      await page.emulate(settings);
      return okResult(context, t('act_emulate_ok', [summary]));
    } catch (error) {
      return actionFailedResult(context, error);
    }
  }, emulateActionSchema);
}

export function createMockNetworkAction(context: AgentContext) {
  return new Action(async (input: z.infer<typeof mockNetworkActionSchema.schema>) => {
    const page = await context.browserContext.getCurrentPage();
    if (!page.addNetworkMock || !page.clearNetworkMocks) return engineUnsupportedResult(context);
    try {
      if (input.clear) {
        context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, input.intent || t('act_mockNetwork_cleared'));
        await page.clearNetworkMocks();
        return okResult(context, t('act_mockNetwork_cleared'));
      }
      if (!input.url_pattern) return actionErrorResult(context, t('act_mockNetwork_needPattern'));
      const outcome = input.abort ? 'network error' : String(input.status);
      context.emitEvent(
        Actors.NAVIGATOR,
        ExecutionState.ACT_START,
        input.intent || t('act_mockNetwork_start', [input.url_pattern, outcome]),
      );
      const count = await page.addNetworkMock({
        urlPattern: input.url_pattern,
        status: input.status,
        body: input.body,
        contentType: input.content_type,
        abort: input.abort,
      });
      return okResult(context, t('act_mockNetwork_ok', [input.url_pattern, outcome, String(count)]));
    } catch (error) {
      return actionFailedResult(context, error);
    }
  }, mockNetworkActionSchema);
}

export function createMeasurePerformanceAction(context: AgentContext) {
  return new Action(async (input: z.infer<typeof measurePerformanceActionSchema.schema>) => {
    context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, input.intent || t('act_measurePerformance_start'));
    const page = await context.browserContext.getCurrentPage();
    if (!page.measurePerformance) return engineUnsupportedResult(context);
    try {
      const sample = await page.measurePerformance();
      return okResult(context, t('act_measurePerformance_ok'), wrapUntrustedContent(formatPerformanceReport(sample)));
    } catch (error) {
      return actionFailedResult(context, error);
    }
  }, measurePerformanceActionSchema);
}
