import '../../../../../base/browser/ui/edgeFade.css';
import { addDisposableListener, getWindow, h } from '../../../../../base/browser/dom.js';
import { observeResize } from '../../../../../base/browser/observer.js';
import { AbstractDisposable, Disposable, type IDisposable, toDisposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { bindSidebarShortcut } from '../parts/sidebar/sidebarShortcut.js';
import type { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import type { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import '../media/sessionsList.css';
import '../media/sessionHoverContent.css';
import type { ContextMenuAnchor } from '../../../../../base/browser/contextmenu.js';
import { AnchorAxisAlignment } from '../../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { setAriaAttribute } from '../../../../../base/browser/ui/aria/aria.js';
import { createLoadingSpinner } from '../../../../../base/browser/ui/loadingSpinner/loadingSpinner.js';
import type { IAction } from '../../../../../base/common/actions.js';
import type { Icon } from '../../../../../base/common/icon.js';
import { localize } from '../../../../../nls.js';
import { MenuEntryActionViewItem } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../../platform/actions/browser/toolbar.js';
import { MenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import type { IContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import type { IHoverService } from '../../../../../platform/hover/browser/hoverService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { projectFolders, type ProjectSummary } from '../../../../../platform/projects/common/projectService.js';
import { SidebarGroup } from '../parts/sidebar/sidebarGroup.js';
import { Menus } from '../menus.js';
import { SidebarProjectPinStateContext, type SidebarProjectMenuTarget } from '../projects/projectsActions.js';
import { SessionStatusIcon, type ISessionStatusIcon } from '../sessionStatusIcon.js';
import { SessionListPreview } from '../sessionHoverContent.js';

export const collapseRenderers = new WeakMap<HTMLElement, {
	readonly rowClassName?: string;
	renderCollapse(collapsed: boolean, collapsible: boolean): void;
}>();

export class SessionListTitle extends AbstractDisposable {
	readonly element: HTMLSpanElement;
	private readonly text: HTMLSpanElement;
	private readonly viewport: HTMLSpanElement | undefined;
	private resize: IDisposable | undefined;

	constructor(document: Document, className: string, behavior: 'static' | 'fade') {
		super();
		this.element = h(document, 'span', { className });
		this.text = this.element;
		if (behavior === 'fade') {
			this.viewport = h(document, 'span', { className: 'ash-sessions-list-title-viewport ash-fade-horizontal' });
			this.text = h(document, 'span');
			this.viewport.append(this.text);
			this.element.append(this.viewport);
		}
	}

	observeActions(actions: HTMLElement): void {
		const viewport = this.viewport!;
		this.resize = observeResize([viewport, actions], () => {
			const toolbar = actions.getBoundingClientRect();
			if (toolbar.width > 0) {
				const title = this.element.getBoundingClientRect();
				const rtl = getWindow(actions).getComputedStyle(actions).direction === 'rtl';
				const overlap = rtl ? toolbar.right - title.left : title.right - toolbar.left;
				this.element.style.setProperty('--sessions-row-actions-space', `max(0px, ${overlap}px + var(--ash-spacing-size40))`);
			} else {
				this.element.style.removeProperty('--sessions-row-actions-space');
			}
			this.updateTitleOverflow(viewport);
		});
	}

	get title(): string {
		return this.text.textContent ?? '';
	}

	setTitle(title: string): void {
		if (this.title === title) {
			return;
		}
		this.text.textContent = title;
		if (this.viewport?.isConnected) {
			this.updateTitleOverflow(this.viewport);
		}
	}

	private updateTitleOverflow(viewport: HTMLElement): void {
		const width = viewport.getBoundingClientRect().width;
		const overflow = this.text.getBoundingClientRect().width - width;
		const hasOverflow = width > 0 && overflow > 0;
		viewport.classList.toggle('ash-sessions-list-title-overflows', hasOverflow);
		if (hasOverflow) {
			viewport.style.setProperty('--sessions-row-title-distance', `${overflow}px`);
			viewport.style.setProperty('--sessions-row-title-duration', `${Math.max(650, overflow * 32)}ms`);
		}
	}

	protected override disposeCore(): void {
		this.resize?.dispose();
	}
}

export class SessionListRowRenderer extends Disposable {
	readonly element: HTMLElement;
	readonly button: HTMLButtonElement;
	private readonly label: SessionListTitle;
	private fullTitle = '';

	constructor(document: Document, leading?: HTMLElement) {
		super();
		this.element = h(document, 'div', { className: 'ash-sessions-list-row' });
		this.button = h(document, 'button', { className: 'ash-sessions-list-item', attributes: { type: 'button' } });
		this.label = this._register(new SessionListTitle(document, 'ash-sessions-list-label', 'fade'));
		this.button.append(this.label.element);
		if (leading) {
			this.element.classList.add('has-leading-icon');
			this.element.append(leading);
		}
		this.element.append(this.button);
		// The tree owns navigation between rows. Embedded controls own activation within a row.
		this._register(addDisposableListener(this.element, 'click', event => event.stopPropagation()));
		this._register(addDisposableListener(this.element, 'keydown', event => {
			if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
		}));
		this._register(toDisposable(() => this.element.remove()));
	}

	get title(): string {
		return this.fullTitle;
	}

	/** Navigation is independent of keyboard focus and temporary menu targets. */
	set current(value: boolean) {
		this.element.classList.toggle('selected', value);
		setAriaAttribute(this.button, 'current', value ? 'page' : false);
	}

	get current(): boolean { return this.button.getAttribute('aria-current') === 'page'; }

	setTitle(title: string, label: string): void {
		this.fullTitle = title;
		this.label.setTitle(label);
	}

	observeActions(actions: HTMLElement): void {
		this.label.observeActions(actions);
	}

	setCollapseRenderer(renderCollapse: (collapsed: boolean, collapsible: boolean) => void): void {
		collapseRenderers.set(this.element, { renderCollapse });
	}
}

export interface SessionShortcut {
	readonly id: string;
	readonly label: string;
}

export class SessionShortcutListDelegate implements IListVirtualDelegate<SessionShortcut> {
	getHeight(): number { return 32; }
	getTemplateId(): string { return SessionShortcutListRenderer.ID; }
}

interface ShortcutTemplate {
	readonly container: HTMLElement;
	readonly label: HTMLElement;
	readonly hint: HTMLElement;
	readonly disposables: DisposableStore;
}

export class SessionShortcutListRenderer implements IListRenderer<SessionShortcut, ShortcutTemplate> {
	static readonly ID = 'sessionShortcut';
	readonly templateId = SessionShortcutListRenderer.ID;

	constructor(private readonly keybindings: IKeybindingService | undefined) { }

	renderTemplate(container: HTMLElement): ShortcutTemplate {
		const document = container.ownerDocument;
		appendIcon(Lxicon.add, container);
		const label = h(document, 'span', { className: 'ash-session-shortcut-label' });
		const hint = h(document, 'span', { className: 'ash-session-shortcut-keybinding', attributes: { 'aria-hidden': 'true' } });
		container.append(label, hint);
		return { container, label, hint, disposables: new DisposableStore() };
	}

	renderElement(item: SessionShortcut, _index: number, template: ShortcutTemplate): void {
		template.label.textContent = item.label;
		const keybindings = this.keybindings;
		if (!keybindings) return;
		template.disposables.add(bindSidebarShortcut(template.container, template.hint, item.id, keybindings));
	}

	disposeElement(_item: SessionShortcut, _index: number, template: ShortcutTemplate): void {
		template.disposables.clear();
	}

	disposeTemplate(template: ShortcutTemplate): void {
		template.disposables.dispose();
	}
}

export function rowMoreAction(run: () => void, project: boolean): IAction {
	const label = project
		? localize('sessions.list.projectActions', 'More project actions')
		: localize('sessions.list.more', 'More actions');
	return { id: 'sessions.list.more', label, tooltip: label, icon: Lxicon.ellipsis, enabled: true, run };
}

export function getRowMoreMenuAnchor() {
	return { anchorAxisAlignment: AnchorAxisAlignment.Vertical };
}

export type SessionListSectionKind = 'section' | 'subgroup' | 'project';

export class SessionListSection extends Disposable {
	private static nextStatusId = 0;
	private readonly statusDescription: HTMLElement | undefined;
	readonly domNode: HTMLElement;
	readonly button: HTMLButtonElement;
	readonly preview: SessionListPreview | undefined;
	private readonly group: SidebarGroup;
	private readonly label: SessionListTitle;
	private readonly icon: HTMLElement;
	private readonly appearanceIcon: HTMLElement;
	private readonly actions: MenuWorkbenchToolBar | undefined;
	private readonly moreAction: IAction | undefined;
	private moreDropdown: DropdownMenuActionViewItem | undefined;
	private projectActions: ((anchor: ContextMenuAnchor) => IAction[]) | undefined;
	private startSession: (() => void) | undefined;
	private readonly projectPinState: IContextKey<typeof SidebarProjectPinStateContext.defaultValue> | undefined;
	private spinner: HTMLSpanElement | undefined;
	private open: (() => void) | undefined;
	private contextMenu: ((anchor: ContextMenuAnchor) => void) | undefined;
	private select: (() => void) | undefined;
	private projectIcon: Icon | undefined;
	private projectPlaceholder: HTMLParagraphElement | undefined;
	private collapsed = true;
	private projectStatus: ISessionStatusIcon | undefined;
	private statusIcon: SessionStatusIcon | undefined;
	private statusSlot: HTMLElement | undefined;

	private get subgroup(): boolean { return this.kind !== 'section'; }
	get title(): string { return this.label.title; }
	get rowClassName(): string { return this.subgroup ? 'ash-sessions-list-subgroup-row' : 'ash-sessions-list-section-row'; }

	constructor(document: Document, key: string, private readonly kind: SessionListSectionKind, private readonly mode: 'chat' | 'code',
		toggle: (() => void) | undefined, project: { readonly id: string; readonly unpin: (restoreFocus: () => void) => void; } | undefined,
		@IContextKeyService contextKeys: IContextKeyService, @IInstantiationService private readonly instantiation: IInstantiationService,
		@ILabelService private readonly labels: ILabelService,
		@IContextMenuService private readonly contextMenus: IContextMenuService) {
		super();
		this.label = this._register(new SessionListTitle(document, 'ash-sessions-list-section-label ash-sidebar-tree-label', kind === 'project' ? 'fade' : 'static'));
		this.group = new SidebarGroup(document, this.label.element, this.subgroup ? 'leading' : 'trailing', toggle ? 'h3' : 'div');
		this.domNode = this.group.element;
		this.domNode.classList.add(this.subgroup ? 'ash-sessions-list-subgroup' : 'ash-sessions-list-section');
		this.domNode.dataset.section = key;
		this.group.heading.classList.add('ash-sessions-list-section-heading');
		this.button = this.group.button;
		this.button.classList.add('ash-sessions-list-section-toggle');
		this.preview = kind === 'project' ? this._register(new SessionListPreview(this.button, this.domNode)) : undefined;
		this.icon = this.group.icon;
		this.icon.classList.add('ash-sessions-list-section-icon');
		if (kind === 'project') {
			this.icon.classList.add('ash-sessions-list-project-icon');
			// The hover appends its own description ID while the preview is open.
			this.statusDescription = h(document, 'span');
			this.statusDescription.id = `ash-project-status-${++SessionListSection.nextStatusId}`;
			this.statusDescription.hidden = true;
			this.domNode.append(this.statusDescription);
			setAriaAttribute(this.button, 'describedby', this.statusDescription.id);
		}
		this.appearanceIcon = h(document, 'span', { className: 'ash-sessions-list-section-icon' });
		if (project) {
			this.domNode.classList.add('ash-sessions-list-project-row');
			if (!toggle) this.domNode.classList.add('ash-sessions-list-project-navigation');
			const more = this.moreAction = rowMoreAction(() => this.moreDropdown?.show(true), true);
			const context = this._register(contextKeys.createScoped(this.domNode));
			this.projectPinState = SidebarProjectPinStateContext.bindTo(context);
			const target: SidebarProjectMenuTarget = {
				projectId: project.id,
				actions: { unpin: () => project.unpin(() => this.moreButton?.focus()) },
			};
			this.actions = this._register(instantiation.createInstance(MenuWorkbenchToolBar, this.domNode, Menus.SessionSectionToolbar, {
				ariaLabel: localize('projects.toolbar', 'Project actions'),
				tabNavigation: 'each-action',
				contextKeyService: context,
				menuOptions: { arg: target },
				actionViewItemProvider: (action, options) => {
					const iconOptions = { ...options, iconOnly: true };
					if (action === more) {
						return this.moreDropdown = new DropdownMenuActionViewItem(action,
							() => this.projectActions?.(this.moreButton ?? this.button) ?? [], {
							showContextMenu: delegate => this.contextMenus.showContextMenu({
								...delegate, iconPlacement: 'none',
								menuTarget: { element: this.domNode },
							}),
						}, iconOptions, getRowMoreMenuAnchor);
					}
					return action instanceof MenuItemAction ? new MenuEntryActionViewItem(action, iconOptions) : undefined;
				},
			} satisfies IMenuWorkbenchToolBarOptions));
			this.actions.setTrailingActions([more]);
			this.actions.element.classList.add('ash-sessions-list-actions');
			this.actions.element.hidden = true;
			this.label.observeActions(this.actions.element);
			// The toolbar owns activation. A tree click would return focus to the row and dismiss the menu.
			this._register(addDisposableListener(this.actions.element, 'click', event => event.stopPropagation()));
		}
		this._register(addDisposableListener(this.button, 'click', event => {
			event.stopPropagation();
			if (this.open) this.open();
			else {
				if (this.button.hasAttribute('aria-expanded')) toggle?.();
				this.select?.();
			}
		}));
		this._register(addDisposableListener(this.domNode, 'contextmenu', event => {
			if (!this.contextMenu) return;
			event.preventDefault();
			event.stopPropagation();
			this.contextMenu({ x: event.clientX, y: event.clientY, targetWindow: getWindow(this.button) });
		}));
		this._register(addDisposableListener(this.domNode, 'keydown', event => {
			if (event.key === 'Enter' || event.key === ' ') {
				event.stopPropagation();
				return;
			}
			if (this.contextMenu && (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey)) {
				event.preventDefault();
				event.stopPropagation();
				if (event.target === this.moreButton) this.moreDropdown?.show(true);
				else this.contextMenu(this.button);
			}
		}));
	}

	updateCodeProjectPreview(hoverService: IHoverService | undefined, project: ProjectSummary, conversationCount: number): void {
		this.preview?.update(hoverService, {
			kind: 'project', mode: 'code',
			title: project.name,
			details: { conversationCount, updatedAt: project.updatedAtMs },
			paths: {
				folders: projectFolders(project),
				formatPath: folder => ({
					label: this.labels.getUriLabel(folder),
					basename: this.labels.getUriBasenameLabel(folder),
				}),
			},
		});
	}

	get emptyProjectRow(): HTMLParagraphElement {
		return this.projectPlaceholder ??= h(this.domNode.ownerDocument, 'p', {
			className: 'ash-sessions-list-project-empty',
			attributes: { 'data-item': `empty:${this.domNode.dataset.section}` },
		}, this.mode === 'code'
			? localize('sessions.list.emptyCodeProject', 'No sessions in this project')
			: localize('sessions.list.emptyChatProject', 'No chats in this project'));
	}

	setContextMenu(menu: ((anchor: ContextMenuAnchor) => void) | undefined): void {
		this.contextMenu = menu;
		if (this.actions) this.actions.element.hidden = !menu;
		setAriaAttribute(this.button, 'haspopup', menu ? 'menu' : undefined);
	}

	setProjectMenu(actions: ((anchor: ContextMenuAnchor) => IAction[]) | undefined): void {
		this.projectActions = actions;
		this.setContextMenu(actions && (anchor => this.contextMenus.showContextMenu({
			getAnchor: () => anchor, getActions: () => actions(anchor),
			menuTarget: { element: this.domNode }, iconPlacement: 'none',
			autoSelectFirstItem: anchor === this.button,
		})));
	}

	get moreButton(): HTMLButtonElement | null {
		return this.actions?.element.querySelector('[data-action-id="sessions.list.more"] button') ?? null;
	}

	getMenuTrigger(anchor: ContextMenuAnchor): HTMLButtonElement | undefined {
		if (anchor === this.button) return this.button;
		const more = this.moreButton;
		return more && anchor === more ? more : undefined;
	}

	setLoading(loading: boolean): void {
		const busy = String(loading);
		if (this.button.getAttribute('aria-busy') === busy) return;
		this.button.setAttribute('aria-busy', busy);
		this.icon.classList.toggle('loading', loading);
		if (loading) {
			this.spinner ??= createLoadingSpinner(this.button.ownerDocument);
			if (!this.spinner.parentElement) this.icon.append(this.spinner);
		} else {
			this.spinner?.remove();
		}
	}

	setProjectPinState(pinned: boolean, busy: boolean): void {
		this.projectPinState?.set(pinned ? (busy ? 'busy' : 'pinned') : 'unpinned');
	}

	setProjectNewSession(run: (() => void) | undefined): void {
		const changed = !!this.startSession !== !!run;
		this.startSession = run;
		if (!this.actions || !this.moreAction || !changed) return;
		const label = this.mode === 'code'
			? localize('sessions.list.newProjectSession', 'New session in this project')
			: localize('sessions.list.newProjectChat', 'New chat in this project');
		this.actions.setTrailingActions(run ? [this.moreAction, {
			id: 'sessions.list.newProjectSession', label, tooltip: label, icon: Lxicon.add, enabled: true, run: async () => this.startSession?.(),
		}] : [this.moreAction]);
	}

	update(title: string, options?: { readonly open?: () => void; readonly select?: () => void; readonly actionLabel?: string; readonly icon?: Icon; readonly color?: string; }): void {
		this.open = options?.open;
		this.select = options?.select;
		this.label.setTitle(title);
		if (this.preview) this.preview.setFallback(options?.actionLabel ?? title);
		else if (options?.actionLabel) this.button.title = options.actionLabel;
		else this.button.removeAttribute('title');
		if (options?.actionLabel) this.button.setAttribute('aria-label', options.actionLabel);
		else this.button.removeAttribute('aria-label');
		const customIcon = options?.icon;
		const color = options?.color ?? '';
		if (this.kind === 'project') {
			this.projectIcon = customIcon;
			this.icon.style.color = color;
			this.renderIcon();
			return;
		}
		this.icon.style.color = customIcon ? '' : color;
		if (customIcon) {
			if (this.appearanceIcon.firstElementChild?.getAttribute('data-ash-icon-id') !== customIcon.id) {
				this.appearanceIcon.replaceChildren();
				appendIcon(customIcon, this.appearanceIcon);
			}
			this.appearanceIcon.style.color = color;
			if (!this.appearanceIcon.parentElement) this.label.element.before(this.appearanceIcon);
		} else {
			this.appearanceIcon.remove();
		}
	}

	setProjectStatus(status: ISessionStatusIcon | undefined): void {
		this.projectStatus = status;
		this.renderProjectStatus();
	}

	private renderProjectStatus(): void {
		const status = this.collapsed ? this.projectStatus : undefined;
		if (!this.statusDescription || (!status && !this.statusSlot)) return;
		const label = status?.label ?? '';
		if (this.statusDescription.textContent !== label) this.statusDescription.textContent = label;
		if (!this.statusSlot) {
			this.statusSlot = h(this.button.ownerDocument, 'span', { className: 'ash-sessions-list-project-status', attributes: { 'aria-hidden': 'true' } });
			this.statusIcon = this._register(this.instantiation.createInstance(SessionStatusIcon, this.statusSlot));
		}
		this.statusIcon?.setStatus(status);
		if (status) {
			if (!this.statusSlot.parentElement) this.button.append(this.statusSlot);
		} else {
			this.statusSlot.remove();
		}
	}

	renderCollapse(collapsed: boolean, collapsible: boolean): void {
		this.collapsed = collapsed;
		const interactive = collapsible || (this.kind === 'project' && !!this.contextMenu);
		this.group.setInteractive(interactive);
		this.group.heading.classList.toggle('ash-sessions-list-section-static', !interactive);
		if (collapsible) this.button.setAttribute('aria-expanded', String(!collapsed));
		else this.button.removeAttribute('aria-expanded');
		if (this.subgroup) this.renderIcon();
		this.renderProjectStatus();
	}

	private renderIcon(): void {
		const chevron = this.collapsed ? Lxicon.chevronRightCompact : Lxicon.chevronDownCompact;
		const icon = this.projectIcon ?? (this.kind === 'project' && this.mode === 'chat'
			? this.collapsed ? Lxicon.projects : Lxicon.projectsFilled
			: this.collapsed ? Lxicon.folder : Lxicon.folderOpened);
		const showChevron = this.kind === 'project' && this.button.hasAttribute('aria-expanded');
		const glyphs = this.icon.querySelectorAll(':scope > .ash-icon');
		if (glyphs[0]?.getAttribute('data-ash-icon-id') !== icon.id
			|| glyphs[1]?.getAttribute('data-ash-icon-id') !== (showChevron ? chevron.id : undefined)) {
			for (const glyph of glyphs) glyph.remove();
			appendIcon(icon, this.icon);
			if (showChevron) {
				appendIcon(chevron, this.icon).classList.add('ash-sessions-list-chevron', 'ash-sessions-list-project-chevron');
			}
		}
	}

	protected override disposeCore(): void {
		super.disposeCore();
		this.domNode.remove();
	}
}
