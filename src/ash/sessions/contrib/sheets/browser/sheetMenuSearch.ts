import { addDisposableListener } from '../../../../base/browser/dom.js';
import { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import type { MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import type { IAction } from '../../../../base/common/actions.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';

export class SheetMenuSearch implements IAction {
	readonly tooltip = '';
	readonly enabled = true;
	constructor(readonly id: string, readonly label: string, readonly results: (query: string) => readonly IAction[]) { }
	run(): void { }
}

export class SheetMenuSearchItem extends ActionViewItem {
	private input!: SessionsSearchBox;

	constructor(private readonly filter: SheetMenuSearch, private readonly options: MenuActionViewItemOptions) {
		super(filter, options);
	}

	override render(container: HTMLElement): void {
		container.classList.add('ash-sheet-menu-search');
		const input = this.input = this._register(new SessionsSearchBox(container, this.filter.label, { variant: 'embedded' }));
		const results = () => this.filter.results(input.value.trim());
		this._register(input.onDidChange(() => this.options.setMenuActions?.([this.filter, ...results()])));
		this._register(addDisposableListener(input.inputElement, 'keydown', event => {
			if (!event.isComposing && ['ArrowDown', 'ArrowUp', 'Escape', 'Tab'].includes(event.key)) return;
			event.stopPropagation();
			if (event.key === 'Enter' && !event.isComposing && input.value.trim()) {
				event.preventDefault();
				const first = results()[0];
				if (first?.enabled) this.runActionWithContext(first);
			}
		}));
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
