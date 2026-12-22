import { App } from 'obsidian';
import { t } from '../../features/i18n/i18n';
import { ChoiceModal, ChoiceModalOption } from './ChoiceModal';

export class DeleteRecurringModal extends ChoiceModal {
  constructor(
    app: App,
    onPromote: () => void,
    onDeleteAll: () => void,
    onDeleteInstance?: () => void,
    instanceDate?: string,
    isGoogle: boolean = false
  ) {
    const options: ChoiceModalOption[] = [];
    if (onDeleteInstance && instanceDate) {
      options.push({
        name: t('modals.deleteRecurring.deleteInstance.name'),
        desc: t('modals.deleteRecurring.deleteInstance.description', { date: instanceDate }),
        buttonText: t('modals.deleteRecurring.deleteInstance.button'),
        onSelect: onDeleteInstance
      });
    }
    if (!isGoogle) {
      options.push({
        name: t('modals.deleteRecurring.promoteChildren.name'),
        desc: t('modals.deleteRecurring.promoteChildren.description'),
        buttonText: t('modals.deleteRecurring.promoteChildren.button'),
        onSelect: onPromote
      });
    }
    options.push({
      name: t('modals.deleteRecurring.deleteAll.name'),
      desc: t('modals.deleteRecurring.deleteAll.description'),
      buttonText: t('modals.deleteRecurring.deleteAll.button'),
      onSelect: onDeleteAll
    });

    super(app, {
      title: t('modals.deleteRecurring.title'),
      description: t('modals.deleteRecurring.description'),
      cancelText: t('modals.deleteRecurring.cancel'),
      options
    });
  }
}
