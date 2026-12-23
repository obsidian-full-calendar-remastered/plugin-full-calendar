import { App } from 'obsidian';
import { t } from '../../features/i18n/i18n';
import { ChoiceModal } from './ChoiceModal';

export class RescheduleRecurringModal extends ChoiceModal {
  constructor(
    app: App,
    onRescheduleInstance: () => void,
    onRescheduleSequence: () => void,
    instanceDate?: string
  ) {
    super(app, {
      title: t('modals.rescheduleRecurring.title'),
      description: t('modals.rescheduleRecurring.description'),
      cancelText: t('modals.rescheduleRecurring.cancel'),
      options: [
        {
          name: t('modals.rescheduleRecurring.rescheduleInstance.name'),
          desc: instanceDate
            ? t('modals.rescheduleRecurring.rescheduleInstance.description', {
                date: instanceDate
              })
            : t('modals.rescheduleRecurring.rescheduleInstance.descriptionNoDate'),
          buttonText: t('modals.rescheduleRecurring.rescheduleInstance.button'),
          onSelect: onRescheduleInstance
        },
        {
          name: t('modals.rescheduleRecurring.rescheduleSequence.name'),
          desc: t('modals.rescheduleRecurring.rescheduleSequence.description'),
          buttonText: t('modals.rescheduleRecurring.rescheduleSequence.button'),
          onSelect: onRescheduleSequence
        }
      ]
    });
  }
}
