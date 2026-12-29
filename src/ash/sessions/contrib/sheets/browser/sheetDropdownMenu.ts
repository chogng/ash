import { MenuActionViewItem } from '../../../../base/browser/ui/menu/menu.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Event } from '../../../../base/common/event.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { observableValue } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import type { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { artifactMenuPresentation } from '../../artifact/browser/widget/artifactContextMenu.js';
import { maxDropdownOptions, validOptionName, type DropdownOption, type SheetDropdown } from '../common/sheetDropdowns.js';
import { dropdownValues, joinDropdownValues } from '../common/dropdownValues.js';
import { addOption, dropdownColors, dropdownPresets, editOptions, presetsLabel, removeDropdown } from './dropdownOptions.js';
import { sheetMenuOptions } from './sheetContextMenu.js';
import { SheetMenuSearch, SheetMenuSearchItem } from './sheetMenuSearch.js';

export interface DropdownActions {
	edit(add: boolean): void;
	remove(): void;
}

export function dropdownCommands(actions: DropdownActions): IAction[] {
	return [
		{ id: 'sheet.dropdown.edit', label: editOptions, icon: Lxicon.settings, tooltip: '', enabled: true, run: () => actions.edit(false) },
		{ id: 'sheet.dropdown.remove', label: removeDropdown, icon: Lxicon.trash, tooltip: '', enabled: true, run: () => actions.remove() },
	];
}

class MultipleChoiceItem extends MenuActionViewItem {
	override runAction(): void { this.action.run(); }
}

export function showDropdown(menus: IContextMenuService, anchor: HTMLTextAreaElement, address: string,
	list: SheetDropdown, raw: string, actions: DropdownActions & {
		choose(value: string, option?: DropdownOption): void;
		preset(options: readonly DropdownOption[]): void;
	},
): void {
	const selected = observableValue(list, dropdownValues(list, raw));
	const options: IAction[] = list.options.map(({ label, color }, index) => ({
		id: 'sheet.dropdown.option.' + index, label, icon: Lxicon.circleFilled, iconColor: color, tooltip: '', enabled: true,
		get checked() { return selected.get().includes(label); },
		onDidChange: Event.map(selected.onDidChange, () => undefined),
		run() {
			const previous = selected.get();
			const next = list.multiple ? previous.includes(label) ? previous.filter(item => item !== label) : [...previous, label] : [label];
			selected.set(next);
			actions.choose(joinDropdownValues(next));
		},
	}));
	const presets = new SubmenuAction('sheet.dropdown.presets', presetsLabel, dropdownPresets.map((preset, index) => ({
		id: 'sheet.dropdown.preset.' + index, label: preset.label, tooltip: '', enabled: true,
		checked: list.options.length === preset.options.length && list.options.every((option, i) => option.label === preset.options[i].label && option.color === preset.options[i].color),
		run: () => actions.preset(preset.options),
	})), Lxicon.listUnordered);
	const canAdd = list.options.length < maxDropdownOptions;
	const root: IAction[] = [
		...options, new Separator(),
		{ id: 'sheet.dropdown.add', label: addOption, icon: Lxicon.addLarge, tooltip: '', enabled: canAdd, run: () => actions.edit(true) },
		presets, ...dropdownCommands(actions),
	];
	const search = new SheetMenuSearch('sheet.dropdown.search',
		localize({ bundle: 'ash.artifacts', key: 'sheetDropdownSearch' }, 'Find or add an option'), query => {
			if (!query) return root;
			const matches = options.filter(item => item.label.toLowerCase().includes(query.toLowerCase()));
			if (canAdd && validOptionName(query) && !matches.some(item => item.label.toLowerCase() === query.toLowerCase())) {
				matches.push({
					id: 'sheet.dropdown.create', label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownCreate' }, 'Add “{0}”', query),
					icon: Lxicon.addLarge, tooltip: '', enabled: true, run: () => actions.choose(list.multiple ? joinDropdownValues([...selected.get(), query]) : query,
						{ label: query, color: dropdownColors[list.options.length % dropdownColors.length].text }),
				});
			}
			return matches.length ? matches : [{ id: 'sheet.dropdown.noMatch', label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownNone' }, 'No matching options'), tooltip: '', enabled: false, run: () => { } }];
		});
	menus.showContextMenu({
		getAnchor: () => anchor.parentElement ?? anchor,
		menuTarget: { element: anchor, getExpandedTrigger: () => anchor },
		ariaLabel: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownOptions' }, 'Options for {0}', address),
		...artifactMenuPresentation(sheetMenuOptions, {
			getMenuClassName: () => 'ash-sheet-dropdown-menu',
			getActionViewItem: (action, view) => {
				if (action === search) return new SheetMenuSearchItem(search, view);
				if (list.multiple && options.includes(action)) return new MultipleChoiceItem(action, view);
				return undefined;
			},
		}),
		getActions: () => [search, ...root],
		getCheckedActionsRepresentation: action => list.multiple && options.includes(action) ? 'checkbox' : 'radio',
	});
}
