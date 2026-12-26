import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import './artifactEditorToolbar.css';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Disposable, type IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import type { ActionViewItemProvider } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { MenuId, MenusRegistry, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, RawContextKey, type IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hoverService.js';
import { InlineEditInputBox, inlineRenameOptions, renameData } from '../../../../workbench/browser/parts/views/inlineEditInputBox.js';
import { TitleMenuActionViewItem } from '../../../browser/parts/titlebar/titleMenuActionViewItem.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { appendArtifactIcon } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import type { IArtifactWorkspace } from './artifactWorkspaceRegistry.js';
import { artifactMenuPresentation } from './widget/artifactContextMenu.js';
import { isArtifactName } from '../common/artifactWorkspace.js';

const titleMenu = new MenuId('sessions.artifacts.titleActions');
const showTitle = new RawContextKey<boolean>('sessions.artifacts.showTitleMenu', false);
const title = localize2('sessions.artifacts.titleActions', 'Artifact menu');
MenusRegistry.appendMenuItems([
	{
		id: Menus.ArtifactEditorToolbar, item: {
			submenu: titleMenu, title, group: 'navigation', order: -100,
			when: ContextKeyExpr.and(showTitle.isEqualTo(true), ContextKeyExpr.notEquals(ArtifactKindContext.key, 'slides')),
		}
	},
	{
		id: Menus.ArtifactEditorToolbar, item: {
			submenu: titleMenu, title, group: 'navigation', order: 200,
			when: ContextKeyExpr.and(showTitle.isEqualTo(true), ArtifactKindContext.isEqualTo('slides')),
		}
	},
]);

export interface ArtifactEditorToolbarProvider {
	readonly actionContext: unknown;
	readonly actionViewItemProvider: ActionViewItemProvider;
	bindContext(scope: IContextKeyService, refresh: () => void): IDisposable;
	getOverflowAction(action: IAction): IAction;
}

class ArtifactTitleMenu extends SubmenuAction {
	override readonly tooltip = this.label;
}

type RenameArtifact = (name: string) => Promise<void>;

export class ArtifactEditorToolbar extends Disposable {
	readonly domNode: HTMLElement;
	private readonly titleIcon: HTMLElement;
	private readonly titleText: HTMLElement;
	private titleMenu: TitleMenuActionViewItem | undefined;
	private provider: ArtifactEditorToolbarProvider | undefined;
	private readonly providerListener = this._register(new MutableDisposable());
	private readonly scope: IContextKeyService;
	private readonly showTitle: IContextKey<boolean>;
	private detached = false;
	private readonly heading: HTMLElement;
	private readonly edit = this._register(new MutableDisposable<InlineEditInputBox>());
	private getTitleActions: (() => readonly IAction[]) | undefined;
	private getRename: (() => RenameArtifact | undefined) | undefined;
	private hasTitleActions = false;
	private title = '';
	private readonly actionsHost: HTMLElement;
	private readonly toolbar: MenuWorkbenchToolBar;

	constructor(
		document: Document,
		{ ariaLabel, workspace, kind = workspace?.artifactKind, responsive }: { ariaLabel: string; workspace?: IArtifactWorkspace; kind?: ChatCreationKind; responsive?: boolean; },
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextMenuService contextMenus: IContextMenuService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
		@IHoverService hoverService: IHoverService,
	) {
		super();
		const toolbarOptions = workspace?.editorToolbarOptions;
		this.domNode = h(document, 'header', { className: 'ash-editor-pane-toolbar ash-artifact-editor-header' });
		this._register(toDisposable(() => this.domNode.remove()));
		const heading = this.heading = h(document, 'div', { className: 'ash-artifact-title' });
		this.titleIcon = h(document, 'span', { className: 'ash-artifact-type', properties: { hidden: true }, attributes: { 'aria-hidden': 'true' } });
		this.titleText = h(document, 'h1', { className: 'ash-artifact-title-text' });
		heading.append(this.titleIcon, this.titleText);
		const responsiveBehavior = toolbarOptions?.responsiveBehavior ?? (responsive ? { enabled: true } : undefined);
		const titleAction = new ArtifactTitleMenu(titleMenu.id, title.value, [],
			responsiveBehavior?.enabled ? Lxicon.artifacts : Lxicon.toolBarMore, async () => this.getTitleActions?.() ?? []);
		this._register(addDisposableListener(this.titleText, 'dblclick', () => this.beginRename()));
		this._register(hoverService.setupDelayedHover(this.titleText, () => ({ content: this.title }), { appearance: { compact: true } }));
		this.domNode.append(heading);
		const actionsHost = this.actionsHost = h(document, 'div', { className: 'ash-artifact-title-actions' });
		if (kind) actionsHost.dataset.toolbarKind = kind;
		this.domNode.append(actionsHost);
		const scope = this.scope = toolbarOptions?.contextKeyService ?? this._register(contextKeys.createScoped(actionsHost));
		if (!toolbarOptions?.contextKeyService) ArtifactKindContext.bindTo(scope).set(kind);
		this.showTitle = showTitle.bindTo(scope);
		const isTitle = (action: IAction) => action instanceof SubmenuItemAction && action.item.submenu === titleMenu;
		const options: IMenuWorkbenchToolBarOptions = {
			ariaLabel, presentation: 'inherit-foreground', highlightToggledItems: true, contextKeyService: scope,
			responsiveBehavior: responsiveBehavior && {
				...responsiveBehavior,
				overflowsLast: isTitle,
				getOverflowAction: action => isTitle(action) ? titleAction : this.provider?.getOverflowAction(action) ?? action,
			},
			moreActionsPlacement: kind === 'slides' ? { beforeActionId: 'submenu.' + titleMenu.id } : undefined,
			actionContext: workspace, iconOnly: true,
			contextMenuProvider: {
				showContextMenu: delegate => contextMenus.showContextMenu({ ...delegate, ...artifactMenuPresentation({}, delegate) }),
			},
			menuOptions: { shouldForwardArgs: true, preserveEmptySubmenus: true },
			actionViewItemProvider: (action, options) => {
				if (isTitle(action)) {
					this.titleMenu = new TitleMenuActionViewItem(titleAction, () => this.getTitleActions?.() ?? [], contextMenus);
					return this.titleMenu;
				}
				return this.provider?.actionViewItemProvider?.(action, options) ?? toolbarOptions?.actionViewItemProvider?.(action, options);
			},
		};
		this.toolbar = this._register(instantiationService.createInstance(MenuWorkbenchToolBar, actionsHost, Menus.ArtifactEditorToolbar, options));
	}

	setProvider(provider: ArtifactEditorToolbarProvider | undefined): void {
		if (this.provider === provider) return;
		this.toolbar.hideDropdown();
		this.providerListener.clear();
		this.provider = provider;
		this.toolbar.context = provider?.actionContext;
		this.providerListener.value = provider?.bindContext(this.scope, () => {
			this.toolbar.hideDropdown();
			this.toolbar.refresh();
		});
		this.toolbar.refresh();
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

	setTitle(title: string, kind: ChatCreationKind | undefined): void {
		if (this.titleIcon.dataset.artifactKind !== kind) {
			this.titleIcon.replaceChildren();
			this.titleIcon.hidden = !kind;
			if (kind) {
				this.titleIcon.dataset.artifactKind = kind;
				appendArtifactIcon(kind, this.titleIcon);
			} else {
				delete this.titleIcon.dataset.artifactKind;
			}
		}
		if (this.title === title) return;
		this.title = title;
		this.updateTitle();
	}

	setTitleActions(getActions: (() => readonly IAction[]) | undefined, getRename?: () => RenameArtifact | undefined): void {
		this.resetTitleInteraction();
		this.getTitleActions = getActions;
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
