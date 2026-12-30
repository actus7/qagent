import { useLayoutEffect, useRef, type ReactNode } from 'react';

import { cn } from '@src/lib/utils';

interface ModalProps {
  /** Id of the heading that names the dialog. */
  labelledBy: string;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}

/** Modal window on the native dialog, which traps the focus, closes on Escape and gives the focus back. */
export function Modal({ labelledBy, onClose, className, children }: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  // A layout effect closes the dialog before it leaves the page; only close() returns the focus to the opener.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={labelledBy}
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      className={cn(
        'm-auto max-h-[90%] w-[92%] max-w-sm overflow-y-auto rounded-xl border border-border bg-background text-card-foreground shadow-lg backdrop:bg-black/50 backdrop:backdrop-blur-xs',
        className,
      )}>
      {children}
    </dialog>
  );
}
