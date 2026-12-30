import { memo, useMemo } from 'react';
import type { AssistantAttachment } from '@extension/shared';
import type { assistantCopy } from '../lib/assistant-copy';
import type { AssistantWorkspace } from '../hooks/useAssistantWorkspace';
import ChatInput, { type SavedPrompt } from './ChatInput';
import ManagedPolicyNotice from './ManagedPolicyNotice';
import ModelControls from './ModelControls';
import PageContext from './PageContext';

interface ComposeAreaProps {
  copy: ReturnType<typeof assistantCopy>;
  workspace: AssistantWorkspace;
  hasConfiguredModels: boolean | null;
  showStopButton: boolean;
  isRecording: boolean;
  isProcessingSpeech: boolean;
  onSendMessage: (text: string, displayText?: string, attachments?: AssistantAttachment[]) => Promise<boolean>;
  onStopTask: () => void;
  /** Set while the agent waits for an answer to its question. */
  onAnswerQuestion?: (answer: string) => boolean;
  onMicToggle: () => void;
  onRegisterInputSetter: (setter: ((text: string) => void) | null) => void;
  /** Set when the open past session can be replayed; the replay runs through the /replay command. */
  replaySessionId: string | null;
  savedPrompts: SavedPrompt[];
  onNewChat: () => void;
  onCaptureScreenshot: () => Promise<string>;
  onSchedule: (prompt: string) => void;
}

function ComposeArea({
  copy,
  workspace,
  hasConfiguredModels,
  showStopButton,
  isRecording,
  isProcessingSpeech,
  onSendMessage,
  onStopTask,
  onAnswerQuestion,
  onMicToggle,
  onRegisterInputSetter,
  replaySessionId,
  savedPrompts,
  onNewChat,
  onCaptureScreenshot,
  onSchedule,
}: ComposeAreaProps) {
  const chatInputAction = useMemo(
    () =>
      showStopButton
        ? { type: 'stop' as const, onStopTask, onAnswer: onAnswerQuestion }
        : replaySessionId
          ? {
              type: 'replay' as const,
              historicalSessionId: replaySessionId,
              onReplay: (sessionId: string) => void onSendMessage(`/replay ${sessionId}`),
            }
          : { type: 'send' as const },
    [showStopButton, replaySessionId, onStopTask, onAnswerQuestion, onSendMessage],
  );

  const chatInputVoice = useMemo(
    () =>
      isProcessingSpeech
        ? ({ type: 'processing' } as const)
        : ({
            type: isRecording ? 'recording' : 'idle',
            onToggle: onMicToggle,
          } as const),
    [isProcessingSpeech, isRecording, onMicToggle],
  );

  return (
    <div className="assistant-compose-area">
      <PageContext
        tabs={workspace.tabs}
        selectedTabs={workspace.selectedTabs}
        onToggle={workspace.toggleTab}
        onUseActive={workspace.followActiveTab}
        followActive={workspace.followActive}
        disabled={showStopButton}
        copy={copy}
      />
      {workspace.error ? (
        <p className="text-xs text-destructive" role="alert">
          {workspace.error}
        </p>
      ) : null}
      <ManagedPolicyNotice />
      <ChatInput
        onSendMessage={onSendMessage}
        voice={chatInputVoice}
        disabled={!hasConfiguredModels}
        placeholder={onAnswerQuestion ? copy.questionPlaceholder : copy.composer}
        footer={<ModelControls copy={copy} workspace={workspace} showStopButton={showStopButton} />}
        action={chatInputAction}
        setContent={onRegisterInputSetter}
        mentionTabs={workspace.tabs}
        onMentionTab={workspace.addTab}
        savedPrompts={savedPrompts}
        onNewChat={onNewChat}
        onCaptureScreenshot={onCaptureScreenshot}
        onSchedule={onSchedule}
      />
      <p className="assistant-composer-caption">
        {workspace.mode === 'act' ? copy.actOnly : workspace.mode === 'plan' ? copy.planHint : copy.readOnly}
      </p>
    </div>
  );
}

export default memo(ComposeArea);
