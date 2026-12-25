import type { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchFormDialog, type WorkbenchDialogHost, type WorkbenchFormDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { maxProjectNameLength } from '../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import './media/projectForm.css';

export function createProjectNameInput(parent: HTMLElement, label: HTMLLabelElement | string, value: string, readOnly = false): InputBox {
	const input = new InputBox(parent, {
		presentation: 'form', inputBoxStyles: defaultInputBoxStyles, readOnly,
		ariaLabel: typeof label === 'string' ? label : undefined,
		placeholder: typeof label === 'string' ? label : localize('projects.namePlaceholder', 'Name your project'),
	});
	input.element.classList.add('ash-project-name');
	input.value = value;
	input.inputElement.maxLength = maxProjectNameLength;
	if (typeof label !== 'string') {
		input.inputElement.id = generateUuid();
		label.htmlFor = input.inputElement.id;
	}
	return input;
}

export function createProjectFormDialog(
	container: HTMLElement, title: string, form: HTMLFormElement, options: WorkbenchFormDialogOptions,
	hostService: WorkbenchDialogHost | undefined,
): Dialog {
	return createWorkbenchFormDialog(container, title, form, {
		modal: false,
		closeOnBackdropClick: true,
		...options,
		extraClasses: ['ash-projects-dialog', ...(options.extraClasses ?? [])],
	}, hostService);
}
