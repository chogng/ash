import { ArtifactTitleActions, type ArtifactTitleTarget } from './artifactTitleActions.js';
import { canShareArtifact, sharingArtifact } from './artifactToolbarActions.js';
import { autorun, observableValue } from '../../../../base/common/observable.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IShareLinkService, type IShareSource, shareCommand } from '../../share/browser/share.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import './artifactEditorTitle.css';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import type { DropdownMenuActions } from '../../../../base/browser/ui/dropdown/dropdown.js';
import type { EditorPaneHeader, EditorToolbar, EditorToolbarOptions } from '../../../../workbench/browser/parts/editor/editorToolbar.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { MenuItemAction, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hoverService.js';
import { InlineEditInputBox, inlineRenameOptions, renameData } from '../../../../workbench/browser/parts/views/inlineEditInputBox.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { appendArtifactIcon } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import type { ArtifactComments } from './artifactComments.js';
import { artifactAssetsAction } from './artifactAssets.js';
import { artifactMenuPresentation } from './artifactContextMenu.js';
import { artifactPresentationDropdown, type ArtifactPresentationMenu } from './artifactPresentationActions.js';
import { isArtifactName } from '../common/artifactWorkspace.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';

export interface ArtifactHeaderOptions extends Pick<EditorToolbarOptions, 'actionViewItemProvider' | 'moreActionsPlacement' | 'minimumControlsWidth' | 'getOverflowAction'> {
	readonly presentationMenu?: ArtifactPresentationMenu;
}

type RenameArtifact = (name: string) => Promise<void>;

/** Contributes the document title, rename interaction and artifact commands to the editor header. */
export class ArtifactEditorTitle extends Disposable {
	private readonly titleText: HTMLElement;
	private readonly shareSource = observableValue<IShareSource | undefined>(this, undefined);
	private readonly heading: HTMLElement;
	private readonly edit = this._register(new MutableDisposable<InlineEditInputBox>());
	private readonly titleActions: ArtifactTitleActions;
	private getTitleActions: (() => readonly IAction[]) | undefined;
	private getRename: (() => RenameArtifact | undefined) | undefined;
	private title = '';
	readonly commands: EditorToolbar;
	readonly domNode: HTMLElement;

