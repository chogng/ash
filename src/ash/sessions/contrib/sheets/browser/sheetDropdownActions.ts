import type { SheetEditorWidget } from './sheetEditorWidget.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ArtifactMenuInput } from '../../artifact/browser/artifactActionViewItems.js';
import { artifactMenuPresentation } from '../../artifact/browser/artifactContextMenu.js';
import { localize } from '../../../../nls.js';
import { createDropdown, editDropdown, type DropdownOption, maxDropdownOptions, validOptionName, type SheetDropdown, type DropdownError, dropdownValues, joinDropdownValues, dropdownProblem } from '../common/sheetDropdowns.js';
import { sheetAccentColors, pickSheetColor, sheetMenuOptions } from './sheetMenu.js';
import { MenuActionViewItem } from '../../../../base/browser/ui/menu/menu.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Event } from '../../../../base/common/event.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { observableValue } from '../../../../base/common/observable.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { dropdownLabel, invalidRange } from './sheetLabels.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { DropdownMenu } from '../../../../base/browser/ui/dropdown/dropdown.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Switch } from '../../../../base/browser/ui/toggle/toggle.js';
import type { Icon } from '../../../../base/common/icon.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { cellName, type SheetRange, parseSheetRange } from '../common/sheetCells.js';
import type { Worksheet } from '../common/worksheet.js';
import { sheetRangeInput, sheetSelect, showSheetDialog } from './sheetForm.js';

const editOptions = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownEdit' }, 'Edit options');
const addOption = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownAdd' }, 'Add option');
const removeDropdown = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownRemove' }, 'Remove dropdown');
const presetsLabel = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownPresets' }, 'Presets');
const optionName = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownName' }, 'Option name');

const dropdownErrors: Record<DropdownError, string> = {
	conflict: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownConflict' }, 'This range overlaps another dropdown. Choose a different range.'),
	formula: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownFormula' }, 'Choose cells without formulas.'),
	limit: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownLimit' }, 'A dropdown can have up to 100 options.'),
	invalid: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownInvalid' }, 'Choose a valid range with at least one data row and one option.'),
	name: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownInvalidName' }, 'Enter a single-line option name that does not start with =.'),
	duplicate: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownDuplicate' }, 'Each option needs a different name.'),
};

const [red, orange, yellow, green, teal, blue, purple] = sheetAccentColors;
const dropdownColors = [
	{ label: localize({ bundle: 'ash.artifacts', key: 'sheetGray' }, 'Gray'), text: '#818181' },
	...sheetAccentColors,
];

const dropdownPresets: readonly { label: string; options: DropdownOption[]; }[] = [
	{
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownStatus' }, 'Status'),
		options: [
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownNotStarted' }, 'Not started'), color: dropdownColors[0].text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownProgress' }, 'In progress'), color: blue.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownBlocked' }, 'Blocked'), color: red.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownDone' }, 'Done'), color: green.text },
		],
	},
	{
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownPriority' }, 'Priority'),
		options: [
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownLow' }, 'Low'), color: teal.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownMedium' }, 'Medium'), color: yellow.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownHigh' }, 'High'), color: red.text },
		],
	},
	{
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownYesNo' }, 'Yes / No'),
		options: [
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownYes' }, 'Yes'), color: green.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownNo' }, 'No'), color: red.text },
		],
	},
	{
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownApproval' }, 'Approval'),
		options: [
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownPending' }, 'Pending'), color: purple.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownApproved' }, 'Approved'), color: green.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownRejected' }, 'Rejected'), color: red.text },
		],
	},
	{
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownHealth' }, 'Health'),
		options: [
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownOnTrack' }, 'On track'), color: green.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownAtRisk' }, 'At risk'), color: yellow.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownOffTrack' }, 'Off track'), color: red.text },
		],
	},
	{
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownSize' }, 'Size'),
		options: ['S', 'M', 'L', 'XL'].map((label, index) => ({ label, color: [blue, orange, teal, yellow][index].text })),
	},
];

