import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import './media/projectForm.css';

export function createProjectFormDialog(
	container: HTMLElement,
	title: string,
	form: HTMLFormElement,
	actions: HTMLElement,
	options: { canClose: () => boolean; shouldConfirmDiscard: () => boolean; instructionsOnly?: boolean; withCreationDetails?: boolean; textContent?: boolean; },
): Dialog {
	return new Dialog(container, title, [], createWorkbenchDialogOptions({
		extraClasses: [
			'ash-projects-dialog',
			...(options.instructionsOnly ? ['ash-project-instructions-dialog'] : []),
			...(options.withCreationDetails ? ['ash-project-creation-dialog'] : []),
			...(options.textContent ? ['ash-project-text-dialog'] : []),
		],
		layout: 'form',
		modal: false,
		closeOnBackdropClick: true,
		disableDefaultAction: true,
		canClose: options.canClose,
		shouldConfirmDiscard: options.shouldConfirmDiscard,
		renderBody: body => body.append(form),
		renderFooter: footer => footer.append(actions),
	}));
}
