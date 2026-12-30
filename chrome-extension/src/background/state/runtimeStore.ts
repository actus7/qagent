import { createStore } from 'zustand/vanilla';
import type { Executor } from '../agent/executor';
import type { OverlayMode } from '../overlay/overlayMessaging';
import { DEFAULT_OVERLAY_DRIVER, type OverlayDriver } from '../overlay/overlayDriver';

/** The running task a side panel started. `port` is the panel that started it, null once that panel closed. */
export interface PanelTask {
  taskId: string;
  port: chrome.runtime.Port | null;
}

interface RuntimeState {
  currentExecutor: Executor | null;
  // One per open side panel: each browser window can have its own.
  panelPorts: ReadonlySet<chrome.runtime.Port>;
  panelTask: PanelTask | null;
  overlayStatusText: string | null;
  overlayVisible: boolean;
  overlayMode: OverlayMode;
  // The tab the overlay sits on, and who drives it. Kept so reloads and the side panel restore the same look.
  overlayTabId: number | null;
  overlayDriver: OverlayDriver;
}

interface RuntimeActions {
  setExecutor: (executor: Executor | null) => void;
  addPanelPort: (port: chrome.runtime.Port) => void;
  removePanelPort: (port: chrome.runtime.Port) => void;
  setPanelTask: (task: PanelTask | null) => void;
  setOverlayStatusText: (status: string | null) => void;
  setOverlayVisible: (visible: boolean) => void;
  setOverlayMode: (mode: OverlayMode) => void;
  setOverlayTabId: (tabId: number | null) => void;
  setOverlayDriver: (driver: OverlayDriver) => void;
  resetOverlay: () => void;
  reset: () => void;
}

type RuntimeStore = RuntimeState & RuntimeActions;

const initialState: RuntimeState = {
  currentExecutor: null,
  panelPorts: new Set(),
  panelTask: null,
  overlayStatusText: null,
  overlayVisible: false,
  overlayMode: 'running',
  overlayTabId: null,
  overlayDriver: DEFAULT_OVERLAY_DRIVER,
};

export const runtimeStore = createStore<RuntimeStore>()(set => ({
  ...initialState,
  setExecutor: currentExecutor => set({ currentExecutor }),
  addPanelPort: port => set(state => ({ panelPorts: new Set([...state.panelPorts, port]) })),
  removePanelPort: port => set(state => ({ panelPorts: new Set([...state.panelPorts].filter(open => open !== port)) })),
  setPanelTask: panelTask => set({ panelTask }),
  setOverlayStatusText: overlayStatusText => set({ overlayStatusText }),
  setOverlayVisible: overlayVisible => set({ overlayVisible }),
  setOverlayMode: overlayMode => set({ overlayMode }),
  setOverlayTabId: overlayTabId => set({ overlayTabId }),
  setOverlayDriver: overlayDriver => set({ overlayDriver }),
  resetOverlay: () =>
    set({
      overlayVisible: false,
      overlayStatusText: null,
      overlayMode: 'running',
      overlayTabId: null,
      overlayDriver: DEFAULT_OVERLAY_DRIVER,
    }),
  reset: () => set({ ...initialState }),
}));

export function isPanelConnected(): boolean {
  return runtimeStore.getState().panelPorts.size > 0;
}
