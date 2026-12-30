import { ArtifactTitleActions, type ArtifactTitleTarget } from './artifactTitleActions.js';
import type { IShareSource } from '../../share/browser/shareService.js';
import { autorun, observableValue } from '../../../../base/common/observable.js';
import { MenuEntryActionViewItem, SubmenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { shareCommand, sharingResources } from '../../share/browser/shareActions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import './artifactEditorToolbar.css';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { MenuId, MenuItemAction, MenusRegistry, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, RawContextKey, type IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { AgentWindowModeContext, ArtifactKindContext, SessionsEditorPageCanStartChatContext, SessionsPartHiddenContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hoverService.js';
import { InlineEditInputBox, inlineRenameOptions, renameData } from '../../../../workbench/browser/parts/views/inlineEditInputBox.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { appendArtifactIcon } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import type { ArtifactComments } from './artifactComments.js';
import { artifactMenuPresentation } from './artifactContextMenu.js';
import { isArtifactName } from '../common/artifactWorkspace.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import './artifactComments.js';

export type ArtifactEditorToolbarOptions = Pick<IMenuWorkbenchToolBarOptions, 'contextKeyService' | 'actionViewItemProvider' | 'responsiveBehavior'>;

interface ArtifactToolbarContext {
	readonly shareSource?: IShareSource;
	readonly comments?: ArtifactComments;
	readonly editorToolbarOptions?: ArtifactEditorToolbarOptions;
}

const hasShare = new RawContextKey<boolean>('sessions.artifacts.canShare', false);
const startChat = 'sessions.artifacts.startChat';
const canStartChat = ContextKeyExpr.and(AgentWindowModeContext.isEqualTo('chat'), SessionsEditorPageCanStartChatContext.isEqualTo(true),
	SessionsPartHiddenContext.isEqualTo(true), ContextKeyExpr.not('config.' + ChatAIDisabledSettingId));
CommandsRegistry.register(startChat, accessor => {
	if (accessor.get(IContextKeyService).contextMatchesRules(canStartChat)) return accessor.get(IAgentWindowService).setConversationVisible(true);
});
MenusRegistry.appendMenuItem(Menus.ArtifactEditorToolbar, {
	command: { id: startChat, title: localize2('sessions.artifacts.startChat', 'Show chat'), icon: Lxicon.chat },
	group: 'navigation', order: 110, when: canStartChat,
});
const sharing = new RawContextKey<boolean>('sessions.artifacts.sharing', false);
MenusRegistry.appendMenuItem(Menus.ArtifactEditorToolbar, {
	command: { ...shareCommand, precondition: sharing.isEqualTo(false) },
	group: 'navigation', order: 80, when: hasShare.isEqualTo(true),
});

const titleMenu = new MenuId('sessions.artifacts.titleActions');
const showTitle = new RawContextKey<boolean>('sessions.artifacts.showTitleMenu', false);
const title = localize2('sessions.artifacts.titleActions', 'Artifact menu');
MenusRegistry.appendMenuItem(Menus.ArtifactEditorToolbar, {
	submenu: titleMenu, title, icon: Lxicon.toolBarMore, group: 'navigation', order: -1, when: showTitle.isEqualTo(true),
});

type RenameArtifact = (name: string) => Promise<void>;

export class ArtifactEditorToolbar extends Disposable {
	readonly domNode: HTMLElement;
	private readonly titleText: HTMLElement;
	private titleMenu: SubmenuEntryActionViewItem | undefined;
	readonly scope: IContextKeyService;
	private readonly shareSource = observableValue<IShareSource | undefined>(this, undefined);
	private readonly showTitle: IContextKey<boolean>;
	private detached = false;
	private readonly heading: HTMLElement;
	private readonly edit = this._register(new MutableDisposable<InlineEditInputBox>());
	private readonly titleActions: ArtifactTitleActions;
	private getTitleActions: (() => readonly IAction[]) | undefined;
	private getRename: (() => RenameArtifact | undefined) | undefined;
	private hasTitleActions = false;
	private title = '';
	private readonly actionsHost: HTMLElement;
	readonly toolbar: MenuWorkbenchToolBar;

	constructor(
		document: Document,
		{ ariaLabel, workspace, kind, container, toolbarOptions = workspace?.editorToolbarOptions }: {
			ariaLabel: string; container?: HTMLElement; workspace?: ArtifactToolbarContext; kind: ChatCreationKind; toolbarOptions?: ArtifactEditorToolbarOptions;
		},
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextMenuService contextMenus: IContextMenuService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
		@IHoverService hoverService: IHoverService,
	) {
		super();
		this.domNode = container ?? h(document, 'header');
		this.domNode.classList.add('ash-editor-pane-toolbar', 'ash-artifact-editor-header');
		this._register(toDisposable(() => container ? container.replaceChildren() : this.domNode.remove()));
		const heading = this.heading = h(document, 'div', { className: 'ash-artifact-title' });
		const titleIcon = h(document, 'span', { className: 'ash-artifact-type', attributes: { 'aria-hidden': 'true', 'data-artifact-kind': kind } });
		appendArtifactIcon(kind, titleIcon);
		this.titleText = h(document, 'h1', { className: 'ash-artifact-title-text' });
		heading.append(titleIcon, this.titleText);
		const responsiveBehavior = toolbarOptions?.responsiveBehavior;
		const getTitleActions = () => this.getTitleActions?.() ?? [];
		this._register(addDisposableListener(this.titleText, 'dblclick', () => this.beginRename()));
		this._register(hoverService.setupDelayedHover(this.titleText, () => ({ content: this.title }), { appearance: { compact: true } }));
		this.domNode.append(heading);
		const actionsHost = this.actionsHost = h(document, 'div', { className: 'ash-artifact-title-actions' });
		actionsHost.dataset.toolbarKind = kind;
		this.domNode.append(actionsHost);
		const scope = this.scope = toolbarOptions?.contextKeyService ?? this._register(contextKeys.createScoped(actionsHost));
		if (!toolbarOptions?.contextKeyService) ArtifactKindContext.bindTo(scope).set(kind);
		this.showTitle = showTitle.bindTo(scope);
		const available = hasShare.bindTo(scope);
		const busy = sharing.bindTo(scope);
		this._register(autorun(reader => {
			const source = workspace?.shareSource ?? this.shareSource.read(reader);
			available.set(!!source);
			busy.set(!!source && sharingResources.read(reader).has(source.resource.toString()));
		}));
		const isTitle = (action: IAction): action is SubmenuItemAction => action instanceof SubmenuItemAction && action.item.submenu === titleMenu;
		const contextMenuProvider: IMenuWorkbenchToolBarOptions['contextMenuProvider'] = {
			showContextMenu: delegate => contextMenus.showContextMenu({ ...delegate, ...artifactMenuPresentation({}, delegate) }),
		};
		const options: IMenuWorkbenchToolBarOptions = {
			ariaLabel, presentation: 'inherit-foreground', highlightToggledItems: true, contextKeyService: scope,
			responsiveBehavior: responsiveBehavior && {
				...responsiveBehavior,
				overflowsLast: isTitle,
				getOverflowAction: (action, getAnchor) => isTitle(action)
					? new SubmenuAction(titleMenu.id, action.label, [], Lxicon.artifacts, async () => getTitleActions())
					: responsiveBehavior.getOverflowAction?.(action, getAnchor) ?? action,
			},
			actionContext: workspace, iconOnly: true,
			getActionClassName: action => isTitle(action) ? 'ash-artifact-title-menu'
				: action instanceof SubmenuItemAction && action.item.submenu === Menus.ArtifactCommentOptions ? 'ash-artifact-comment-action' : undefined,
			contextMenuProvider,
			menuOptions: { shouldForwardArgs: true, preserveEmptySubmenus: true },
			actionViewItemProvider: (action, options) => {
				if (action instanceof MenuItemAction && action.id === startChat) {
					return new MenuEntryActionViewItem(action, { ...options, iconOnly: false, buttonPresentation: 'quiet' });
				}
				if (action instanceof MenuItemAction && action.id === shareCommand.id) {
					return new MenuEntryActionViewItem(action, { ...options, iconOnly: false, buttonPresentation: 'primary' });
				}
				if (action instanceof SubmenuItemAction && action.item.submenu === Menus.ArtifactCommentOptions) {
					const [primary, ...menu] = action.actions;
					return new DropdownWithPrimaryActionViewItem(primary, action, menu, {
						showContextMenu: delegate => contextMenuProvider.showContextMenu({ ...delegate, gap: 4 }),
					}, { ...options, openMenuOnVerticalArrows: true });
				}
				if (isTitle(action)) {
					const trigger = responsiveBehavior?.enabled ? new SubmenuItemAction({ ...action.item, icon: Lxicon.artifacts }, action.actions) : action;
					this.titleMenu = new SubmenuEntryActionViewItem(trigger, contextMenus, {
						...options, buttonPresentation: 'quiet', iconOnly: true,
					}, getTitleActions);
					return this.titleMenu;
				}
				return toolbarOptions?.actionViewItemProvider?.(action, options);
			},
		};
		this.toolbar = this._register(instantiationService.createInstance(MenuWorkbenchToolBar, actionsHost, Menus.ArtifactEditorToolbar, options));
		this.titleActions = instantiationService.createInstance(ArtifactTitleActions);
		this._register(this.titleActions.onDidChangeHandoffAvailability(() => {
			this.closeTitleMenu();
			this.refreshTitleActions();
		}));
		workspace?.comments?.bindToolbar(this);
	}

	/** Draft and Docs panes reuse a toolbar when the active document changes. */
	setShareSource(source: IShareSource | undefined): void {
		this.shareSource.set(source, undefined);
	}

	get commentsAnchor(): HTMLElement | undefined {
		return this.toolbar.getActionAnchor('submenu.' + Menus.ArtifactCommentOptions.id);
	}

	/** Move the existing menu and its action context with a detached editor. */
	moveActionsTo(header: HTMLElement) {
		this.toolbar.hideDropdown();
		this.detached = true;
		this.updateTitle();
		header.prepend(this.actionsHost);
		return toDisposable(() => {
			this.toolbar.hideDropdown();
			this.detached = false;
			this.domNode.append(this.actionsHost);
			this.updateTitle();
		});
	}

	setTitle(title: string): void {
		if (this.title === title) return;
		this.title = title;
		this.updateTitle();
	}

	setTitleActions(getTarget: () => ArtifactTitleTarget | undefined, getRename?: () => RenameArtifact | undefined): void {
		this.resetTitleInteraction();
		this.getTitleActions = () => {
			const target = getTarget();
			return target ? this.titleActions.getActions(target, getRename?.() ? () => this.beginRename() : undefined) : [];
		};
		this.getRename = getRename;
		this.refreshTitleActions();
	}

	refreshTitleActions(): void {
		this.hasTitleActions = (this.getTitleActions?.().length ?? 0) > 0;
		if (!this.hasTitleActions) this.closeTitleMenu();
		this.updateTitle();
	}

	private updateTitle(): void {
		this.showTitle.set(this.hasTitleActions && !this.edit.value && !this.detached);
		this.titleText.hidden = !!this.edit.value;
		this.titleText.classList.toggle('editable', !!this.getRename?.());
		this.titleText.textContent = this.titleText.hidden ? '' : this.title;
	}

	closeTitleMenu(): void {
		this.titleMenu?.hide();
	}

	resetTitleInteraction(): void {
		this.toolbar.hideDropdown();
		this.closeTitleMenu();
		this.finishRename(false);
	}

	beginRename(): void {
		const rename = this.getRename?.();
		if (!rename || this.edit.value) return;
		this.closeTitleMenu();
		this.edit.value = this.instantiationService.createInstance(InlineEditInputBox, this.heading, renameData({
			name: this.title,
			validate: name => isArtifactName(name) ? undefined : localize('sessions.artifacts.invalidName', 'Enter a name of up to 200 characters.'),
			rename: async name => {
				await rename(name);
				this.accessibility.status(localize('sessions.artifacts.renamed', 'Artifact renamed to {0}.', name));
			},
			finish: restoreFocus => this.finishRename(restoreFocus),
		}), { ...inlineRenameOptions, ariaLabel: localize('sessions.artifacts.renameTitle', 'Rename artifact') });
		this.updateTitle();
	}

	private finishRename(restoreFocus: boolean): void {
		if (!this.edit.value) return;
		this.edit.clear();
		this.updateTitle();
		if (restoreFocus && this.hasTitleActions) this.titleMenu?.focus();
	}

	protected override disposeCore(): void {
		this.resetTitleInteraction();
		super.disposeCore();
	}
}
