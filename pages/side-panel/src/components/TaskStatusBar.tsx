import { FiPause, FiPlay } from 'react-icons/fi';
import type { AssistantMode } from '@extension/shared';
import type { assistantCopy } from '../lib/assistant-copy';
import type { AgentEvent } from '../types/event';

interface TaskStatusBarProps {
  copy: ReturnType<typeof assistantCopy>;
  mode: AssistantMode;
  /** False while no pausable task runs: the mode is not known yet, or a CLI agent drives, which cannot be paused. */
  canPause: boolean;
  isPaused: boolean;
  isStopping: boolean;
  lastEvent: AgentEvent | null;
  onTogglePause: () => void;
  onTakeOver: () => void;
}

export default function TaskStatusBar({
  copy,
  mode,
  canPause,
  isPaused,
  isStopping,
  lastEvent,
  onTogglePause,
  onTakeOver,
}: TaskStatusBarProps) {
  // Without the limit: "1/100" reads as progress, but 100 is only where the task would be stopped.
  const stepLabel =
    lastEvent && lastEvent.data.maxSteps > 0
      ? `${copy.step} ${Math.min(lastEvent.data.step + 1, lastEvent.data.maxSteps)}`
      : null;
  const showPause = canPause && !isStopping;
  const showTakeOver = showPause && !isPaused;

  return (
    <div className="assistant-task-status" role="status">
      <span className={isPaused ? 'assistant-status-dot' : 'assistant-loading-dot'} />
      <div>
        <strong>{isStopping ? copy.stopping : isPaused ? copy.paused : copy.working}</strong>
        <span>{lastEvent?.data.details || (mode === 'act' ? copy.actHint : copy.readOnly)}</span>
      </div>
      {stepLabel ? <small className="whitespace-nowrap">{stepLabel}</small> : null}
      {showTakeOver ? (
        <button
          type="button"
          className="shrink-0 rounded-md border border-amber-500/60 px-2 py-1 text-xs hover:bg-amber-500/10"
          onClick={onTakeOver}>
          {copy.takeOver}
        </button>
      ) : null}
      {showPause ? (
        <button
          type="button"
          title={isPaused ? copy.resume : copy.pause}
          aria-label={isPaused ? copy.resume : copy.pause}
          onClick={onTogglePause}>
          {isPaused ? <FiPlay /> : <FiPause />}
        </button>
      ) : null}
    </div>
  );
}
