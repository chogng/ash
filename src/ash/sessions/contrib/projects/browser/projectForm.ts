import { h } from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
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
