import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';

export class ProjectsWelcomePage extends Disposable {
	readonly element: HTMLElement;

	constructor(document: Document, onCreateProject: () => void) {
		super();
		this.element = h(document, 'div', { className: 'ash-projects-empty', properties: { hidden: true } },
			h(document, 'div', { className: 'ash-projects-illustration', attributes: { 'aria-hidden': 'true' } },
				h(document, 'span'), h(document, 'span'), h(document, 'span'),
			),
			h(document, 'h2', {}, localize('projects.noSelection', 'No project selected')),
			h(document, 'p', {}, localize('projects.welcomeDescription', 'Projects keep conversations, files, and instructions together.')),
		);
		this._register(new Button(this.element, {
			...defaultButtonStyles,
			label: localize('projects.newProject', 'New project'),
			presentation: 'primary',
			onClick: onCreateProject,
		}));
	}
}
