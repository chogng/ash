import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import './searchDialog.css';

export const searchDialogPresentation = {
	disableCloseButton: true,
	disableDefaultAction: true,
	closeOnBackdropClick: true,
};

export function renderSearchHeader(content: HTMLElement, resources: DisposableStore, ariaLabel: string, placeholder: string, close: () => void): HTMLInputElement {
	content.classList.add('ash-sessions-search-content');
	const header = h(content.ownerDocument, 'header', { className: 'ash-sessions-search-header' });
	const search = resources.add(new SessionsSearchBox(header, ariaLabel, { variant: 'embedded', placeholder }));
	resources.add(new Button(header, {
		...defaultButtonStyles,
		label: localize('sessions.search.close', 'Close'),
		icon: Lxicon.closeLarge,
		iconOnly: true,
		presentation: 'secondary',
		onClick: close,
	}));
	content.prepend(header);
	return search.inputElement;
}
