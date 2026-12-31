import { h } from '../../../base/browser/dom.js';
import { Button, type IButtonOptions } from '../../../base/browser/ui/button/button.js';
import { Separator, SubmenuAction, type IAction } from '../../../base/common/actions.js';
import { onUnexpectedError } from '../../../base/common/errors.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { IContextKeyService } from '../../contextkey/common/contextkey.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../theme/browser/defaultStyles.js';
import { IMenuService, type MenuId } from '../common/actions.js';
import { getFlatActionBarActions } from './menuEntryActionViewItem.js';

/** A single command button. Its host owns the position of the root element. */
export class FloatingClickWidget extends Disposable {
	private readonly clicked = this._register(new Emitter<void>());
	readonly onClick = this.clicked.event;
	private readonly element: HTMLElement;
	private button?: Button;

	constructor(
		private readonly label: string,
		ownerDocument: Document = document,
		private readonly options: Pick<IButtonOptions, 'title' | 'enabled' | 'presentation' | 'size'> = {},
	) {
		super();
		this.element = h(ownerDocument, 'div', { className: 'ash-floating-click-widget' });
		this._register(toDisposable(() => this.element.remove()));
	}

	getDomNode(): HTMLElement { return this.element; }

	render(): void {
		if (this.isDisposed || this.button) return;
		this.button = this._register(new Button(this.element, {
			...defaultButtonStyles, presentation: 'primary', ...this.options, label: this.label,
			onClick: () => this.clicked.fire(),
		}));
	}

	focus(): void { this.button?.focus(); }
}

/** Render the first visible command of a menu using a host-specific floating widget. */
export abstract class AbstractFloatingClickMenu extends Disposable {
	private readonly rendered = this._register(new Emitter<FloatingClickWidget>());
	protected readonly onDidRender = this.rendered.event;
	private readonly current = this._register(new DisposableStore());
	private readonly menu;
	private widget?: FloatingClickWidget;

	constructor(
		menuId: MenuId,
		@IMenuService menuService: IMenuService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		this.menu = this._register(menuService.createMenu(menuId, contextKeyService));
		this._register(this.menu.onDidChange(() => this.render()));
	}

	/** Call after the host is initialized, and whenever host visibility changes. */
	protected render(): void {
		const focused = this.widget?.getDomNode().matches(':focus-within');
		this.current.clear();
		this.widget = undefined;
		if (!this.isVisible()) return;
		const groups = this.menu.getActions({ renderShortTitle: true, shouldForwardArgs: true });
		const action = getFlatActionBarActions(groups).find(item => !(item instanceof Separator || item instanceof SubmenuAction));
		if (!action) return;
		const widget = this.widget = this.current.add(this.createWidget(action, this.current));
		this.current.add(widget.onClick(async () => {
			if (!action.enabled) return;
			try {
				await action.run(this.getActionArg());
			} catch (error) {
				onUnexpectedError(error);
			}
		}));
		widget.render();
		if (focused) widget.focus();
		this.rendered.fire(widget);
	}

	protected abstract createWidget(action: IAction, disposables: DisposableStore): FloatingClickWidget;
	protected getActionArg(): unknown { return undefined; }
	protected isVisible(): boolean { return true; }
}

export class FloatingClickMenu extends AbstractFloatingClickMenu {
	constructor(
		private readonly options: {
			readonly container: HTMLElement;
			readonly menuId: MenuId;
			readonly getActionArg?: () => unknown;
		},
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IMenuService menuService: IMenuService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super(options.menuId, menuService, contextKeyService);
		this.render();
	}

	protected override createWidget(action: IAction): FloatingClickWidget {
		const { container } = this.options;
		const widget = this.instantiationService.createInstance(FloatingClickWidget, action.label, container.ownerDocument, {
			enabled: action.enabled, title: action.tooltip !== action.label ? action.tooltip : undefined,
		});
		container.append(widget.getDomNode());
		return widget;
	}

	protected override getActionArg(): unknown { return this.options.getActionArg?.(); }
}
