import { getActiveElement, h, isHTMLElement } from '../../../../base/browser/dom.js';
import { AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import type { IToolBarResponsiveBehaviorOptions } from '../../../../base/browser/ui/toolbar/toolbar.js';
import { Disposable, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { HiddenItemStrategy, MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import type { MenuId } from '../../../../platform/actions/common/actions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';

export interface EditorToolbarOptions extends Omit<IMenuWorkbenchToolBarOptions, 'responsiveBehavior'> {
	/** Keep room for adjacent controls when the action strip sizes to its contents. */
	readonly minimumControlsWidth?: number;
	readonly getOverflowAction?: IToolBarResponsiveBehaviorOptions['getOverflowAction'];
}

/** A pane owns its controls and contributes the command scope for the group's title menu. */
export class EditorPaneHeader {
	private contribution: EditorToolbar | undefined;
	get commands(): EditorToolbar | undefined { return this.contribution; }

	constructor(readonly element: HTMLElement, private readonly onDidContribute?: () => void) { }

	contribute(instantiation: IInstantiationService, standaloneMenu: MenuId, options: EditorToolbarOptions): EditorToolbar {
		if (this.commands) throw new Error('Editor header commands already registered');
		const commands = this.contribution = instantiation.createInstance(EditorToolbar, this.element, {
			...options,
			menuOptions: { shouldForwardArgs: true, ...options.menuOptions },
			onDispose: () => { this.contribution = undefined; },
		});
		if (this.onDidContribute) this.onDidContribute();
		else commands.activate(standaloneMenu);
		return commands;
	}
}

/** One active title menu per group. The controls and the action host survive menu changes. */
export class EditorToolbar extends Disposable {
	readonly element: HTMLElement;
	private readonly renderer = this._register(new MutableDisposable<MenuWorkbenchToolBar>());
	private active = false;
	private menu: MenuId | undefined;
	private detached = false;
	private target: unknown;

	constructor(
		private readonly parent: HTMLElement,
		private readonly options: EditorToolbarOptions & {
			readonly className?: string;
			readonly fixed?: boolean;
			readonly onDispose?: () => void;
		},
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		this.target = options.actionContext;
		this.element = h(parent.ownerDocument, 'div', { className: ['ash-editor-toolbar-actions', options.className ?? 'ash-editor-title-actions'] });
		this._register(toDisposable(() => {
			this.element.remove();
			options.onDispose?.();
		}));
	}

	get actions(): MenuWorkbenchToolBar | undefined { return this.renderer.value; }

	set context(target: unknown) {
		this.target = target;
		if (this.actions) this.actions.context = target;
	}

	deactivate(): void {
		this.active = false;
		if (this.detached) return;
		this.renderer.clear();
		this.element.remove();
	}

	activate(menu: MenuId): MenuWorkbenchToolBar {
		this.active = true;
		this.menu = menu;
		return this.render(menu);
	}

	private render(menu: MenuId): MenuWorkbenchToolBar {
		if (this.actions) return this.actions;
		const { minimumControlsWidth, getOverflowAction, fixed, getAdditionalSecondaryActions, ...options } = this.options;
		this.parent.append(this.element);
		return this.renderer.value = this.instantiation.createInstance(MenuWorkbenchToolBar, this.element, menu, {
			highlightToggledItems: true,
			hiddenItemStrategy: HiddenItemStrategy.RenderInSecondaryGroup,
			configureKeybinding: true,
			hoverAnchorPosition: AnchorPosition.Below,
			...options,
			actionContext: this.target,
			getAdditionalSecondaryActions: getAdditionalSecondaryActions && (() => this.detached ? [] : getAdditionalSecondaryActions()),
			responsiveBehavior: fixed ? undefined : {
				enabled: true,
				observedElement: minimumControlsWidth === undefined ? this.element : this.parent,
				getAvailableWidth: minimumControlsWidth === undefined ? undefined : () => Math.max(0, this.parent.clientWidth - minimumControlsWidth),
				getOverflowAction,
			},
		});
	}

	/** A custom control may change its label without changing its visibility keys. */
	refresh(update?: () => void): void {
		this.actions?.hideDropdown();
		if (update) {
			if (this.options.contextKeyService) this.options.contextKeyService.bufferChangeEvents(update);
			else update();
		}
		this.actions?.refresh();
	}

	setHost(host = this.parent, before?: HTMLElement): void {
		if (this.detached) return;
		this.moveTo(host, before?.parentElement === host ? before : null);
	}

	private moveTo(host: HTMLElement, before: ChildNode | null): void {
		if (this.element.parentElement === host && (!before || this.element.nextSibling === before)) return;
		this.actions?.hideDropdown();
		const active = getActiveElement(this.element.ownerDocument);
		const restoreFocus = isHTMLElement(active) && this.element.contains(active);
		host.insertBefore(this.element, before);
		if (restoreFocus && active.isConnected) active.focus({ preventScroll: true });
	}

	/** A separate window borrows the live controls even when the original group switches tabs. */
	detach(host: HTMLElement): IDisposable {
		if (!this.menu) throw new Error('Cannot detach an editor header before its first activation');
		this.render(this.menu);
		this.detached = true;
		this.moveTo(host, host.firstChild);
		this.actions?.refresh();
		return toDisposable(() => {
			this.detached = false;
			if (this.isDisposed) return;
			if (!this.active) this.deactivate();
			else {
				this.setHost(this.parent);
				this.actions?.refresh();
			}
		});
	}
}
