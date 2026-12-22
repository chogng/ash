import { addDisposableListener } from '../../../../base/browser/dom.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { MenuActionViewItem, SubmenuMenuActionViewItem, type MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { ArtifactToolbarMenu } from '../../artifact/browser/widget/artifactToolbar.js';
import { cellFormatLabels, lineLabels } from '../../table/browser/cellFormats.js';
import { borderLines, CellFormat, type BorderStroke } from '../../table/common/worksheet.js';
import type { BorderMode } from '../common/sheetBorders.js';
import { sheetColorActions } from './sheetColorMenu.js';

const label = localize({ bundle: 'ash.artifacts', key: 'cellBorders' }, 'Borders');
const bordersIcon = registerIcon('sheet-borders', Lxicon.unmergeCells, label);
const columns = 5;

export interface BorderTool {
	stroke: BorderStroke;
}

interface BorderOptions {
	tool: BorderTool;
	horizontal: boolean;
	vertical: boolean;
	gridlines: boolean;
	toggleGridlines(): void;
	customize(): void;
	apply(mode: BorderMode): void;
}

class BorderSetting extends SubmenuAction {
	constructor(private readonly setting: 'color' | 'line', private readonly tool: BorderTool, label: string, actions: IAction[]) {
		super('sheet.borders.' + setting, label, actions, setting === 'color' ? Lxicon.primitiveSquareFilled : Lxicon.remove);
	}

	get class(): string { return this.setting === 'color' ? 'ash-sheet-swatch' : 'ash-sheet-line-preview ash-sheet-line-' + this.tool.stroke.line; }
	get iconColor(): string | undefined { return this.setting === 'color' ? this.tool.stroke.color ?? 'var(--ash-foreground)' : undefined; }
}

// Presets change only the drawing tool. Leave the parent open for edge selection.
class BorderPresetItem extends MenuActionViewItem {
	constructor(action: IAction, options: MenuActionViewItemOptions, private readonly done: () => void) {
		super(action, { ...options, checkedActionRepresentation: 'radio' });
	}

	override runAction(): void {
		this.action.run();
		this.done();
	}
}

class BorderSettingItem extends SubmenuMenuActionViewItem {
	constructor(action: BorderSetting, options: MenuActionViewItemOptions) {
		super(action, {
			...options,
			submenuOptions: {
				...options.submenuOptions,
				submenuClassName: options.submenuOptions?.className,
				submenuVerticalAlignment: 'bottom',
				actionViewItemProvider: (child, opts) => child.checked === undefined ? undefined : new BorderPresetItem(child, opts, () => {
					this.update();
					this.close();
					this.focus();
				}),
			},
		});
	}

	override update(): boolean {
		const lostFocus = super.update();
		const current = this.action instanceof BorderSetting && this.action.actions.find(action => action.checked);
		if (current) this.button.element.setAttribute('aria-description', current.label);
		return lostFocus;
	}
}

class BorderPositionItem extends MenuActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('ash-sheet-border-position');
		this._register(getHoverDelegate().setupHover({
			target: this.button.element, content: this.action.label, groupId: 'sheet.borders', allowInMenu: true,
		}));
		this._register(addDisposableListener(this.button.element, 'keydown', event => {
			if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
			const menu = container.parentElement!;
			const buttons = [...menu.querySelectorAll<HTMLButtonElement>(':scope > .ash-sheet-border-position > button')];
			const index = buttons.indexOf(this.button.element);
			const start = index < columns ? 0 : columns;
			let target: HTMLButtonElement | undefined;
			if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
				const step = event.key === 'ArrowLeft' ? -1 : 1;
				for (let i = index + step; i >= start && i < start + columns; i += step) {
					if (!buttons[i].disabled) { target = buttons[i]; break; }
				}
			} else if (event.key === 'ArrowDown' && start === 0) {
				target = buttons[index + columns];
			} else if (event.key === 'ArrowUp' && start === columns) {
				// A single cell or merged selection can disable interior edges.
				const column = index - columns;
				const row = buttons.slice(0, columns);
				for (let offset = 0; !target && offset < columns; offset++) {
					target = [row[column - offset], row[column + offset]].find(button => button && !button.disabled);
				}
			} else {
				const settings = [...menu.querySelectorAll<HTMLButtonElement>(':scope > :not(.ash-sheet-border-position) > button')];
				target = event.key === 'ArrowUp' ? settings.at(-1) : settings[0];
			}
			if (!target) return;
			event.preventDefault();
			event.stopPropagation();
			menu.classList.remove('pointer-navigation');
			target.focus();
		}));
	}
}

