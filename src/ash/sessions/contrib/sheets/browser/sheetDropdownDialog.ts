import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { DropdownMenu } from '../../../../base/browser/ui/dropdown/dropdown.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { Switch } from '../../../../base/browser/ui/toggle/toggle.js';
import { Separator } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { defaultButtonStyles, defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { artifactMenuPresentation } from '../../artifact/browser/widget/artifactContextMenu.js';
import { maxDropdownOptions, type SheetDropdown } from '../common/sheetDropdowns.js';
import type { SheetRange } from '../common/sheetRanges.js';
import { parseSheetRange, type Worksheet } from '../common/worksheet.js';
import { dropdownProblem } from '../common/dropdownValues.js';
import { addOption, dropdownColors, dropdownErrors, dropdownLabel, dropdownPresets, optionName, presetsLabel } from './dropdownOptions.js';
import { rangeLabel } from './ruleLabels.js';
import { pickSheetColor } from './sheetColorMenu.js';
import { sheetMenuOptions } from './sheetContextMenu.js';

interface DraftOption { label: string; color: string; original?: string; }
interface DropdownResult { list: SheetDropdown; renamed: Map<string, string>; }

export async function editDropdownOptions(accessor: ServicesAccessor, owner: HTMLElement, sheet: Worksheet, selection: SheetRange,
	list: SheetDropdown, add: boolean,
): Promise<DropdownResult | undefined> {
	using store = new DisposableStore();
	const doc = owner.ownerDocument;
	const menus = accessor.get(IContextMenuService);
	const instantiation = accessor.get(IInstantiationService);
	const container = accessor.get(ILayoutService).getContainer(getWindow(owner));
	const form = h(doc, 'form', { className: 'ash-sheet-format-form' });
	const rangeLabelText = localize({ bundle: 'ash.artifacts', key: 'ruleRange' }, 'Applies to');
	const title = h(doc, 'label', rangeLabelText);
	const range = h(doc, 'div', { className: 'ash-sheet-format-field range' }, title);
	const cells = store.add(new InputBox(range, { presentation: 'field', inputBoxStyles: defaultInputBoxStyles }));
	title.htmlFor = cells.inputElement.id = generateUuid();
	cells.value = rangeLabel(list.range);
	const use = store.add(new Button(range, {
		...defaultButtonStyles, size: 'small', label: localize({ bundle: 'ash.artifacts', key: 'ruleSelection' }, 'Use selection'),
		onClick: () => { cells.value = rangeLabel(selection); cells.focus(); },
	}));
	const toggles = h(doc, 'div', { className: 'ash-sheet-dropdown-toggles' });
	const header = store.add(new Switch(toggles, {
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownHeader' }, 'Header row'), checked: !!list.header,
	}));
	const multiple = store.add(new Switch(toggles, {
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownMultiple' }, 'Multiple options'), checked: !!list.multiple,
	}));
	const sync = () => {
		const area = parseSheetRange(cells.value);
		use.enabled = cells.value !== rangeLabel(selection);
		header.enabled = !!area && area.top !== area.bottom;
		if (!header.enabled) header.checked = false;
	};
	store.add(cells.onDidChange(sync));
	sync();
	const custom = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownCustom' }, 'Custom');
	const presets = h(doc, 'div', { className: 'ash-sheet-format-field' }, h(doc, 'label', presetsLabel));
	const initial = dropdownPresets.findIndex(preset => preset.options.length === list.options.length
		&& preset.options.every(({ label, color }, i) => list.options[i].label === label && list.options[i].color === color));
	const preset = store.add(new SelectBox(presets, {
		presentation: 'field', ariaLabel: presetsLabel, selectedValue: String(initial),
		options: [{ value: '-1', label: custom }, ...dropdownPresets.map(({ label }, index) => ({ value: String(index), label }))],
	}, defaultSelectBoxStyles));
	const options = h(doc, 'div', { className: 'ash-sheet-dropdown-options' });
	// The dialog is mounted outside the editor. Keep Alt+Up/Down local to the option list.
	store.add(accessor.get(IContextKeyService).getContextKeyService(owner).createScoped(options));
	const rows = store.add(new DisposableStore());
	const error = h(doc, 'div', { attributes: { role: 'alert' } });
	const footer = h(doc, 'div', { className: 'ash-sheet-dropdown-add' });
	form.append(range, toggles, presets, options, footer, error);
	const dialog = store.add(new Dialog(container, dropdownLabel,
		[localize({ bundle: 'ash.artifacts', key: 'sheetApplyColor' }, 'Apply'), localize('dialog.cancel', 'Cancel')],
		createWorkbenchDialogOptions({
			form, cancelId: 1,
		}, accessor.get(IHostService))));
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
	let result: DropdownResult | undefined;
	store.add(addDisposableListener(form, 'submit', event => {
		event.preventDefault();
		const area = parseSheetRange(cells.value);
		if (!area) {
			error.textContent = localize({ bundle: 'ash.artifacts', key: 'ruleInvalidRange' }, 'Enter a cell or range such as C2:C10.');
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
		result = { list: next, renamed };
		dialog.dispose();
	}));
	render();
	const shown = dialog.show();
	if (add) append();
	else cells.focus();
	await shown;
	return result;
}
