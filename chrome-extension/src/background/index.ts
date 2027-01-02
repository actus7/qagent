import 'webextension-polyfill';
import { createLogger } from './log';
import { browserEngine } from './state/browserSession';
import { registerTabListeners } from './listeners/tabs';
import { registerDebuggerListener } from './listeners/debugger';
import { registerRuntimeMessageListener } from './listeners/runtimeMessages';
import { registerSidePanelPortListener, setupSidePanelBehavior } from './port/sidePanelPort';
import { registerPanelForwarders } from './port/panelForwarding';
import { registerSettingsSync } from './services/settingsSync';
import { registerContextMenu } from './services/context-menu';
import { recoverInterruptedTask } from './task/runState';
import { registerTaskNotificationClicks } from './services/task-notifications';
import { loadManagedPolicy, registerManagedPolicyListener } from './services/managedPolicy';
import { registerMcpBridge } from './services/mcpBridge/client';
import { registerScheduleListeners } from './services/scheduling/register';
import { registerWorkflowRecording } from './services/workflowRecording';
import { registerDownloadListeners } from './services/downloads';
import { registerMonitorListeners } from './services/monitors';
import { reloadStaleWorker } from './staleWorker';

// Service-worker composition root. Chrome requires listeners to be registered synchronously at
// top level, so every register* call below runs during evaluation, never inside an async callback.
const logger = createLogger('background');

setupSidePanelBehavior();
registerTabListeners();
registerDebuggerListener();

logger.info('background loaded');
reloadStaleWorker().catch(error => logger.error('Could not check for a stale worker:', error));
logger.info('browser engine', browserEngine);

registerPanelForwarders();
registerSettingsSync();
registerRuntimeMessageListener();
registerSidePanelPortListener();
registerContextMenu();
registerScheduleListeners();
registerWorkflowRecording();
registerDownloadListeners();
registerMonitorListeners();

registerTaskNotificationClicks();

// Marks a task that the previous worker died during as interrupted, before any new task can start.
recoverInterruptedTask().catch(error => logger.error('Failed to recover the interrupted task:', error));

registerManagedPolicyListener();
void loadManagedPolicy();
registerMcpBridge();
