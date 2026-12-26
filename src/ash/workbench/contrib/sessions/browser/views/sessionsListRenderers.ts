import '../../../../../base/browser/ui/edgeFade.css';
import { addDisposableListener, getActiveElement, getWindow, h } from '../../../../../base/browser/dom.js';
import { observeResize } from '../../../../../base/browser/observer.js';
import { AbstractDisposable, Disposable, MutableDisposable, type IDisposable, toDisposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { bindSidebarShortcut } from '../parts/sidebar/sidebarShortcut.js';
import type { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { appendIcon, getRegisteredIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { autorun, derived, type IObservable } from '../../../../../base/common/observable.js';
import type { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import '../media/sessionsList.css';
import '../media/sessionHoverContent.css';
import type { ContextMenuAnchor, IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { AnchorAxisAlignment } from '../../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { setAriaAttribute } from '../../../../../base/browser/ui/aria/aria.js';
import { createLoadingSpinner } from '../../../../../base/browser/ui/loadingSpinner/loadingSpinner.js';
import type { IAction } from '../../../../../base/common/actions.js';
import type { Icon } from '../../../../../base/common/icon.js';
import { localize } from '../../../../../nls.js';
import { MenuEntryActionViewItem } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuWorkbenchToolBar, WorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../../platform/actions/browser/toolbar.js';
import { MenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import type { IContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import type { IHoverService } from '../../../../../platform/hover/browser/hoverService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { projectFolders, type ProjectSummary } from '../../../../../platform/projects/common/projectService.js';
import { InlineEditInputBox, inlineRenameOptions } from '../../../../browser/parts/views/inlineEditInputBox.js';
import { ViewNotification } from '../../../../browser/parts/views/viewNotification.js';
import type { IEditableData } from '../../../../common/views.js';
import { sessionNameLabel } from './sessionsListCommon.js';
import type { ISessionsListNotice, SessionsListMode } from '../sessionsListModelService.js';
import { SidebarGroup } from '../parts/sidebar/sidebarGroup.js';
import { Menus } from '../menus.js';
import { SidebarProjectPinStateContext, type SidebarProjectMenuTarget } from '../projects/projectsActions.js';
import { SessionStatusIcon, type ISessionStatusIcon } from '../sessionStatusIcon.js';
import { SessionListPreview } from '../sessionHoverContent.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../../base/common/cancellation.js';
import { artifactBindingKey, getThreadArtifactBindings } from '../../common/artifactSessionBinding.js';
import { getArtifactIcon, getArtifactTitle } from '../artifact/artifactKindPresentation.js';
import type { ThemeIcon } from '../../../../../base/common/themables.js';
import type { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { colorCssVariable } from '../../../../../platform/theme/common/colorUtils.js';
import type { SessionManagementInfo } from '../../../../services/sessions/common/session.js';
import { SessionLeadingIcon } from '../ui/sessionLeadingIcon.js';
import { getSessionListStatus, sessionManagementLabel } from './sessionsListHelpers.js';
import type { SessionsCatalogRow } from './sessionsCatalogList.js';
import type { SessionScheduledRequestsCard } from './sessionScheduledRequestsCard.js';
import type { SessionListElement, SessionTemplateId } from './sessionsListCommon.js';

export class SessionNotificationRenderer extends Disposable {
	constructor(container: HTMLElement, mode: SessionsListMode, notices: IObservable<readonly ISessionsListNotice[]>,
		instantiation: IInstantiationService, restoreFocus: () => void) {
		super();
		const active = derived(reader => notices.read(reader).find(notice => !notice.mode || notice.mode === mode));
		const view = this._register(new DisposableStore());
		this._register(autorun(reader => {
			const notice = active.read(reader);
			view.clear();
			if (!notice) return;
			const region = h(container.ownerDocument, 'section', { className: 'ash-sessions-list-notice' });
			container.append(region);
			view.add(instantiation.createInstance(ViewNotification, region, {
				...notice, dismiss: { run: () => notice.dismiss() },
			}));
			view.add(toDisposable(() => {
				if (region.contains(getActiveElement(region.ownerDocument))) restoreFocus();
				region.remove();
			}));
			view.add(addDisposableListener(region, 'keydown', event => {
				if (event.key === 'Escape' && !event.isComposing) {
					event.stopPropagation();
					event.preventDefault();
					notice.dismiss();
				}
			}));
		}));
	}
}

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

function prepareInlineRename(row: HTMLElement, project: boolean): string {
	// Measure before hiding the label so leading status and pull request icons keep their space.
	const label = row.querySelector(project ? '.ash-sessions-list-section-label' : '.ash-sessions-list-label')!;
	const labelBounds = label.getBoundingClientRect();
	const rowBounds = row.getBoundingClientRect();
	const titleInset = getWindow(row).getComputedStyle(row).direction === 'rtl'
		? rowBounds.right - labelBounds.right : labelBounds.left - rowBounds.left;
	row.classList.add('renaming');
	return `${titleInset}px`;
}

export function resumeInlineRename(row: HTMLElement, project: boolean, editor: InlineEditInputBox): void {
	editor.inputBox.element.style.setProperty('--sessions-rename-start', prepareInlineRename(row, project));
	editor.resume(row);
}

export function renderInlineRename(instantiation: IInstantiationService, row: HTMLElement, project: boolean, data: IEditableData): InlineEditInputBox {
	const inset = prepareInlineRename(row, project);
	const editor = instantiation.createInstance(InlineEditInputBox, row, data, {
		...inlineRenameOptions,
		ariaLabel: project ? localize('projects.appearanceProject', 'Project name') : sessionNameLabel,
	});
	editor.inputBox.element.style.setProperty('--sessions-rename-start', inset);
	return editor;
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
	private toggle?: () => void;
	private unpin?: () => void;
	private showMenu?: (delegate: IContextMenuDelegate) => void;
	private readonly projectTarget = { projectId: '', actions: { unpin: () => this.unpin?.() } };
	private collapsed = true;
	private projectStatus: ISessionStatusIcon | undefined;
	private statusIcon: SessionStatusIcon | undefined;
	private statusSlot: HTMLElement | undefined;

	private get subgroup(): boolean { return this.kind !== 'section'; }
	get title(): string { return this.label.title; }

	constructor(document: Document, private readonly kind: SessionListSectionKind, private readonly mode: 'chat' | 'code',
		navigationOnly: boolean,
		@IContextKeyService contextKeys: IContextKeyService, @IInstantiationService private readonly instantiation: IInstantiationService,
		@ILabelService private readonly labels: ILabelService) {
		super();
		this.label = this._register(new SessionListTitle(document, 'ash-sessions-list-section-label ash-sidebar-tree-label', kind === 'project' ? 'fade' : 'static'));
		this.group = new SidebarGroup(document, this.label.element, this.subgroup ? 'leading' : 'trailing', navigationOnly ? 'div' : 'h3');
		this.domNode = this.group.element;
		this.domNode.classList.add(this.subgroup ? 'ash-sessions-list-subgroup' : 'ash-sessions-list-section');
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
		if (kind === 'project') {
			this.domNode.classList.add('ash-sessions-list-project-row');
			if (navigationOnly) this.domNode.classList.add('ash-sessions-list-project-navigation');
			const more = this.moreAction = rowMoreAction(() => this.moreDropdown?.show(true), true);
			const context = this._register(contextKeys.createScoped(this.domNode));
			this.projectPinState = SidebarProjectPinStateContext.bindTo(context);
			this.actions = this._register(instantiation.createInstance(MenuWorkbenchToolBar, this.domNode, Menus.SessionSectionToolbar, {
				ariaLabel: localize('projects.toolbar', 'Project actions'),
				tabNavigation: 'each-action',
				contextKeyService: context,
				menuOptions: { arg: this.projectTarget satisfies SidebarProjectMenuTarget },
				actionViewItemProvider: (action, options) => {
					const iconOptions = { ...options, iconOnly: true };
					if (action === more) {
						return this.moreDropdown = new DropdownMenuActionViewItem(action,
							() => this.projectActions?.(this.moreButton ?? this.button) ?? [], {
							showContextMenu: delegate => this.showMenu?.(delegate),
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
				if (this.button.hasAttribute('aria-expanded')) this.toggle?.();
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

	bindActions(element: SessionListElement, showMenu: (delegate: IContextMenuDelegate) => void, toggle: () => void, unpin?: () => void): void {
		this.projectTarget.projectId = element.projectId ?? '';
		this.showMenu = showMenu;
		this.toggle = toggle;
		this.unpin = unpin;
	}

	reset(): void {
		this.moreDropdown?.hide();
		this.preview?.reset();
		this.open = this.select = this.toggle = this.unpin = undefined;
		this.projectTarget.projectId = '';
		this.showMenu = undefined;
		this.projectActions = this.contextMenu = undefined;
		this.setProjectNewSession(undefined);
		this.setProjectStatus(undefined);
		if (this.spinner) this.setLoading(false);
	}

	setContextMenu(menu: ((anchor: ContextMenuAnchor) => void) | undefined): void {
		this.contextMenu = menu;
		if (this.actions) this.actions.element.hidden = !menu;
		setAriaAttribute(this.button, 'haspopup', menu ? 'menu' : undefined);
	}

	setProjectMenu(actions: ((anchor: ContextMenuAnchor) => IAction[]) | undefined): void {
		this.projectActions = actions;
		this.setContextMenu(actions && (anchor => this.showMenu?.({
			getAnchor: () => anchor, getActions: () => actions(anchor),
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

export class SessionPlaceholderTemplate {
	readonly domNode: HTMLElement;
	readonly button = undefined;

	constructor(document: Document, status: boolean) {
		this.domNode = h(document, 'p', { className: status ? 'ash-sessions-empty' : 'ash-sessions-list-project-empty' });
	}

	renderCollapse(): void { }
	reset(): void { }
	dispose(): void { this.domNode.remove(); }
}

export class SessionItemTemplate extends AbstractDisposable {
	readonly domNode: HTMLElement;
	private element?: SessionListElement;
	readonly scheduledCard = new MutableDisposable<SessionScheduledRequestsCard>();
	get target() { return this.element?.data.item?.target; }
	private menuRequest?: CancellationTokenSource;
	readonly leadingIcon?: SessionLeadingIcon;
	private artifactKey: string | undefined;
	private customIcon: Icon | undefined;
	private defaultIcon: Icon | undefined;
	readonly button: HTMLButtonElement;
	readonly preview: SessionListPreview;
	private readonly actions: WorkbenchToolBar;
	private readonly moreAction: IAction;
	private readonly row: SessionListRowRenderer;
	private readonly pullRequest: HTMLSpanElement;
	private readonly statusAnnouncement: HTMLSpanElement;
	private managementDescription: string | undefined;
	private catalogCollapsed = false;
	private collapsedStatus: SessionsCatalogRow['status'];
	private updateCatalogPreview?: (statusLabel: string | undefined) => void;
	private pullRequestDescription = '';
	private pullRequestIconKey: string | undefined;
	private open: () => void = () => { };
	private readonly clickListener;
	private readonly contextListeners;
	private getActions: ((token: CancellationToken) => IAction[] | Promise<IAction[]>) | undefined;
	private moreDropdown: DropdownMenuActionViewItem | undefined;
	private catalogRow: SessionsCatalogRow | undefined;
	private toggleForks: (() => void) | undefined;
	private toggleThreads?: () => void;

	constructor(ownerDocument: Document, contextMenus: IContextMenuService, mode: 'chat' | 'code',
		template: SessionTemplateId, instantiation: IInstantiationService,
		showMenuForRow: (item: SessionListElement, delegate: IContextMenuDelegate) => void,
		private readonly onActivate: (id: string) => void, private readonly didPinCatalogRow: (item: SessionListElement, id: string) => void,
		pickIcon: (item: SessionListElement, icon: Icon | undefined) => void,
	) {
		super();
		const leadingIcon = this.leadingIcon = template === 'draft' || template === 'command' ? undefined
			: instantiation.createInstance(SessionLeadingIcon, ownerDocument, '',
				template === 'reference' || template === 'catalogStatic' ? undefined : (icon: Icon | undefined) => {
					if (this.element) pickIcon(this.element, icon);
				});
		this.row = new SessionListRowRenderer(ownerDocument, leadingIcon?.element);
		this.domNode = this.row.element;
		this.button = this.row.button;
		this.preview = new SessionListPreview(this.button, this.domNode);
		this.moreAction = rowMoreAction(() => this.moreDropdown?.show(true), false);
		this.actions = new WorkbenchToolBar(this.domNode, contextMenus, {
			actionViewItemProvider: (action, options) => {
				if (action !== this.moreAction) return undefined;
				return this.moreDropdown = new DropdownMenuActionViewItem(action, token => this.getActions?.(token) ?? [], {
					showContextMenu: delegate => { if (this.element) showMenuForRow(this.element, delegate); },
				}, { ...options, iconOnly: true }, getRowMoreMenuAnchor);
			},
			ariaLabel: mode === 'code' ? localize('sessions.list.sessionActions', 'Session actions') : localize('sessions.list.actions', 'Chat actions'),
		});
		this.actions.element.classList.add('ash-sessions-list-actions');
		this.actions.element.hidden = true;
		this.row.observeActions(this.actions.element);
		this.statusAnnouncement = h(ownerDocument, 'span', {
			className: 'ash-aria-live',
			attributes: { 'aria-live': 'polite' },
		});
		this.domNode.append(this.statusAnnouncement);
		this.pullRequest = h(ownerDocument, 'span');
		this.pullRequest.className = 'ash-sessions-list-pr';
		this.pullRequest.setAttribute('aria-hidden', 'true');
		this.pullRequest.hidden = true;
		// Keep attention metadata clear of the trailing hover actions.
		this.button.prepend(this.pullRequest);
		if (mode === 'code' && !leadingIcon) {
			this.button.prepend(appendIcon(Lxicon.circle, this.button));
		}
		this.button.setAttribute('aria-current', 'false');
		this.clickListener = addDisposableListener(this.button, 'click', () => this.activate());
		const showMenu = (event: MouseEvent | KeyboardEvent): void => {
			if (!this.getActions) return;
			event.preventDefault(); event.stopPropagation();
			const keyboard = event.type !== 'contextmenu';
			if (keyboard && event.target === this.moreButton) {
				this.moreDropdown?.show(true);
				return;
			}
			const anchor = keyboard ? this.button : {
				x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY, targetWindow: getWindow(this.domNode),
			};
			this.menuRequest?.dispose(true);
			const request = this.menuRequest = new CancellationTokenSource();
			const present = (actions: IAction[]) => {
				if (this.element && request === this.menuRequest && actions.length && this.domNode.isConnected) showMenuForRow(this.element, {
					getAnchor: () => anchor, getActions: () => actions, autoSelectFirstItem: keyboard,
					focusRestore: keyboard ? this.button : undefined,
				});
			};
			const actions = this.getActions(request.token);
			if (actions instanceof Promise) void actions.then(present);
			else present(actions);
		};
		this.contextListeners = [
			addDisposableListener(this.domNode, 'contextmenu', showMenu),
			addDisposableListener(this.domNode, 'keydown', event => {
				if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) showMenu(event);
			}),
		];
	}

	renderCollapse(collapsed: boolean, collapsible: boolean): void {
		if (this.toggleThreads) {
			const toggle = this.actions.element.querySelector('[data-action-id="sessions.list.threads"] button');
			if (toggle) setAriaAttribute(toggle, 'expanded', String(!collapsed));
			return;
		}
		if (!this.toggleForks) return;
		this.catalogCollapsed = collapsed && collapsible;
		this.updateCatalogStatus();
		const toggle = this.actions.element.querySelector('[data-action-id="sessions.list.forkTree"] button');
		if (toggle) setAriaAttribute(toggle, 'expanded', collapsible ? String(!collapsed) : undefined);
	}

	bind(element: SessionListElement, current: boolean, customId: string | undefined, chatStorage: IStorageService | undefined,
		hoverService: IHoverService | undefined, toggle: () => void, getActions?: (token: CancellationToken) => IAction[] | Promise<IAction[]>): void {
		this.element = element;
		const { title, item } = element.data;
		if (!item) return;
		const { catalog, standalone } = item;
		if (catalog) {
			const reference = element.template === 'reference';
			this.updateCatalogRow(catalog, current, item.open, item.openForkSource, item.toggleForks, reference, item.collapsedStatus,
				statusLabel => this.preview.update(hoverService, {
					kind: 'chatConversation', title, projectName: item.projectName, timestamp: catalog.updatedAt ?? catalog.createdAt,
					timestampSource: catalog.timestampSource, statusLabel,
				}));
			if (standalone) this.button.setAttribute('aria-description', standalone.description);
			else this.button.removeAttribute('aria-description');
			if (getActions) this.setContextMenu(getActions);
		} else {
			this.defaultIcon = item.defaultIcon;
			this.customIcon = customId ? getRegisteredIcon(customId, this.domNode.ownerDocument) : undefined;
			this.update(title, current, item.open, item.management);
			if (getActions) this.setContextMenu(getActions);
			if (item.preview) this.preview.update(hoverService, item.preview);
			this.updatePullRequests(item.pullRequest?.icon, item.pullRequest?.description ?? '');
			this.setThreadToggle(element.sessionCollapseId, toggle);
		}
		this.updateRestingIcon(chatStorage, !!element.parentProjectId);
	}

	reset(): void {
		this.element = undefined;
		this.scheduledCard.clear();
		this.menuRequest?.dispose(true);
		this.menuRequest = undefined;
		this.moreDropdown?.hide();
		this.leadingIcon?.closePicker();
		this.leadingIcon?.setNavigationAction(undefined);
		this.preview.reset();
		this.artifactKey = undefined;
		this.catalogRow = undefined;
		this.catalogCollapsed = false;
		this.collapsedStatus = undefined;
		this.updateCatalogPreview = undefined;
		this.toggleForks = this.toggleThreads = undefined;
		this.getActions = undefined;
		this.open = () => { };
		this.actions.element.hidden = true;
		this.button.removeAttribute('aria-description');
		this.setDisabled(false, false);
		this.row.current = false;
	}

	private setThreadToggle(id: string | undefined, run: () => void): void {
		this.toggleThreads = id ? run : undefined;
		if (this.domNode.dataset.sessionCollapseId === id) return;
		if (id === undefined) {
			delete this.domNode.dataset.sessionCollapseId;
			this.actions.setActions([this.moreAction]);
			return;
		}
		this.domNode.dataset.sessionCollapseId = id;
		const label = localize('sessions.list.threads', 'Session threads');
		this.actions.setActions([{ id: 'sessions.list.threads', label, tooltip: label, enabled: true, icon: Lxicon.gitBranch, run: () => this.toggleThreads?.() }, this.moreAction]);
	}

	private setContextMenu(actions: (token: CancellationToken) => IAction[] | Promise<IAction[]>): void {
		this.getActions = actions;
		if (!this.moreButton) this.actions.setActions([this.moreAction]);
		this.actions.element.hidden = false;
		if (this.catalogRow) this.setDisabled(!!this.catalogRow.disabled, !!this.catalogRow.actionsDisabled);
	}

	get moreButton(): HTMLButtonElement | null {
		return this.actions.element.querySelector('[data-action-id="sessions.list.more"] button');
	}

	private setDisabled(disabled: boolean, actionsDisabled: boolean): void {
		if (this.button.disabled !== disabled) this.button.disabled = disabled;
		const disableActions = disabled || actionsDisabled;
		for (const button of this.domNode.querySelectorAll('button')) {
			if (button !== this.button && button.disabled !== disableActions) button.disabled = disableActions;
		}
	}

	refreshArtifactIcon(storage: IStorageService, key: string): void {
		if (this.artifactKey !== key) return;
		this.artifactKey = undefined;
		this.updateRestingIcon(storage, false);
	}

	private updateRestingIcon(chatStorage: IStorageService | undefined, inProject: boolean): void {
		if (!this.leadingIcon) return;
		const sessionId = this.catalogRow?.sessionId ?? this.target?.sessionId;
		const threadId = this.catalogRow?.rootThreadId ?? this.target?.threadId;
		if (chatStorage && !inProject && !this.customIcon && sessionId && threadId) {
			const key = artifactBindingKey(sessionId, threadId);
			if (this.artifactKey === key) return;
			this.artifactKey = key;
			const bindings = getThreadArtifactBindings(chatStorage, sessionId, threadId);
			if (bindings.length) {
				const counts = new Map<typeof bindings[number]['kind'], number>();
				for (const { kind } of bindings) counts.set(kind, (counts.get(kind) ?? 0) + 1);
				const description = [...counts].map(([kind, count]) => `${getArtifactTitle(kind)} × ${count}`).join(' · ');
				const icon = counts.size === 1 ? getArtifactIcon(bindings[0].kind) : Lxicon.artifacts;
				this.leadingIcon.setRestingIcon(icon, { source: 'artifact', description });
				return;
			}
		} else {
			this.artifactKey = undefined;
		}
		this.leadingIcon.setRestingIcon(this.customIcon ?? (inProject ? undefined : this.defaultIcon));
	}

	private updateCatalogRow(entry: SessionsCatalogRow, selected: boolean, open: () => void, openForkSource: (() => void) | undefined,
		toggleForks: (() => void) | undefined, reference: boolean, collapsedStatus: SessionsCatalogRow['status'],
		updatePreview: (statusLabel: string | undefined) => void): void {
		const previous = this.catalogRow;
		const hadForks = !!this.toggleForks;
		this.catalogRow = entry;
		this.toggleForks = toggleForks;
		this.collapsedStatus = collapsedStatus;
		this.updateCatalogPreview = updatePreview;
		this.updateRow(entry.title, selected, open, this.catalogStatus()?.label);
		if (!previous) {
			this.domNode.classList.add('ash-chat-navigation-row');
			this.button.classList.add('ash-chat-navigation-item');
		}
		const icon = entry.iconId ? getRegisteredIcon(entry.iconId, this.domNode.ownerDocument) : undefined;
		this.customIcon = entry.forkSource ? Lxicon.fork : icon;
		this.defaultIcon = entry.sidebarIcon;
		this.leadingIcon?.setNavigationAction(entry.forkSource && localize('sessions.list.forkSource', 'Forked from: {0}', entry.forkSource.title), openForkSource);
		this.updateCatalogStatus();
		if (!previous || hadForks !== !!toggleForks || !!previous.setPinned !== !!entry.setPinned || previous.pinned !== entry.pinned) {
			const actions: IAction[] = [];
			if (toggleForks) {
				const label = localize('sessions.list.forkTree', 'Chat branches');
				actions.push({
					id: 'sessions.list.forkTree', label, tooltip: label, enabled: true,
					icon: Lxicon.gitBranch, run: () => this.toggleForks?.(),
				});
			}
			if (!reference && entry.setPinned) {
				const label = entry.pinned ? localize('sessions.chatList.unpin', 'Unpin chat') : localize('sessions.chatList.pin', 'Pin chat');
				actions.push({
					id: 'sessions.chatList.pin', label, tooltip: label, enabled: true, checked: !!entry.pinned,
					icon: entry.pinned ? Lxicon.pinFilled : Lxicon.pin,
					run: async () => {
						const item = this.element;
						const row = this.catalogRow;
						if (!item || !row?.setPinned) return;
						await row.setPinned(!row.pinned);
						this.didPinCatalogRow(item, row.id);
					},
				});
			}
			if (!reference) actions.push(this.moreAction);
			this.actions.setActions(actions);
		}
		if (reference) {
			this.actions.element.hidden = !toggleForks;
			this.setDisabled(!!entry.disabled, !!entry.actionsDisabled);
		}
	}

	private catalogStatus(): SessionsCatalogRow['status'] {
		return (this.catalogCollapsed && this.collapsedStatus) || this.catalogRow?.status;
	}

	private updateCatalogStatus(): void {
		const status = this.catalogStatus();
		this.leadingIcon?.setStatus(status);
		this.updateCatalogPreview?.(status?.label);
		this.managementDescription = status?.label;
		this.updateDescription();
		if (this.statusAnnouncement.textContent !== (status?.label ?? '')) {
			this.statusAnnouncement.textContent = status?.label ?? '';
		}
	}

	private update(title: string, selected: boolean, open: () => void, management?: SessionManagementInfo): void {
		const state = sessionManagementLabel(management);
		this.updateRow(title, selected, open, [state, management?.activity?.text, management?.summary].filter(Boolean).join('. '));
		this.leadingIcon?.setStatus(getSessionListStatus(management, state));
		if (this.statusAnnouncement.textContent !== (state ?? '')) this.statusAnnouncement.textContent = state ?? '';
	}

	private updateRow(title: string, selected: boolean, open: () => void, description: string | undefined): void {
		this.row.setTitle(title, title);
		this.leadingIcon?.setTitle(title);
		this.managementDescription = description;
		this.updateDescription();
		this.renderCurrent(selected);
		this.open = open;
	}

	private activate(): void {
		if (this.element) this.onActivate(this.element.id);
		this.open();
	}

	renderCurrent(selected: boolean): void {
		this.row.current = selected;
	}

	private updatePullRequests(icon: ThemeIcon | undefined, description: string): void {
		const iconKey = icon && `${icon.id}:${icon.color?.id}`;
		if (this.pullRequestIconKey !== iconKey) {
			this.pullRequestIconKey = iconKey;
			this.pullRequest.replaceChildren();
			this.pullRequest.hidden = icon === undefined;
			if (icon) {
				appendIcon(icon, this.pullRequest);
				this.pullRequest.style.color = `var(${colorCssVariable(icon.color!.id)})`;
			}
		}
		this.pullRequestDescription = description;
		this.updateDescription();
	}

	private updateDescription(): void {
		const parts = [this.row.title, this.managementDescription, this.pullRequestDescription].filter(Boolean);
		this.preview.setFallback(parts.join('\n'));
		setAriaAttribute(this.button, 'label', parts.join('. '));
	}

	protected override disposeCore(): void {
		this.reset();
		this.scheduledCard.dispose();
		this.preview.dispose();
		this.leadingIcon?.dispose();
		this.clickListener.dispose();
		this.actions.dispose();
		for (const listener of this.contextListeners) listener.dispose();
		this.row.dispose();
	}
}
