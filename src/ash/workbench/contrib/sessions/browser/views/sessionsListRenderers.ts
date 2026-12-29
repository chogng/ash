import '../../../../../base/browser/ui/edgeFade.css';
import { addDisposableListener, getActiveElement, getWindow, h } from '../../../../../base/browser/dom.js';
import { observeResize } from '../../../../../base/browser/observer.js';
import { AbstractDisposable, Disposable, MutableDisposable, type IDisposable, toDisposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { appendIcon, getRegisteredIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { autorun, derived, type IObservable } from '../../../../../base/common/observable.js';
import '../media/sessionsList.css';
import '../media/sessionHoverContent.css';
import type { ContextMenuAnchor, IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { AnchorAxisAlignment } from '../../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { setAriaAttribute } from '../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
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
import { projectFolders, type ProjectAppearance, type ProjectSummary } from '../../../../../platform/projects/common/projectService.js';
import { InlineEditInputBox, inlineRenameOptions } from '../../../../browser/parts/views/inlineEditInputBox.js';
import { ViewNotification } from '../../../../browser/parts/views/viewNotification.js';
import type { IEditableData } from '../../../../common/views.js';
import { sessionNameLabel } from './sessionsListCommon.js';
import type { ISessionsListNotice, SessionsListMode } from '../sessionsListModelService.js';
import type { IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import type { ITreeNode, ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';
import type { ISessionGroup } from '../sessionGroupsService.js';
import { colorCssVariable } from '../../../../../platform/theme/common/colorUtils.js';
import { Menus } from '../menus.js';
import { SidebarProjectPinStateContext, type SidebarProjectMenuTarget } from '../projects/projectsActions.js';
import { SessionStatusIcon, type ISessionStatusIcon } from '../sessionStatusIcon.js';
import { SessionListPreview } from '../sessionHoverContent.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../../base/common/cancellation.js';
import { artifactBindingKey, getThreadArtifactBindings } from '../../common/artifactSessionBinding.js';
import { getArtifactIcon, getArtifactTitle } from '../artifact/artifactKindPresentation.js';
import type { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { getSessionListStatus } from './sessionsListHelpers.js';
import type { SessionScheduledRequestsCard } from './sessionScheduledRequestsCard.js';
import type { SessionListElement, SessionListElementKind } from './sessionsListCommon.js';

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
	readonly trailing: HTMLElement;
	private readonly label: SessionListTitle;
	private fullTitle = '';
	private statusIcon?: SessionStatusIcon;
	private detailIcon?: { slot: HTMLElement; icon: SessionStatusIcon; };

	constructor(document: Document, private readonly instantiation: IInstantiationService) {
		super();
		this.element = h(document, 'div', { className: 'ash-sessions-list-row ash-dnd-gap-content' });
		this.button = h(document, 'button', { className: 'ash-sessions-list-item', attributes: { type: 'button' } });
		this.label = this._register(new SessionListTitle(document, 'ash-sessions-list-label', 'fade'));
		this.button.append(this.label.element);
		this.trailing = h(document, 'div', { className: 'ash-sessions-list-trailing' });
		this.element.append(this.button, this.trailing);
		this.label.observeActions(this.trailing);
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

	setStatus(status: ISessionStatusIcon | undefined, detail?: ISessionStatusIcon): void {
		if (status) this.statusIcon ??= this.createIndicator().icon;
		if (detail) this.detailIcon ??= this.createIndicator();
		this.statusIcon?.setStatus(status);
		// Keep the same detail node when an activity takes the rightmost cell.
		if (this.detailIcon) {
			this.detailIcon.slot.classList.toggle('ash-sessions-list-secondary', !!status && !!detail);
			this.detailIcon.icon.setStatus(detail);
		}
	}

	private createIndicator() {
		const slot = h(this.element.ownerDocument, 'span', { className: 'ash-sessions-list-status', attributes: { 'aria-hidden': 'true' } });
		slot.inert = true;
		this.trailing.append(slot);
		return { slot, icon: this._register(this.instantiation.createInstance(SessionStatusIcon, slot)) };
	}
}

function prepareInlineRename(row: HTMLElement, kind: SessionListElementKind): string {
	// Measure before hiding the label so leading icons keep their space.
	const label = row.querySelector(kind === 'project' || kind === 'group' ? '.ash-sessions-list-section-label' : '.ash-sessions-list-label')!;
	const labelBounds = label.getBoundingClientRect();
	const rowBounds = row.getBoundingClientRect();
	const titleInset = getWindow(row).getComputedStyle(row).direction === 'rtl'
		? rowBounds.right - labelBounds.right : labelBounds.left - rowBounds.left;
	row.classList.add('renaming');
	return `${titleInset}px`;
}

export function resumeInlineRename(row: HTMLElement, kind: SessionListElementKind, editor: InlineEditInputBox): void {
	editor.inputBox.element.style.setProperty('--sessions-rename-start', prepareInlineRename(row, kind));
	editor.resume(row);
}

export function renderInlineRename(instantiation: IInstantiationService, row: HTMLElement, kind: SessionListElementKind, data: IEditableData): InlineEditInputBox {
	const inset = prepareInlineRename(row, kind);
	const editor = instantiation.createInstance(InlineEditInputBox, row, data, {
		...inlineRenameOptions,
		ariaLabel: kind === 'group' ? localize('sessions.list.groupName', 'Group name')
			: kind === 'project' ? localize('projects.appearanceProject', 'Project name') : sessionNameLabel,
	});
	editor.inputBox.element.style.setProperty('--sessions-rename-start', inset);
	return editor;
}

export function rowMoreAction(run: () => void, project: boolean): IAction {
	const label = project
		? localize('sessions.list.projectActions', 'More project actions')
		: localize('sessions.list.more', 'More actions');
	return { id: 'sessions.list.more', label, tooltip: label, icon: Lxicon.ellipsisLarge, enabled: true, run };
}

export function getRowMoreMenuAnchor() {
	return { anchorAxisAlignment: AnchorAxisAlignment.Vertical };
}

export type SessionTemplate = SessionItemTemplate | SessionHeaderTemplate | SessionShowMoreTemplate | SessionPlaceholderTemplate;

export class SessionsTreeDelegate implements IListVirtualDelegate<SessionListElement> {
	firstId?: string;

	constructor(private readonly isCollapsed?: (id: string) => boolean | undefined) { }

	getHeight(element: SessionListElement): number {
		if (element.kind === 'status') return 38;
		const gap = element.parentSection !== undefined ? 2 : element.id !== this.firstId && element.section !== undefined ? 8 : 0;
		const hint = element.data.header?.expandedDescription && !this.isCollapsed?.(element.id);
		return gap + 32 + (hint ? 34 : 0);
	}

	getTemplateId(element: SessionListElement): string {
		switch (element.kind) {
			case 'draft': return SessionItemRenderer.PENDING_TEMPLATE_ID;
			case 'thread':
			case 'reference': return SessionItemRenderer.CHAT_TEMPLATE_ID;
			case 'showMore': return SessionShowMoreRenderer.TEMPLATE_ID;
			case 'group': return SessionGroupRenderer.TEMPLATE_ID;
			case 'section': return SessionSectionRenderer.TEMPLATE_ID;
			case 'project': return SessionSectionRenderer.PROJECT_TEMPLATE_ID;
			case 'status': return SessionPlaceholderRenderer.TEMPLATE_ID;
			default: return SessionItemRenderer.TEMPLATE_ID;
		}
	}
}

type SessionNode = ITreeNode<SessionListElement>;

abstract class SessionTreeRenderer<T extends SessionTemplate> implements ITreeRenderer<SessionListElement, unknown, T> {
	abstract readonly templateId: string;
	protected abstract createTemplate(document: Document): T;
	abstract renderElement(node: SessionNode, index: number, template: T): void;

	renderTemplate(container: HTMLElement): T {
		const template = this.createTemplate(container.ownerDocument);
		container.append(template.domNode);
		return template;
	}

	disposeElement(_node: SessionNode, _index: number, template: T): void { template.reset(); }
	disposeTemplate(template: T): void { template.dispose(); }
}

export type SessionItemActions = (token: CancellationToken) => IAction[] | Promise<IAction[]>;

export class SessionItemRenderer extends SessionTreeRenderer<SessionItemTemplate> {
	// Share the row controls, but recycle branches, pending drafts and top-level sessions separately.
	static readonly TEMPLATE_ID = 'session-item';
	static readonly CHAT_TEMPLATE_ID = 'session-chat-item';
	static readonly PENDING_TEMPLATE_ID = 'pending-session';

	constructor(
		private readonly mode: SessionsListMode,
		private readonly contextMenus: IContextMenuService,
		private readonly instantiation: IInstantiationService,
		private readonly delegate: {
			showMenu(item: SessionListElement, delegate: IContextMenuDelegate): void;
			activate(id: string): void;
			toggleBranches(id: string): void;
			readonly storage: IStorageService;
			readonly hoverService: IHoverService | undefined;
			isCurrent(id: string): boolean;
			getActions(element: SessionListElement): SessionItemActions | undefined;
			updateScheduledCard(template: SessionItemTemplate): void;
		},
		readonly templateId: string = SessionItemRenderer.TEMPLATE_ID,
	) { super(); }

	protected createTemplate(document: Document): SessionItemTemplate {
		return new SessionItemTemplate(document, this.contextMenus, this.mode, this.instantiation,
			this.delegate.showMenu, this.delegate.activate, this.delegate.toggleBranches);
	}

	renderElement({ element }: SessionNode, _index: number, template: SessionItemTemplate): void {
		const { storage, hoverService } = this.delegate;
		template.bind(element, this.delegate.isCurrent(element.id), storage, hoverService, this.delegate.getActions(element));
		this.delegate.updateScheduledCard(template);
	}
}

interface SessionHeaderDelegate {
	bindHeader(element: SessionListElement, template: SessionHeaderTemplate): void;
}

export class SessionSectionRenderer extends SessionTreeRenderer<SessionHeaderTemplate> {
	static readonly TEMPLATE_ID = 'session-section';
	// Projects retain their own toolbar, preview and status controls across row reuse.
	static readonly PROJECT_TEMPLATE_ID = 'session-project-section';

	constructor(
		private readonly instantiation: IInstantiationService,
		private readonly mode: SessionsListMode,
		private readonly delegate: SessionHeaderDelegate & {
			getProjectAppearance(project: ProjectSummary): ProjectAppearance;
			bindProject(element: SessionListElement, template: SessionHeaderTemplate): void;
		},
		readonly templateId: string = SessionSectionRenderer.TEMPLATE_ID,
	) { super(); }

	protected createTemplate(document: Document): SessionHeaderTemplate {
		const kind = this.templateId === SessionSectionRenderer.PROJECT_TEMPLATE_ID ? 'project' : 'section';
		return this.instantiation.createInstance(SessionHeaderTemplate, document, kind, this.mode);
	}

	renderElement({ element }: SessionNode, _index: number, template: SessionHeaderTemplate): void {
		this.delegate.bindHeader(element, template);
		const { project, projectAppearance } = element.data.header!;
		const appearance = project ? this.delegate.getProjectAppearance(project) : projectAppearance;
		template.update(element.data.title, {
			icon: appearance?.icon ? getRegisteredIcon(appearance.icon, template.domNode.ownerDocument) : undefined,
			color: appearance?.color ? `var(${colorCssVariable(appearance.color)})` : undefined,
		});
		if (element.projectId) this.delegate.bindProject(element, template);
	}
}

export class SessionGroupRenderer extends SessionTreeRenderer<SessionHeaderTemplate> {
	static readonly TEMPLATE_ID = 'session-group';
	readonly templateId = SessionGroupRenderer.TEMPLATE_ID;

	constructor(
		private readonly instantiation: IInstantiationService,
		private readonly mode: SessionsListMode,
		private readonly delegate: SessionHeaderDelegate & {
			showGroupMenu(element: SessionListElement, template: SessionHeaderTemplate, group: ISessionGroup, anchor: ContextMenuAnchor): void;
		},
	) { super(); }

	protected createTemplate(document: Document): SessionHeaderTemplate {
		return this.instantiation.createInstance(SessionHeaderTemplate, document, 'section', this.mode);
	}

	renderElement({ element }: SessionNode, _index: number, template: SessionHeaderTemplate): void {
		this.delegate.bindHeader(element, template);
		const { title, header } = element.data;
		const group = header!.group!;
		const open = header!.open;
		template.update(title, {
			open, expandedDescription: header!.expandedDescription,
			actionLabel: open ? localize('sessions.list.openComparison', 'Open comparison {0}', title) : undefined,
			color: group.color ? `var(${colorCssVariable(group.color)})` : undefined,
		});
		template.setContextMenu(anchor => this.delegate.showGroupMenu(element, template, group, anchor));
	}
}

class SessionShowMoreTemplate extends SessionListRowRenderer {
	get domNode(): HTMLElement { return this.element; }
	open?: () => void;

	constructor(document: Document, instantiation: IInstantiationService) {
		super(document, instantiation);
		this._register(addDisposableListener(this.button, 'click', () => this.open?.()));
	}

	renderCollapse(): void { }
	reset(): void { this.open = undefined; }
}

export class SessionShowMoreRenderer extends SessionTreeRenderer<SessionShowMoreTemplate> {
	static readonly TEMPLATE_ID = 'session-show-more';
	readonly templateId = SessionShowMoreRenderer.TEMPLATE_ID;

	constructor(private readonly instantiation: IInstantiationService) { super(); }

	protected createTemplate(document: Document): SessionShowMoreTemplate {
		return new SessionShowMoreTemplate(document, this.instantiation);
	}

	renderElement({ element }: SessionNode, _index: number, template: SessionShowMoreTemplate): void {
		template.setTitle(element.data.title, element.data.title);
		template.open = element.data.item?.open;
	}
}

export class SessionPlaceholderRenderer extends SessionTreeRenderer<SessionPlaceholderTemplate> {
	static readonly TEMPLATE_ID = 'session-placeholder';
	readonly templateId = SessionPlaceholderRenderer.TEMPLATE_ID;

	protected createTemplate(document: Document): SessionPlaceholderTemplate {
		return new SessionPlaceholderTemplate(document);
	}

	renderElement({ element }: SessionNode, _index: number, template: SessionPlaceholderTemplate): void {
		template.domNode.textContent = element.data.title;
	}
}

export class SessionHeaderTemplate extends Disposable {
	private static nextStatusId = 0;
	private expandedDescription?: string;
	private readonly statusDescription: HTMLElement | undefined;
	readonly domNode: HTMLElement;
	readonly button: HTMLButtonElement;
	readonly preview: SessionListPreview | undefined;
	private readonly heading: HTMLElement;
	private description?: HTMLParagraphElement;
	private readonly label: SessionListTitle;
	private readonly icon: HTMLElement;
	private readonly appearanceIcon: HTMLElement;
	private customIcon: Icon | undefined;
	private readonly actions: MenuWorkbenchToolBar | undefined;
	private readonly moreAction: IAction | undefined;
	private moreDropdown: DropdownMenuActionViewItem | undefined;
	private projectActions: ((anchor: ContextMenuAnchor) => IAction[]) | undefined;
	private startSession: (() => void) | undefined;
	private readonly projectPinState: IContextKey<typeof SidebarProjectPinStateContext.defaultValue> | undefined;
	private spinner: HTMLSpanElement | undefined;
	private open: (() => void) | undefined;
	private contextMenu: ((anchor: ContextMenuAnchor) => void) | undefined;
	private toggle?: () => void;
	private unpin?: () => void;
	private showMenu?: (delegate: IContextMenuDelegate) => void;
	private readonly projectTarget = { projectId: '', actions: { unpin: () => this.unpin?.() } };
	private collapsed = true;
	private projectStatus: ISessionStatusIcon | undefined;
	private statusIcon: SessionStatusIcon | undefined;
	private statusSlot: HTMLElement | undefined;

	get title(): string { return this.label.title; }

	constructor(document: Document, private readonly kind: 'section' | 'project', private readonly mode: 'chat' | 'code',
		@IContextKeyService contextKeys: IContextKeyService, @IInstantiationService private readonly instantiation: IInstantiationService,
		@ILabelService private readonly labels: ILabelService) {
		super();
		this.label = this._register(new SessionListTitle(document, 'ash-sessions-list-section-label', kind === 'project' ? 'fade' : 'static'));
		this.domNode = h(document, 'section', { className: 'ash-sessions-list-section' });
		this.heading = h(document, 'h3', { className: 'ash-sessions-list-section-heading' });
		this.button = h(document, 'button', { className: 'ash-sessions-list-section-toggle', attributes: { type: 'button' } });
		this.icon = h(document, 'span', { className: 'ash-sessions-list-section-chevron', attributes: { 'aria-hidden': 'true' } });
		appendIcon(Lxicon.chevronRightCompact, this.icon).classList.add('ash-sessions-list-section-chevron-collapsed');
		appendIcon(Lxicon.chevronDownCompact, this.icon).classList.add('ash-sessions-list-section-chevron-expanded');
		this.button.append(this.label.element, this.icon);
		this.heading.append(this.button);
		this.domNode.append(this.heading);
		this.preview = kind === 'project' ? this._register(new SessionListPreview(this.button, this.domNode)) : undefined;
		if (kind === 'project') {
			this.icon.classList.add('ash-sessions-list-project-icon');
			// The hover appends its own description ID while the preview is open.
			this.statusDescription = h(document, 'span');
			this.statusDescription.id = `ash-project-status-${++SessionHeaderTemplate.nextStatusId}`;
			this.statusDescription.hidden = true;
			this.domNode.append(this.statusDescription);
			setAriaAttribute(this.button, 'describedby', this.statusDescription.id);
		}
		this.appearanceIcon = h(document, 'span', { className: 'ash-sessions-list-appearance-icon' });
		if (kind === 'project') {
			this.domNode.classList.add('ash-sessions-list-project-row');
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
			else if (this.button.hasAttribute('aria-expanded')) this.toggle?.();
		}));
		this._register(addDisposableListener(this.domNode, 'contextmenu', event => {
			if (!this.contextMenu || this.domNode.classList.contains('renaming')) return;
			event.preventDefault();
			event.stopPropagation();
			this.contextMenu({ x: event.clientX, y: event.clientY, targetWindow: getWindow(this.button) });
		}));
		this._register(addDisposableListener(this.domNode, 'keydown', event => {
			if (event.key === 'Enter' || event.key === ' ') {
				event.stopPropagation();
				return;
			}
			if (this.contextMenu && !this.domNode.classList.contains('renaming') && (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey)) {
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
		this.expandedDescription = undefined;
		this.renderDescription();
		this.moreDropdown?.hide();
		this.preview?.reset();
		this.open = this.toggle = this.unpin = undefined;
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
			id: 'sessions.list.newProjectSession', label, tooltip: label, icon: Lxicon.addLarge, enabled: true, run: async () => this.startSession?.(),
		}] : [this.moreAction]);
	}

	update(title: string, options?: { readonly open?: () => void; readonly actionLabel?: string; readonly expandedDescription?: string; readonly icon?: Icon; readonly color?: string; }): void {
		this.open = options?.open;
		this.expandedDescription = options?.expandedDescription;
		this.label.setTitle(title);
		if (this.preview) this.preview.setFallback(options?.actionLabel ?? title);
		else if (options?.actionLabel) this.button.title = options.actionLabel;
		else this.button.removeAttribute('title');
		if (options?.actionLabel) this.button.setAttribute('aria-label', options.actionLabel);
		else this.button.removeAttribute('aria-label');
		this.customIcon = options?.icon;
		const color = options?.color ?? '';
		this.icon.style.color = this.kind === 'section' && !this.customIcon ? color : '';
		this.appearanceIcon.style.color = color;
	}

	private renderAppearanceIcon(expanded: boolean): void {
		let icon = this.customIcon;
		if (!icon && this.kind === 'project') {
			icon = this.mode === 'chat'
				? expanded ? Lxicon.projectsFilled : Lxicon.projects
				: expanded ? Lxicon.folderOpened : Lxicon.folder;
		}
		if (!icon) {
			this.appearanceIcon.remove();
			return;
		}
		if (this.appearanceIcon.firstElementChild?.getAttribute('data-ash-icon-id') !== icon.id) {
			this.appearanceIcon.replaceChildren();
			appendIcon(icon, this.appearanceIcon);
		}
		if (this.appearanceIcon.nextElementSibling !== this.label.element) this.label.element.before(this.appearanceIcon);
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

	// The description shares the row's drop target without extending the toggle or selecting the row.
	private renderDescription(): void {
		const text = this.collapsed ? undefined : this.expandedDescription;
		if (!text && !this.description) return;
		this.button.ariaDescription = text ?? null;
		if (!text) {
			this.description?.remove();
			return;
		}
		if (!this.description) {
			this.description = h(this.domNode.ownerDocument, 'p', { className: 'ash-sessions-list-section-description' });
			for (const type of ['click', 'auxclick', 'dblclick'] as const) {
				this._register(addDisposableListener(this.description, type, event => event.stopPropagation()));
			}
		}
		if (this.description.textContent !== text) this.description.textContent = text;
		if (!this.description.parentElement) this.domNode.append(this.description);
	}

	renderCollapse(collapsed: boolean, collapsible: boolean): void {
		this.collapsed = collapsed;
		this.renderDescription();
		const interactive = collapsible || (this.kind === 'project' && !!this.contextMenu);
		if (interactive && this.button.parentElement !== this.heading) {
			this.button.prepend(this.label.element);
			this.heading.replaceChildren(this.button);
		} else if (!interactive && this.label.element.parentElement !== this.heading) {
			this.heading.replaceChildren(this.label.element);
		}
		this.heading.classList.toggle('ash-sessions-list-section-static', !interactive);
		if (collapsible) this.button.setAttribute('aria-expanded', String(!collapsed));
		else this.button.removeAttribute('aria-expanded');
		this.renderAppearanceIcon(collapsible && !collapsed);
		this.renderProjectStatus();
	}

	protected override disposeCore(): void {
		super.disposeCore();
		this.domNode.remove();
	}
}

export class SessionPlaceholderTemplate {
	readonly domNode: HTMLElement;
	readonly button = undefined;

	constructor(document: Document) {
		this.domNode = h(document, 'p', { className: 'ash-sessions-empty' });
	}

	renderCollapse(): void { }
	reset(): void { }
	dispose(): void { this.domNode.remove(); }
}

export class SessionItemTemplate extends AbstractDisposable {
	readonly domNode: HTMLElement;
	private element?: SessionListElement;
	readonly scheduledCard = new MutableDisposable<SessionScheduledRequestsCard>();
	get trailing() { return this.row.trailing; }
	get target() { return this.element?.data.item?.target; }
	private menuRequest?: CancellationTokenSource;
	private artifactKey?: string;
	private artifact?: ISessionStatusIcon;
	readonly button: HTMLButtonElement;
	readonly preview: SessionListPreview;
	private readonly actions: WorkbenchToolBar;
	private readonly moreAction: IAction;
	private readonly row: SessionListRowRenderer;
	private leadingIcon?: HTMLSpanElement;
	private readonly statusAnnouncement: HTMLSpanElement;
	private branchToggle?: Button;
	private collapsed = false;
	private hoverService?: IHoverService;
	private readonly clickListener;
	private readonly contextListeners;
	private getActions: SessionItemActions | undefined;
	private moreDropdown: DropdownMenuActionViewItem | undefined;
	constructor(ownerDocument: Document, contextMenus: IContextMenuService, private readonly mode: 'chat' | 'code',
		instantiation: IInstantiationService,
		showMenuForRow: (item: SessionListElement, delegate: IContextMenuDelegate) => void,
		private readonly onActivate: (id: string) => void,
		private readonly onToggleBranches: (id: string) => void,
	) {
		super();
		this.row = new SessionListRowRenderer(ownerDocument, instantiation);
		this.domNode = this.row.element;
		this.button = this.row.button;
		this.preview = new SessionListPreview(this.button, this.domNode);
		this.moreAction = rowMoreAction(() => this.moreDropdown?.show(true), false);
		this.actions = new WorkbenchToolBar(this.row.trailing, contextMenus, {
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
		this.statusAnnouncement = h(ownerDocument, 'span', {
			className: 'ash-aria-live',
			attributes: { 'aria-live': 'polite' },
		});
		this.domNode.append(this.statusAnnouncement);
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
		if (this.collapsed === collapsed && !!this.branchToggle === collapsible) return;
		this.collapsed = collapsed;
		setAriaAttribute(this.button, 'expanded', collapsible ? !collapsed : undefined);
		if (!collapsible) {
			this.branchToggle?.dispose();
			this.branchToggle = undefined;
		} else {
			if (!this.branchToggle) {
				this.branchToggle = new Button(this.trailing, {
					label: '', iconOnly: true,
					onClick: () => { if (this.element) this.onToggleBranches(this.element.id); },
				});
				this.branchToggle.element.classList.add('ash-sessions-list-branch-toggle');
				this.actions.element.before(this.branchToggle.element);
			}
			this.branchToggle.label = collapsed ? localize('sessions.list.expandBranches', 'Expand branches') : localize('sessions.list.collapseBranches', 'Collapse branches');
			this.branchToggle.icon = collapsed ? Lxicon.chevronRight : Lxicon.chevronDown;
			setAriaAttribute(this.branchToggle.element, 'expanded', !collapsed);
		}
		if (this.element?.data.item?.collapsedStatus) this.updateStatus();
	}

	bind(element: SessionListElement, current: boolean, storage: IStorageService, hoverService: IHoverService | undefined,
		getActions?: SessionItemActions): void {
		this.element = element;
		const { title, item } = element.data;
		if (!item) return;
		this.hoverService = hoverService;
		this.row.setTitle(title, title);
		this.renderCurrent(current);
		this.domNode.classList.toggle('ash-chat-navigation-row', !!item.catalog);
		this.button.classList.toggle('ash-chat-navigation-item', !!item.catalog);
		this.getActions = getActions;
		if (getActions && !this.moreButton) this.actions.setActions([this.moreAction]);
		this.actions.element.hidden = !getActions;
		if (item.catalog) this.setDisabled(!!item.catalog.disabled, !!item.catalog.actionsDisabled);
		this.updateArtifact(storage);
		this.updateStatus();
	}

	reset(): void {
		this.element = undefined;
		this.scheduledCard.clear();
		this.menuRequest?.dispose(true);
		this.menuRequest = undefined;
		this.moreDropdown?.hide();
		this.preview.reset();
		this.hoverService = undefined;
		this.row.setStatus(undefined);
		this.artifactKey = undefined;
		this.artifact = undefined;
		this.renderCollapse(false, false);
		this.getActions = undefined;
		this.actions.element.hidden = true;
		this.button.removeAttribute('aria-description');
		this.setDisabled(false, false);
		this.row.current = false;
	}

	get moreButton(): HTMLButtonElement | null {
		return this.actions.element.querySelector('[data-action-id="sessions.list.more"] button');
	}

	private setDisabled(disabled: boolean, actionsDisabled: boolean): void {
		if (this.button.disabled !== disabled) this.button.disabled = disabled;
		const disableActions = disabled || actionsDisabled;
		for (const button of this.domNode.querySelectorAll('button')) {
			if (button === this.button || button === this.branchToggle?.element) continue;
			if (button.disabled !== disableActions) button.disabled = disableActions;
		}
	}

	refreshArtifactIcon(storage: IStorageService, key: string): void {
		if (this.artifactKey !== key) return;
		this.artifactKey = undefined;
		this.updateArtifact(storage);
		this.updateStatus();
	}

	private updateArtifact(storage: IStorageService): void {
		const catalog = this.element?.data.item?.catalog;
		const sessionId = catalog?.sessionId ?? this.target?.sessionId;
		const threadId = catalog?.rootThreadId ?? this.target?.threadId;
		const key = sessionId && threadId ? artifactBindingKey(sessionId, threadId) : undefined;
		if (this.artifactKey === key) return;
		this.artifactKey = key;
		this.artifact = undefined;
		if (!sessionId || !threadId) return;
		const bindings = getThreadArtifactBindings(storage, sessionId, threadId);
		if (!bindings.length) return;
		const counts = new Map<typeof bindings[number]['kind'], number>();
		for (const { kind } of bindings) counts.set(kind, (counts.get(kind) ?? 0) + 1);
		const label = [...counts].map(([kind, count]) => `${getArtifactTitle(kind)} × ${count}`).join(' · ');
		const icon = counts.size === 1 ? getArtifactIcon(bindings[0].kind) : Lxicon.artifacts;
		this.artifact = { kind: 'static', icon, label };
	}

	private updateStatus(): void {
		const element = this.element;
		const item = element?.data.item;
		if (!element || !item) return;
		const { catalog, management, forkSource, pullRequest } = item;
		const presentation = catalog ?? getSessionListStatus(management, this.mode);
		const status = (this.collapsed ? item.collapsedStatus : undefined) ?? presentation.status;
		const statusLabel = status?.label ?? presentation.statusLabel;
		const source = forkSource && localize('sessions.list.forkSource', 'Forked from: {0}', forkSource.title);
		const icon = catalog?.sidebarIcon ?? item.defaultIcon;
		const pinned = element.parentSection === 'pinned' && element.threadDepth === undefined;
		const leading = pinned ? icon ?? (this.mode === 'chat' ? Lxicon.chatSession : Lxicon.code) : undefined;
		if (this.leadingIcon?.dataset.ashIconId !== leading?.id) {
			this.leadingIcon?.remove();
			this.leadingIcon = leading && appendIcon(leading, this.button);
			if (this.leadingIcon) {
				this.leadingIcon.classList.add('ash-session-leading-icon');
				this.button.prepend(this.leadingIcon);
			}
		}

		let detail = this.artifact;
		if (!detail && pullRequest?.icon) detail = { kind: 'static', icon: pullRequest.icon, label: pullRequest.description };
		if (!detail && icon && !pinned) detail = { kind: 'static', icon, label: item.standalone?.description ?? this.row.title };
		this.row.setStatus(status, detail);

		if (catalog) {
			this.preview.update(this.hoverService, {
				kind: 'chatConversation', title: this.row.title, projectName: item.projectName, timestamp: catalog.updatedAt ?? catalog.createdAt,
				timestampSource: catalog.timestampSource, statusLabel,
			});
		} else if (item.preview) {
			this.preview.update(this.hoverService, item.preview);
		}
		const parts = [this.row.title, statusLabel, management?.activity?.text, management?.summary, pullRequest?.description].filter(Boolean);
		const description = [item.standalone?.description, source, this.artifact?.label].filter(Boolean).join('. ');
		if (description) this.button.setAttribute('aria-description', description);
		else this.button.removeAttribute('aria-description');
		this.preview.setFallback([...parts, description].filter(Boolean).join('\n'));
		setAriaAttribute(this.button, 'label', parts.join('. '));
		if (this.statusAnnouncement.textContent !== (statusLabel ?? '')) this.statusAnnouncement.textContent = statusLabel ?? '';
	}

	private activate(): void {
		const element = this.element;
		if (!element) return;
		this.onActivate(element.id);
		element.data.item?.open();
	}

	renderCurrent(selected: boolean): void {
		this.row.current = selected;
	}

	protected override disposeCore(): void {
		this.reset();
		this.scheduledCard.dispose();
		this.preview.dispose();
		this.clickListener.dispose();
		this.actions.dispose();
		for (const listener of this.contextListeners) listener.dispose();
		this.row.dispose();
	}
}