	constructor(
		header: EditorPaneHeader,
		readonly scope: IContextKeyService,
		{ ariaLabel = localize('sessions.artifacts.workspaceActions', 'Workspace actions'), workspace, kind, controls }: {
			ariaLabel?: string; workspace?: { readonly comments?: ArtifactComments; }; kind: ChatCreationKind; controls?: ArtifactHeaderOptions;
		},
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextMenuService contextMenus: IContextMenuService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
		@IHoverService hoverService: IHoverService,
	) {
		super();
		const domNode = this.domNode = header.element;
		const document = domNode.ownerDocument;
		domNode.classList.add('ash-artifact-editor-header');
		const heading = this.heading = h(document, 'div', { className: 'ash-artifact-title' });
		const titleIcon = h(document, 'span', { className: 'ash-artifact-type', attributes: { 'aria-hidden': 'true', 'data-artifact-kind': kind } });
		appendArtifactIcon(kind, titleIcon);
		this.titleText = h(document, 'h1', { className: 'ash-artifact-title-text' });
		heading.append(titleIcon, this.titleText);
		const { presentationMenu } = controls ?? {};
		this._register(addDisposableListener(this.titleText, 'dblclick', () => this.beginRename()));
		this._register(hoverService.setupDelayedHover(this.titleText, () => ({ content: this.title }), { appearance: { compact: true } }));
		domNode.append(heading);
		this._register(toDisposable(() => {
			heading.remove();
			domNode.classList.remove('ash-artifact-editor-header');
		}));
		const available = canShareArtifact.bindTo(scope);
		const busy = sharingArtifact.bindTo(scope);
		this._register(autorun(reader => {
			const source = this.shareSource.read(reader);
			available.set(!!source);
			busy.set(!!source && instantiationService.get(IShareLinkService).sharingResources.read(reader).has(source.resource.toString()));
		}));
		const contextMenuProvider: EditorToolbarOptions['contextMenuProvider'] = {
			showContextMenu: delegate => contextMenus.showContextMenu({ ...delegate, ...artifactMenuPresentation({}, delegate) }),
		};
		this.commands = this._register(header.contribute(instantiationService, Menus.SessionsEditorTitle, {
			getAdditionalSecondaryActions: () => this.edit.value ? [] : this.getTitleActions?.() ?? [],
			ariaLabel, presentation: 'inherit-foreground', contextKeyService: scope,
			minimumControlsWidth: controls?.minimumControlsWidth,
			moreActionsPlacement: controls?.moreActionsPlacement ?? { beforeActionId: presentationMenu?.commandId ?? artifactAssetsAction },
			getOverflowAction: (action, getAnchor) => {
				if (action.id === presentationMenu?.commandId) return artifactPresentationDropdown(action, presentationMenu);
				return controls?.getOverflowAction?.(action, getAnchor) ?? action;
			},
			actionContext: workspace, iconOnly: true,
			getActionClassName: action => action instanceof SubmenuItemAction && action.item.submenu === Menus.ArtifactCommentOptions ? 'ash-artifact-comment-action' : undefined,
			contextMenuProvider,
			menuOptions: { preserveEmptySubmenus: true },
			actionViewItemProvider: (action, options) => {
				if (action instanceof MenuItemAction && action.id === shareCommand.id) {
					return new MenuEntryActionViewItem(action, { ...options, iconOnly: false, buttonPresentation: 'primary' });
				}
				const split = (primary: IAction, dropdown: IAction, menu: DropdownMenuActions) =>
					new DropdownWithPrimaryActionViewItem(primary, dropdown, menu, {
						showContextMenu: delegate => contextMenuProvider.showContextMenu({ ...delegate, gap: 4 }),
					}, { ...options, openMenuOnVerticalArrows: true });
				if (action.id === presentationMenu?.commandId) {
					return split(action, artifactPresentationDropdown(action, presentationMenu), () => presentationMenu.getActions());
				}
				if (action instanceof SubmenuItemAction && action.item.submenu === Menus.ArtifactCommentOptions) {
					const [primary, ...menu] = action.actions;
					return split(primary, action, menu);
				}
				return controls?.actionViewItemProvider?.(action, options);
			},
		}));
		this.commands.element.dataset.toolbarKind = kind;
		this.titleActions = instantiationService.createInstance(ArtifactTitleActions);
		this._register(this.titleActions.onDidChangeHandoffAvailability(() => this.refreshTitleActions()));
		workspace?.comments?.bindToolbar(this);
	}

	/** A reused pane must switch the command target and Share source together. */
	setActionContext(target: { readonly shareSource?: IShareSource; } | undefined): void {
		this.commands.context = target;
		this.shareSource.set(target?.shareSource, undefined);
	}

	get commentsAnchor(): HTMLElement | undefined {
		return this.commands.actions?.getActionAnchor('submenu.' + Menus.ArtifactCommentOptions.id);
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
		this.updateTitle();
		this.commands.refresh();
	}

	private updateTitle(): void {
		this.titleText.hidden = !!this.edit.value;
		this.titleText.classList.toggle('editable', !!this.getRename?.());
		this.titleText.textContent = this.titleText.hidden ? '' : this.title;
	}

	resetTitleInteraction(): void {
		this.commands.actions?.hideDropdown();
		this.finishRename(false);
	}

	beginRename(): void {
		const rename = this.getRename?.();
		if (!rename || this.edit.value) return;
		this.commands.actions?.hideDropdown();
		this.edit.value = this.instantiationService.createInstance(InlineEditInputBox, this.heading, renameData({
			name: this.title,
			validate: name => isArtifactName(name) ? undefined : localize('sessions.artifacts.invalidName', 'Enter a name of up to 200 characters.'),
			rename: async name => {
				await rename(name);
				this.accessibility.status(localize('sessions.artifacts.renamed', 'Artifact renamed to {0}.', name));
			},
			finish: restoreFocus => this.finishRename(restoreFocus),
		}), { ...inlineRenameOptions, ariaLabel: localize('sessions.artifacts.renameTitle', 'Rename artifact') });
		this.refreshTitleActions();
	}

	private finishRename(restoreFocus: boolean): void {
		if (!this.edit.value) return;
		this.edit.clear();
		this.refreshTitleActions();
		if (restoreFocus) this.commands.actions?.getOverflowAnchor()?.focus();
	}

	protected override disposeCore(): void {
		this.resetTitleInteraction();
		super.disposeCore();
	}
}
