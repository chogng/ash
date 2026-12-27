import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions, type WorkbenchDialogHost } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import './searchDialog.css';

interface SessionsSearchDialogOptions {
	readonly title: string;
	readonly placeholder: string;
	readonly ariaLabel: string;
	readonly className: string;
	readonly hostService?: WorkbenchDialogHost;
}

/** The dialog owns the search field. Callers provide the results and handle queries. */
export class SessionsSearchDialog extends Dialog {
	readonly input: HTMLInputElement;

	constructor(container: HTMLElement, content: HTMLElement, options: SessionsSearchDialogOptions) {
		super(container, options.title, [], createWorkbenchDialogOptions({
			extraClasses: ['ash-sessions-search-shell', options.className],
			disableCloseButton: true,
			disableDefaultAction: true,
			closeOnBackdropClick: true,
			renderBody: body => body.append(content),
		}, options.hostService));
		const document = container.ownerDocument;
		content.classList.add('ash-sessions-search-content');
		const header = h(document, 'header', { className: 'ash-sessions-search-header' });
		this.input = this._register(new SessionsSearchBox(header, options.ariaLabel, { variant: 'embedded', placeholder: options.placeholder })).inputElement;
		this._register(new Button(header, {
			...defaultButtonStyles,
			label: localize('sessions.search.close', 'Close'),
			icon: Lxicon.close,
			iconOnly: true,
			presentation: 'secondary',
			onClick: () => this.requestClose(),
		}));
		content.prepend(header);
	}
}