export function dropdownCommands(editor: SheetEditorWidget): IAction[] {
	return [
		{ id: 'sheet.dropdown.edit', label: editOptions, icon: Lxicon.settings, tooltip: '', enabled: true, run: () => editor.editDropdownList(false) },
		{ id: 'sheet.dropdown.remove', label: removeDropdown, icon: Lxicon.trash, tooltip: '', enabled: true, run: () => editor.removeDropdown() },
	];
}

class MultipleChoiceItem extends MenuActionViewItem {
	override runAction(): void { this.action.run(); }
}

export function showDropdown(editor: SheetEditorWidget, accessor: ServicesAccessor): void {
	if (editor.selectionProtected) return;
	const { source } = editor;
	if (!editor.currentDropdown) {
		const next = createDropdown(source.sheet, editor.range, dropdownPresets.map(preset => preset.options));
		if (typeof next === 'string') {
			accessor.get(INotificationService).warn(dropdownErrors[next]);
			return;
		}
		editor.change(() => source.replaceSheet(editDropdown(source.sheet, undefined, next)));
	}
	const list = editor.currentDropdown;
	if (!list) return;
	const cell = editor.activeCell.get();
	if (list.header && list.range.top === cell.row) {
		void editor.editDropdownList(false);
		return;
	}
	const anchor = editor.grid.activeInput;
	if (!anchor) return;
	const current = () => !editor.isDisposed && editor.currentDropdown === list && editor.activeCell.get() === cell;
	const choose = (value: string, option?: DropdownOption) => {
		if (!current()) return;
		if (option) {
			if (!editor.canEditRange(list.range)) return;
			const next = { ...list, options: [...list.options, option] };
			editor.change(() => source.replaceSheet(editDropdown(source.sheet, list, next, undefined, { cell, value })));
		} else if (value !== editor.raw) editor.change(() => source.setCell(cell.row, cell.column, value));
		if (!list.multiple || option) anchor.focus({ preventScroll: true });
	};
	const selected = observableValue(list, dropdownValues(list, editor.raw));
	const options: IAction[] = list.options.map(({ label, color }, index) => ({
		id: 'sheet.dropdown.option.' + index, label, icon: Lxicon.circleFilled, iconColor: color, tooltip: '', enabled: true,
		get checked() { return selected.get().includes(label); },
		onDidChange: Event.map(selected.onDidChange, () => undefined),
		run() {
			const previous = selected.get();
			const next = list.multiple ? previous.includes(label) ? previous.filter(item => item !== label) : [...previous, label] : [label];
			selected.set(next);
			choose(joinDropdownValues(next));
		},
	}));
	const presets = new SubmenuAction('sheet.dropdown.presets', presetsLabel, dropdownPresets.map((preset, index) => ({
		id: 'sheet.dropdown.preset.' + index, label: preset.label, tooltip: '', enabled: true,
		checked: list.options.length === preset.options.length && list.options.every((option, i) => option.label === preset.options[i].label && option.color === preset.options[i].color),
		run: () => {
			if (!current() || !editor.canEditRange(list.range)) return;
			editor.change(() => source.replaceSheet(editDropdown(source.sheet, list, { ...list, options: preset.options })));
			editor.runGridCommand('sheet.dropdown');
		},
	})), Lxicon.listUnordered);
	const canAdd = list.options.length < maxDropdownOptions;
	const root: IAction[] = [
		...options, new Separator(),
		{ id: 'sheet.dropdown.add', label: addOption, icon: Lxicon.addLarge, tooltip: '', enabled: canAdd, run: () => editor.editDropdownList(true) },
		presets, ...dropdownCommands(editor),
	];
	const search = new ArtifactMenuInput('sheet.dropdown.search',
		localize({ bundle: 'ash.artifacts', key: 'sheetDropdownSearch' }, 'Find or add an option'), query => {
			if (!query) return root;
			const matches = options.filter(item => item.label.toLowerCase().includes(query.toLowerCase()));
			if (canAdd && validOptionName(query) && !matches.some(item => item.label.toLowerCase() === query.toLowerCase())) {
				matches.push({
					id: 'sheet.dropdown.create', label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownCreate' }, 'Add “{0}”', query),
					icon: Lxicon.addLarge, tooltip: '', enabled: true, run: () => choose(list.multiple ? joinDropdownValues([...selected.get(), query]) : query,
						{ label: query, color: dropdownColors[list.options.length % dropdownColors.length].text }),
				});
			}
			return matches.length ? matches : [{ id: 'sheet.dropdown.noMatch', label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownNone' }, 'No matching options'), tooltip: '', enabled: false, run: () => { } }];
		});
	accessor.get(IContextMenuService).showContextMenu({
		getAnchor: () => anchor.parentElement ?? anchor,
		menuTarget: { element: anchor, getExpandedTrigger: () => anchor },
		ariaLabel: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownOptions' }, 'Options for {0}', cellName(cell)),
		...artifactMenuPresentation(sheetMenuOptions, {
			getMenuClassName: () => 'ash-sheet-dropdown-menu',
			getActionViewItem: (action, view) => {
				if (list.multiple && options.includes(action)) return new MultipleChoiceItem(action, view);
				return undefined;
			},
		}),
		getActions: () => [search, ...root],
		getCheckedActionsRepresentation: action => list.multiple && options.includes(action) ? 'checkbox' : 'radio',
	});
}

interface DraftOption { label: string; color: string; original?: string; }
interface DropdownResult { list: SheetDropdown; renamed: Map<string, string>; }

export async function editDropdownOptions(accessor: ServicesAccessor, owner: HTMLElement, sheet: Worksheet, selection: SheetRange,
	list: SheetDropdown, add: boolean,
): Promise<DropdownResult | undefined> {
	using store = new DisposableStore();
	const doc = owner.ownerDocument;
	const menus = accessor.get(IContextMenuService);
	const instantiation = accessor.get(IInstantiationService);
	const form = h(doc, 'form', { className: 'ash-sheet-format-form' });
	const cells = sheetRangeInput(store, form, list.range, selection);
	const toggles = h(doc, 'div', { className: 'ash-sheet-dropdown-toggles' });
	const header = store.add(new Switch(toggles, {
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownHeader' }, 'Header row'), checked: !!list.header,
	}));
	const multiple = store.add(new Switch(toggles, {
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownMultiple' }, 'Multiple options'), checked: !!list.multiple,
	}));
	const sync = () => {
		const area = parseSheetRange(cells.value);
		header.enabled = !!area && area.top !== area.bottom;
		if (!header.enabled) header.checked = false;
	};
	store.add(cells.onDidChange(sync));
	sync();
	const custom = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownCustom' }, 'Custom');
	form.append(toggles);
	const initial = dropdownPresets.findIndex(preset => preset.options.length === list.options.length
		&& preset.options.every(({ label, color }, i) => list.options[i].label === label && list.options[i].color === color));
	const preset = sheetSelect(store, form, presetsLabel,
		[{ value: '-1', label: custom }, ...dropdownPresets.map(({ label }, index) => ({ value: String(index), label }))], String(initial));
	const options = h(doc, 'div', { className: 'ash-sheet-dropdown-options' });
	// The dialog is mounted outside the editor. Keep Alt+Up/Down local to the option list.
	store.add(accessor.get(IContextKeyService).getContextKeyService(owner).createScoped(options));
	const rows = store.add(new DisposableStore());
	const error = h(doc, 'div', { attributes: { role: 'alert' } });
	const footer = h(doc, 'div', { className: 'ash-sheet-dropdown-add' });
	form.append(options, footer, error);
	const original = () => list.options.map(option => ({ ...option, original: option.label }));
	let draft: DraftOption[] = original();
	const customEdit = () => { preset.value = '-1'; error.textContent = ''; };
	const append = () => {
		if (draft.length >= maxDropdownOptions) return;
		draft.push({ label: '', color: dropdownColors[draft.length % dropdownColors.length].text });
		customEdit();
		render(draft.length - 1);
	};
	const plus = store.add(new Button(footer, { ...defaultButtonStyles, size: 'small', label: addOption, icon: Lxicon.addLarge, onClick: append }));
	const move = (from: number, to: number) => {
		if (to < 0 || to >= draft.length || from === to) return;
		draft.splice(to, 0, draft.splice(from, 1)[0]);
		customEdit();
		render(to);
	};
	const colorLabel = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownColor' }, 'Option color');
	const up = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownUp' }, 'Move option up');
	const down = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownDown' }, 'Move option down');
	const remove = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownDelete' }, 'Delete option');
	function render(focus?: number): void {
		rows.clear();
		options.replaceChildren();
		plus.enabled = draft.length < maxDropdownOptions;
		draft.forEach((option, index) => {
			const row = h(doc, 'div', { className: 'ash-sheet-dropdown-option' });
			options.append(row);
			const button = (icon: Icon, label: string, onClick?: () => void, enabled = true) => rows.add(new Button(row, {
				...defaultButtonStyles, icon, iconOnly: true, label, title: label, ariaLabel: label + ' ' + (index + 1), size: 'small', onClick, enabled,
			}));
			const applyColor = (color: string) => {
				option.color = color;
				swatch.element.style.setProperty('--ash-sheet-option-color', color);
				customEdit();
			};
			const swatch = button(Lxicon.circleFilled, colorLabel);
			rows.add(new DropdownMenu(swatch.element, () => [
				...dropdownColors.map(({ label, text }, i) => ({
					id: 'sheet.dropdown.color.' + i, label, icon: Lxicon.circleFilled, iconColor: text, tooltip: '', enabled: true,
					checked: option.color === text, run: () => applyColor(text),
				})),
				new Separator(),
				{
					id: 'sheet.dropdown.color.custom', label: localize({ bundle: 'ash.artifacts', key: 'sheetCustomColor' }, 'Custom color…'),
					icon: Lxicon.symbolColor, tooltip: '', enabled: true, run: async () => {
						const color = await instantiation.invokeFunction(pickSheetColor, owner, 'dropdown', option.color);
						if (color && swatch.element.isConnected) applyColor(color);
					}
				},
			], {
				showContextMenu: delegate => menus.showContextMenu({
					...delegate, ...artifactMenuPresentation(sheetMenuOptions, delegate),
					getCheckedActionsRepresentation: () => 'radio',
				}),
			}));
			swatch.element.style.setProperty('--ash-sheet-option-color', option.color);
			const name = rows.add(new InputBox(row, { inputBoxStyles: defaultInputBoxStyles, presentation: 'field', ariaLabel: optionName + ' ' + (index + 1), placeholder: optionName }));
			name.value = option.label;
			rows.add(name.onDidChange(value => { option.label = value; customEdit(); }));
			rows.add(addDisposableListener(name.inputElement, 'keydown', event => {
				if (!event.altKey || event.isComposing || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
				event.preventDefault();
				move(index, index + (event.key === 'ArrowUp' ? -1 : 1));
			}));
			button(Lxicon.arrowUp, up, () => move(index, index - 1), index > 0);
			button(Lxicon.arrowDown, down, () => move(index, index + 1), index + 1 < draft.length);
			button(Lxicon.trash, remove, () => {
				draft.splice(index, 1);
				customEdit();
				render(Math.min(index, draft.length - 1));
			}, draft.length > 1);
			if (focus === index) name.focus();
		});
	}
	store.add(preset.onDidSelect(({ value }) => {
		const selected = dropdownPresets[Number(value)];
		draft = selected ? selected.options.map(option => ({ ...option })) : original();
		error.textContent = '';
		render();
	}));
	const read = () => {
		const area = parseSheetRange(cells.value);
		if (!area) {
			error.textContent = invalidRange;
			cells.focus();
			return;
		}
		const next = { range: area, header: header.checked, multiple: multiple.checked, options: draft.map(({ label, color }) => ({ label: label.trim(), color })) };
		const problem = dropdownProblem(sheet, next, list);
		if (problem) {
			error.textContent = dropdownErrors[problem];
			return;
		}
		const renamed = new Map<string, string>();
		for (const { label, original } of draft) if (original && original !== label.trim()) renamed.set(original, label.trim());
		return { list: next, renamed };
	};
	render();
	return await showSheetDialog(accessor, form, {
		title: dropdownLabel, read,
		onShow: () => { if (add) append(); else cells.focus(); },
	});
}
