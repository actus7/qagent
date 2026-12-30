import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hideOverlay, isOverlayReceiverMissingError, showAgentPointer, showOverlay } from '../overlay/overlayMessaging';
import { runtimeStore } from '../state/runtimeStore';

const MISSING_RECEIVER = 'Could not establish connection. Receiving end does not exist.';
// Only the top frame draws the overlay; without a frameId every iframe that has a receiver would get it too.
const TOP_FRAME = { frameId: 0 };

describe('isOverlayReceiverMissingError', () => {
  it('detects the missing receiver error from an Error instance', () => {
    expect(isOverlayReceiverMissingError(new Error(MISSING_RECEIVER))).toBe(true);
  });

  it('detects the missing receiver error from a plain string or message-like object', () => {
    expect(isOverlayReceiverMissingError(MISSING_RECEIVER)).toBe(true);
    expect(isOverlayReceiverMissingError({ message: MISSING_RECEIVER })).toBe(true);
  });

  it('ignores unrelated errors and empty values', () => {
    expect(isOverlayReceiverMissingError(new Error('Tab was closed'))).toBe(false);
    expect(isOverlayReceiverMissingError({ message: 42 })).toBe(false);
    expect(isOverlayReceiverMissingError(undefined)).toBe(false);
  });
});

describe('showOverlay and hideOverlay', () => {
  const sendMessage = vi.fn(() => Promise.resolve());

  beforeEach(() => {
    sendMessage.mockClear();
    runtimeStore.getState().reset();
    vi.stubGlobal('chrome', { tabs: { sendMessage } });
  });

  it('shows the overlay with its driver and records the tab and driver', () => {
    showOverlay(7, 'claude', 'page_click');

    expect(sendMessage).toHaveBeenCalledWith(
      7,
      {
        type: 'qagent:overlay:show',
        driver: 'claude',
        pilotName: 'Claude',
        pilotText: expect.any(String),
        stopLabel: expect.any(String),
      },
      TOP_FRAME,
    );
    expect(sendMessage).toHaveBeenCalledWith(7, { type: 'qagent:overlay:status', text: 'page_click' }, TOP_FRAME);
    expect(runtimeStore.getState()).toMatchObject({ overlayVisible: true, overlayTabId: 7, overlayDriver: 'claude' });
  });

  it('hides the previous tab when the overlay moves to another tab', () => {
    showOverlay(7, 'claude', 'page_click');
    sendMessage.mockClear();

    showOverlay(9, 'codex', 'page_info');

    expect(sendMessage).toHaveBeenCalledWith(7, { type: 'qagent:overlay:hide' }, TOP_FRAME);
    expect(sendMessage).toHaveBeenCalledWith(
      9,
      expect.objectContaining({ type: 'qagent:overlay:show', driver: 'codex' }),
      TOP_FRAME,
    );
    expect(runtimeStore.getState().overlayTabId).toBe(9);
  });

  it('does not hide the tab again when the overlay stays on it', () => {
    showOverlay(7, 'claude', 'page_click');
    sendMessage.mockClear();

    showOverlay(7, 'claude', 'page_info');

    expect(sendMessage).not.toHaveBeenCalledWith(7, { type: 'qagent:overlay:hide' }, TOP_FRAME);
  });

  it('hides the overlay on its tab and clears the state', () => {
    showOverlay(7, 'claude', 'page_click');
    sendMessage.mockClear();

    hideOverlay();

    expect(sendMessage).toHaveBeenCalledWith(7, { type: 'qagent:overlay:hide' }, TOP_FRAME);
    expect(runtimeStore.getState()).toMatchObject({
      overlayVisible: false,
      overlayTabId: null,
      overlayDriver: 'qagent',
    });
  });

  it('sends the agent pointer to the top frame only', async () => {
    await showAgentPointer(7, 10, 20);

    expect(sendMessage).toHaveBeenCalledWith(7, { type: 'qagent:overlay:pointer', x: 10, y: 20 }, TOP_FRAME);
  });

  it('injects the receiver and sends again when the top frame has none', async () => {
    const executeScript = vi.fn(async () => []);
    vi.stubGlobal('chrome', {
      tabs: { sendMessage, get: async () => ({ url: 'https://example.com' }) },
      scripting: { executeScript },
    });
    sendMessage.mockRejectedValueOnce(new Error(MISSING_RECEIVER));

    showOverlay(7, 'claude', 'page_click');

    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(3));
    expect(executeScript).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenLastCalledWith(
      7,
      expect.objectContaining({ type: 'qagent:overlay:show' }),
      TOP_FRAME,
    );
  });

  it('ignores a missing tab', () => {
    showOverlay(null, 'qagent', 'Working');

    expect(sendMessage).not.toHaveBeenCalled();
    expect(runtimeStore.getState().overlayVisible).toBe(false);
  });
});
