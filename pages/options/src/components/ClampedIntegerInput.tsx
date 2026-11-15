import { useState } from 'react';

const clampInteger = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

interface ClampedIntegerInputProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onCommit: (value: number) => void;
}

/** Number input that edits a local draft and clamps only on blur or Enter, so the user can type freely. */
export const ClampedIntegerInput = ({ id, label, value, min, max, step, onCommit }: ClampedIntegerInputProps) => {
  const [draft, setDraft] = useState(String(value));
  // Adopt external changes (e.g. settings reloaded) during render instead of in an effect.
  const [syncedValue, setSyncedValue] = useState(value);
  if (value !== syncedValue) {
    setSyncedValue(value);
    setDraft(String(value));
  }

  const commit = () => {
    const parsed = Number.parseInt(draft, 10);
    if (Number.isNaN(parsed)) {
      setDraft(String(value));
      return;
    }
    const clamped = clampInteger(parsed, min, max);
    setDraft(String(clamped));
    if (clamped !== value) {
      onCommit(clamped);
    }
  };

  return (
    <>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={e => {
          // Enter commits through blur, so the value is saved once.
          if (e.key === 'Enter') {
            e.currentTarget.blur();
          }
        }}
        className="w-20 rounded-md border border-input bg-card px-3 py-2 text-foreground"
      />
    </>
  );
};