export function getBorderMenuItem(action: IAction, options: MenuActionViewItemOptions): MenuActionViewItem | SubmenuMenuActionViewItem | undefined {
	if (action instanceof BorderSetting) return new BorderSettingItem(action, options);
	if (action.class === 'ash-sheet-border-choice') return new BorderPositionItem(action, { ...options, checkmark: 'hidden' });
	return undefined;
}

export function sheetBorderMenu({ horizontal, vertical, gridlines, tool, apply, customize, toggleGridlines }: BorderOptions): ArtifactToolbarMenu {
	const item = (mode: BorderMode, label: string, icon: Icon, enabled = true): IAction => ({
		id: 'sheet.borders.' + mode, label, icon, class: 'ash-sheet-border-choice', tooltip: label, enabled, run: () => apply(mode),
	});
	const colors = sheetColorActions('border', () => tool.stroke.color, color => { tool.stroke = color ? { ...tool.stroke, color } : { line: tool.stroke.line }; }, customize);
	const lines = borderLines.map((line): IAction => ({
		id: 'sheet.borders.' + line, label: lineLabels[line], icon: Lxicon.remove, class: 'ash-sheet-line-preview ash-sheet-line-' + line,
		enabled: true, tooltip: '', get checked() { return tool.stroke.line === line; },
		run: () => { tool.stroke = { ...tool.stroke, line }; },
	}));
	return new ArtifactToolbarMenu('sheet.borders', label, [
		{ id: 'sheet.gridlines', label: localize({ bundle: 'ash.artifacts', key: 'showGridlines' }, 'Show gridlines'), checked: gridlines, enabled: true, tooltip: '', run: toggleGridlines },
		new Separator(),
		new BorderSetting('color', tool, localize({ bundle: 'ash.artifacts', key: 'borderColor' }, 'Color'), colors),
		new BorderSetting('line', tool, localize({ bundle: 'ash.artifacts', key: 'borderLineStyle' }, 'Line style'), lines),
		new Separator(),
		item('all', localize({ bundle: 'ash.artifacts', key: 'bordersAll' }, 'All borders'), bordersIcon),
		item('inner', localize({ bundle: 'ash.artifacts', key: 'bordersInner' }, 'Inner borders'), Lxicon.borderInner, horizontal || vertical),
		item('horizontal', localize({ bundle: 'ash.artifacts', key: 'bordersHorizontal' }, 'Horizontal borders'), Lxicon.borderHorizontal, horizontal),
		item('vertical', localize({ bundle: 'ash.artifacts', key: 'bordersVertical' }, 'Vertical borders'), Lxicon.borderVertical, vertical),
		item('outer', localize({ bundle: 'ash.artifacts', key: 'bordersOuter' }, 'Outer borders'), Lxicon.borderOuter),
		item('left', cellFormatLabels.get(CellFormat.BorderLeft)!, Lxicon.borderLeft),
		item('top', cellFormatLabels.get(CellFormat.BorderTop)!, Lxicon.borderTop),
		item('right', cellFormatLabels.get(CellFormat.BorderRight)!, Lxicon.borderRight),
		item('bottom', cellFormatLabels.get(CellFormat.BorderBottom)!, Lxicon.borderBottom),
		item('clear', localize({ bundle: 'ash.artifacts', key: 'bordersClear' }, 'Clear borders'), Lxicon.borderClear),
	], bordersIcon, 'automatic');
}
