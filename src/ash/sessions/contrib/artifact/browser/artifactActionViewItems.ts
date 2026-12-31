import './artifactActionViewItems.css';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { MenuActionViewItem, type MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import type { IAction } from '../../../../base/common/actions.js';
import { MenuItemAction } from '../../../../platform/actions/common/actions.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { ArtifactContextCommand } from './artifactContextActions.js';

export class ArtifactMenuSection implements IAction {
	readonly enabled = false;
	readonly tooltip = '';
	constructor(readonly id: string, readonly label: string) { }
	run(): void { }
}

export function getArtifactMenuSectionItem(action: IAction): ActionViewItem | undefined {
	return action instanceof ArtifactMenuSection ? new ArtifactMenuSectionViewItem(action) : undefined;
}

class ArtifactMenuSectionViewItem extends ActionViewItem {
	constructor(action: ArtifactMenuSection) { super(action); }
	override render(container: HTMLElement): void {
		container.classList.add('ash-artifact-menu-section');
		container.setAttribute('role', 'presentation');
		container.textContent = this.action.label;
	}
	override setTabbable(): void { }
}

export class ArtifactMenuInput implements IAction {
	readonly tooltip = '';
	readonly enabled = true;
	constructor(
		readonly id: string, readonly label: string,
		readonly results?: (query: string) => readonly IAction[],
		readonly run: (value: string) => void = () => { },
	) { }
}

export function getArtifactMenuInputItem(action: IAction, options: MenuActionViewItemOptions): ActionViewItem | undefined {
	return action instanceof ArtifactMenuInput ? new ArtifactMenuInputViewItem(action, options) : undefined;
}

class ArtifactMenuInputViewItem extends ActionViewItem {
	private input!: InputBox;

	declare readonly action: ArtifactMenuInput;

	constructor(action: ArtifactMenuInput, private readonly options: MenuActionViewItemOptions) {
		super(action, options);
	}

	override render(container: HTMLElement): void {
		container.classList.add('ash-artifact-menu-input');
		const { action } = this;
		const { results } = action;
		const input = this.input = this._register(new InputBox(container, {
			presentation: results ? 'filter' : 'inline', inputBoxStyles: defaultInputBoxStyles,
			placeholder: action.label, ariaLabel: action.label,
		}));
		if (results) this._register(input.onDidChange(() => this.options.setMenuActions?.([action, ...results(input.value.trim())])));
		this._register(addDisposableListener(input.inputElement, 'keydown', event => {
			if (!event.isComposing && ['ArrowDown', 'ArrowUp', 'Escape', 'Tab'].includes(event.key)) return;
			event.stopPropagation();
			if (event.key !== 'Enter' || event.isComposing) return;
			event.preventDefault();
			const value = input.value.trim();
			if (!value) return;
			if (results) {
				const first = results(value)[0];
				if (first?.enabled) this.runActionWithContext(first);
			} else this.runActionWithContext(action, value);
		}));
		// ActionBar attaches the row after render. A native host may focus its menu later.
		queueMicrotask(() => {
			const menu = container.closest<HTMLElement>('[role="menu"]');
			if (this.isDisposed || !menu) return;
			if (menu.matches(':focus')) input.focus();
			else this._register(addDisposableListener(menu, 'focus', () => input.focus(), { once: true }));
		});
	}

	override focus(): void { this.input.focus(); }
	override setTabbable(tabbable: boolean): void { this.input.inputElement.tabIndex = tabbable ? 0 : -1; }
}

export function getArtifactShortcutItem(action: IAction, options: MenuActionViewItemOptions): MenuActionViewItem | undefined {
	if (!(action instanceof MenuItemAction)) return undefined;
	const { nativeShortcut }: ArtifactContextCommand = action.item;
	return nativeShortcut ? new MenuActionViewItem(action, { ...options, getKeyBinding: () => nativeShortcut }) : undefined;
}
