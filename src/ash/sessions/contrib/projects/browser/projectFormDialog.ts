import { h } from '../../../../base/browser/dom.js';
import type { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchFormDialog, type WorkbenchDialogHost, type WorkbenchFormDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { maxProjectNameLength, projectNameLabel } from '../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import './media/projectForm.css';

export function createProjectNameInput(parent: HTMLElement, value: string, readOnly = false): InputBox {
	const label = h(parent.ownerDocument, 'label', {}, readOnly ? projectNameLabel() : localize('projects.nameLabel', 'What are you working on?'));
	parent.append(label);
	const input = new InputBox(parent, {
		presentation: 'form', inputBoxStyles: defaultInputBoxStyles, readOnly,
		placeholder: localize('projects.namePlaceholder', 'Name your project'),
	});
	input.element.classList.add('ash-project-name');
	input.value = value;
	input.inputElement.maxLength = maxProjectNameLength;
	input.inputElement.id = generateUuid();
	label.htmlFor = input.inputElement.id;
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
