import { h, stopEvent } from '../../../../../base/browser/dom.js';
import { Dialog } from '../../../../../base/browser/ui/dialog/dialog.js';
import { InputBox, searchBoxOptions } from '../../../../../base/browser/ui/inputbox/inputbox.js';
import { List } from '../../../../../base/browser/ui/list/listWidget.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import { defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions, type WorkbenchDialogHost } from '../../../../browser/parts/dialogs/dialog.js';
import '../media/sessionGroupDialog.css';

interface GroupChoice {
	readonly label: string;
	/** Null removes membership. An omitted ID opens the creation form. */
	readonly sectionId?: string | null;
}

export async function pickSessionGroup(container: HTMLElement, host: WorkbenchDialogHost | undefined, groups: readonly GroupChoice[], current: string | null): Promise<GroupChoice | undefined> {
	using store = new DisposableStore();
	const document = container.ownerDocument;
	const title = localize('sessions.list.moveToGroup', 'Move to group');
	const body = h(document, 'div');
	const list = store.add(new List<GroupChoice>(body, {
		ariaLabel: title, sizing: 'fit-content', scrollbarTabStop: false,
		renderItem: item => {
			const row = h(document, 'div', { className: 'ash-session-group-choice' });
			if (item.sectionId === undefined) appendIcon(Lxicon.addLarge, row);
			row.append(h(document, 'span', {}, item.label));
			if (item.sectionId === current) appendIcon(Lxicon.checkLarge, row);
			return row;
		},
	}));
	const label = localize('sessions.list.searchGroups', 'Search groups');
	const search = store.add(new InputBox(body, {
		...searchBoxOptions(body.ownerDocument), inputBoxStyles: defaultInputBoxStyles, type: 'search',
		ariaLabel: label, placeholder: label, role: 'combobox', ariaControls: list.element.id, ariaExpanded: true, ariaAutoComplete: 'list',
	}));
	body.prepend(search.element);
	const dialog = store.add(new Dialog(container, title, [], createWorkbenchDialogOptions({
		layout: 'form', extraClasses: ['ash-session-group-dialog'], disableDefaultAction: true, closeOnBackdropClick: true,
		renderBody: parent => parent.append(body),
	}, host)));
	let selected: GroupChoice | undefined;
	store.add(list.onDidAccept(({ item }) => {
		selected = item;
		void dialog.requestClose();
	}));
	store.add(list.onDidChangeActive(({ rowId }) => search.ariaActiveDescendant = rowId));
	store.add(search.onKeyDown(event => {
		if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		if (event.key === 'ArrowDown') list.focusNext(event);
		else if (event.key === 'ArrowUp') list.focusPrevious(event);
		else if (event.key === 'Enter') list.acceptActive(event);
		else return;
		stopEvent(event);
	}));
	const create = { label: localize('sessions.list.newGroup', 'New group…') };
	const choices = [
		{ label: localize('sessions.list.noGroup', 'No group'), sectionId: null },
		...groups,
	];
	const filterGroups = (value: string) => {
		const filter = value.trim().toLocaleLowerCase();
		list.items = filter ? [...choices.filter(item => item.label.toLocaleLowerCase().includes(filter)), create] : [create, ...choices];
		list.setSelection([list.items.findIndex(item => item.sectionId === current)]);
	};
	filterGroups('');
	store.add(search.onDidChange(filterGroups));
	await dialog.show();
	return selected;
}
