import { h } from '../../../../base/browser/dom.js';
import { Button, type ButtonPresentation } from '../../../../base/browser/ui/button/button.js';
import { SelectBox, type SelectOption } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { Switch } from '../../../../base/browser/ui/toggle/toggle.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import type { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import type { LearningPage, LearningSpace, LearningSummary, LearningView } from '../../../../platform/learning/common/learningService.js';
import { defaultButtonStyles, defaultSelectBoxStyles, defaultToggleStyles } from '../../../../platform/theme/browser/defaultStyles.js';

export function block(parent: HTMLElement, name = 'row'): HTMLElement {
	const element = h(parent.ownerDocument, 'div', { className: 'ash-learning-' + name });
	parent.append(element);
	return element;
}

export function note(parent: HTMLElement, text: string, name = 'note'): HTMLElement {
	const element = h(parent.ownerDocument, 'p', { className: 'ash-learning-' + name }, text);
	parent.append(element);
	return element;
}

export function heading(parent: HTMLElement, text: string): HTMLElement {
	const title = h(parent.ownerDocument, 'h3', { className: 'ash-learning-heading', attributes: { tabindex: '-1' } }, text);
	parent.append(title);
	return title;
}

export function sameSpace(left: LearningSpace, right: LearningSpace): boolean {
	return left.mode === right.mode && left.project === right.project;
}

export function spaceLabel(space: LearningSpace, projects: LearningView['projects']): string {
	const project = space.project === null ? localize('learning.personal', 'Personal') : projects.find(p => p.id === space.project)?.name ?? localize('learning.projectUnavailable', 'Unavailable project');
	const mode = space.mode === 'chat' ? localize('learning.chat', 'Chat') : localize('learning.code', 'Code');
	return localize('learning.scopeLabel', '{0} · {1}', project, mode);
}

export function outcomesLabel(usage: LearningPage['impact'], unknown = Math.max(0, usage.exposures - usage.helpful - usage.harmful)): string {
	return localize('learning.outcomes', 'Helpful {0} · Harmful {1} · Corrections {2} · Unknown {3}', usage.helpful, usage.harmful, usage.corrections, unknown);
}

export function stateLabel(summary: LearningSummary): string {
	if (summary.pending) return localize('learning.pending', 'Update ready for review');
	switch (summary.status) {
		case 'archived': return localize('learning.archived', 'Archived');
		case 'enabled': return localize('learning.enabled', 'Enabled');
		case 'suggested': return localize('learning.suggested', 'Suggested skill');
		case 'exploring': return localize('learning.exploring', 'Needs verification');
		case 'current': return localize('learning.current', 'Current');
	}
}

/** A single render owns its controls, event handlers and any open pickers. */
export class LearningControls extends Disposable {
	constructor(private readonly context: IContextViewService) { super(); }

	button(parent: HTMLElement, label: string, run: () => void, presentation: ButtonPresentation = 'secondary', icon?: Icon): Button {
		return this._register(new Button(parent, { ...defaultButtonStyles, label, presentation, icon, onClick: run }));
	}

	picker(parent: HTMLElement, label: string, options: readonly SelectOption[], value: string, change: (value: string) => void): SelectBox {
		const picker = this._register(new SelectBox(parent, {
			ariaLabel: label, options, selectedValue: value, contextViewProvider: this.context, presentation: 'field',
		}, defaultSelectBoxStyles));
		this._register(picker.onDidSelect(item => change(item.value)));
		return picker;
	}

	toggle(parent: HTMLElement, title: string, description: string, checked: boolean, change: (value: boolean) => void): Switch {
		const row = block(parent, 'setting');
		const label = block(row, 'copy');
		note(label, title, 'label');
		const help = note(label, description);
		const control = this._register(new Switch(row, { ...defaultToggleStyles, ariaLabel: title, checked, onChange: change }));
		control.input.setAttribute('aria-description', help.textContent ?? '');
		return control;
	}
}
