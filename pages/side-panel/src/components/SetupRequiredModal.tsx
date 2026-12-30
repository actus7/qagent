import type React from 'react';
import { FiX } from 'react-icons/fi';
import { t } from '@extension/i18n';
import { Button } from '@extension/ui';
import { Modal } from '@src/components/ui/modal';

interface SetupRequiredModalProps {
  onClose: () => void;
  onOpenSettings: () => void;
}

const SetupRequiredModal: React.FC<SetupRequiredModalProps> = ({ onClose, onOpenSettings }) => {
  return (
    <Modal labelledBy="setup-dialog-title" onClose={onClose} className="p-4">
      <div className="mb-2 flex items-center justify-between">
        <h2 id="setup-dialog-title" className="text-base font-semibold text-foreground">
          {t('setup_modal_title')}
        </h2>
        <Button
          variant="ghost"
          size="icon"
          onClick={onClose}
          className="size-8"
          aria-label={t('setup_modal_close_a11y')}>
          <FiX className="size-5" />
        </Button>
      </div>

      <p className="mb-4 text-sm text-muted-foreground">{t('setup_modal_description')}</p>

      <Button onClick={onOpenSettings} className="w-full">
        {t('welcome_openSettings')}
      </Button>
    </Modal>
  );
};

export default SetupRequiredModal;
