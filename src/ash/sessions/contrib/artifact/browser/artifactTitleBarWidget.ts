import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import './artifactTitleBarWidget.css';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { Action, type IAction } from '../../../../base/common/actions.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { MenuWorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hoverService.js';
import { InlineEditInputBox, inlineRenameOptions, renameData } from '../../../../workbench/browser/parts/views/inlineEditInputBox.js';
import { TitleMenuActionViewItem } from '../../../browser/parts/titlebar/titleMenuActionViewItem.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { appendArtifactIcon } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { isArtifactName } from '../common/artifactWorkspace.js';

type RenameArtifact = (name: string) => Promise<void>;

export class ArtifactTitleBarWidget extends Disposable {
	readonly domNode: HTMLElement;
	private readonly titleIcon: HTMLElement;
	private readonly titleText: HTMLElement;
	private readonly titleMenuHost: HTMLElement;
	private readonly titleMenu: TitleMenuActionViewItem;
	private readonly heading: HTMLElement;
	private readonly edit = this._register(new MutableDisposable<InlineEditInputBox>());
	private getTitleActions: (() => readonly IAction[]) | undefined;
	private getRename: (() => RenameArtifact | undefined) | undefined;
	private hasTitleActions = false;
	private title = '';
	private readonly toolbar: MenuWorkbenchToolBar;

	constructor(
		document: Document,
		ariaLabel: string,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextMenuService contextMenus: IContextMenuService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
		@IHoverService hoverService: IHoverService,
	) {
		super();
		this.domNode = h(document, 'header', { className: 'ash-editor-pane-toolbar ash-artifact-editor-header' });
		this._register(toDisposable(() => this.domNode.remove()));
		const heading = this.heading = h(document, 'div', { className: 'ash-artifact-title' });
		this.titleIcon = h(document, 'span', { className: 'ash-artifact-type', properties: { hidden: true }, attributes: { 'aria-hidden': 'true' } });
		this.titleText = h(document, 'h1', { className: 'ash-artifact-title-text' });
		this.titleMenuHost = h(document, 'span', { className: 'ash-action-view-item icon', properties: { hidden: true } });
		heading.append(this.titleIcon, this.titleText, this.titleMenuHost);
		const titleAction = this._register(new Action('sessions.artifacts.titleActions', localize('sessions.artifacts.titleActions', 'Artifact menu')));
		titleAction.icon = Lxicon.toolBarMore;
		titleAction.tooltip = titleAction.label;
		this.titleMenu = this._register(new TitleMenuActionViewItem(titleAction, () => this.getTitleActions?.() ?? [], contextMenus));
		this.titleMenu.render(this.titleMenuHost);
		this._register(addDisposableListener(this.titleText, 'dblclick', () => this.beginRename()));
		this._register(hoverService.setupDelayedHover(this.titleText, () => ({ content: this.title }), { appearance: { compact: true } }));
		this.domNode.append(heading);
		const actionsHost = h(document, 'div', { className: 'ash-artifact-title-actions' });
		this.domNode.append(actionsHost);
		this.toolbar = this._register(instantiationService.createInstance(MenuWorkbenchToolBar, actionsHost, Menus.ArtifactTitleBar, {
			ariaLabel, presentation: 'inherit-foreground', highlightToggledItems: true, contextKeyService: contextKeys,
		}));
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
		this.titleText.hidden = !!this.edit.value;
		this.titleText.classList.toggle('editable', !!this.getRename?.());
		this.titleMenuHost.hidden = !!this.edit.value || !this.hasTitleActions;
		this.titleText.textContent = this.titleText.hidden ? '' : this.title;
	}

	closeTitleMenu(): void {
		this.titleMenu.hide();
	}

	resetTitleInteraction(): void {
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
		if (restoreFocus && !this.titleMenuHost.hidden) this.titleMenu.focus();
	}

	setActions(actions: readonly IAction[]): void {
		this.toolbar.setTrailingActions(actions);
	}

	protected override disposeCore(): void {
		this.resetTitleInteraction();
		super.disposeCore();
	}
}
