import { h } from '../../base/browser/dom.js';
import { generateUuid } from '../../base/common/uuid.js';

interface SettingRowOptions {
	readonly presentation?: 'general' | 'field';
	readonly toggle?: boolean;
	readonly segmented?: boolean;
	readonly listItem?: boolean;
}

/** Shared row layout for configuration values and service-backed controls. */
export function createSettingRow(document: Document, options: SettingRowOptions = {}) {
	const field = options.presentation === 'field';
	const copy = h(document, 'div', { className: field ? 'ash-settings-field-copy' : 'ash-configuration-setting-copy' });
	const element = h(document, options.listItem ? 'li' : 'div', { className: field ? 'ash-settings-field-row' : 'ash-configuration-setting' }, copy);
	if (!field) {
		if (!options.listItem) element.setAttribute('role', 'group');
		if (options.toggle) element.classList.add('ash-configuration-toggle-setting');
		if (options.segmented) element.classList.add('ash-configuration-segmented-setting');
	}
	return { element, copy };
}

/** Use the visible title as the group name, including when a control owns the title. */
export function setSettingRowTitle(row: HTMLElement, title: Element): void {
	title.classList.add('ash-configuration-setting-title');
	if (row.localName === 'li') return;
	title.id ||= `settingRowTitle-${generateUuid()}`;
	row.setAttribute('aria-labelledby', title.id);
}
