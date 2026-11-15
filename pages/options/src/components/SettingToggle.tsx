import type { ReactNode } from 'react';

const toggleClass =
  "peer h-6 w-11 rounded-full bg-input peer-checked:bg-primary peer-focus:ring-4 peer-focus:ring-ring peer-focus:outline-hidden after:absolute after:top-[2px] after:left-[2px] after:size-5 after:rounded-full after:border after:border-input after:bg-card after:transition-all after:content-[''] peer-checked:after:translate-x-full peer-checked:after:border-card";

interface SettingToggleProps {
  id: string;
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  /** Optional extra content under the description, e.g. a test button. */
  children?: ReactNode;
}

/** One on/off setting: title and description on the left, switch on the right. */
export const SettingToggle = ({
  id,
  title,
  description,
  checked,
  disabled = false,
  onChange,
  children,
}: SettingToggleProps) => (
  <div className="flex items-center justify-between gap-4">
    <div>
      <h3 className="text-base font-medium text-foreground">{title}</h3>
      <p className="text-sm font-normal text-muted-foreground">{description}</p>
      {children}
    </div>
    <div className="relative inline-flex cursor-pointer items-center">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={e => onChange(e.target.checked)}
        className="peer sr-only"
      />
      <label htmlFor={id} className={`${toggleClass} ${disabled ? 'cursor-not-allowed opacity-60' : ''}`}>
        <span className="sr-only">{title}</span>
      </label>
    </div>
  </div>
);
