import '../../../../base/browser/ui/edgeFade.css';
import { defaultButtonStyles, defaultCountBadgeStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { setupLabelHover } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { ButtonActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button, ButtonWithDropdown } from '../../../../base/browser/ui/button/button.js';
import { CountBadge } from '../../../../base/browser/ui/countBadge/countBadge.js';
import type { TreeElement as ObjectTreeElement } from '../../../../base/browser/ui/tree/tree.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { getRegisteredIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { stripIcons } from '../../../../base/common/iconLabels.js';
import type { Command } from '../../../../editor/common/languages.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { Schemas } from '../../../../base/common/network.js';
import { isRemoteResource } from '../../../../platform/remote/common/remote.js';
import { ResourceTree, type IResourceNode } from '../../../../base/common/resourceTree.js';
import type { URI } from '../../../../base/common/uri.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { FileKind } from '../../../../platform/files/common/files.js';
import { localize, localize2 } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { registerOpenEditorListeners } from '../../../../platform/editor/browser/editor.js';
import { WorkbenchObjectTree } from '../../../../platform/list/browser/listService.js';
import { MenuWorkbenchToolBar, WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IResourceIconRenderer, IResourceLabelService, type ResourceLabels } from '../../../browser/labels.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { SCMInputWidget } from './scmInput.js';
import { ViewPane, ViewWelcomeController, type IViewPaneOptions } from '../../../browser/parts/views/viewPane.js';
import { ViewsRegistry } from '../../../common/views.js';
import { ISCMService, ISCMViewService, SCMProviderContext, SCMBusyContext, SCMCanCommitContext, SCMViewModeContext, SCMViewSortKeyContext, type SCMViewMode, type SCMViewSortKey, type ISCMProvider, type ISCMResource, type ISCMResourceGroup, type ISCMRepository, VIEW_PANE_ID } from '../common/scm.js';
import type { IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { IContextKeyService, type IScopedContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';

type TreeElement =
	| { readonly id: string; readonly group: ISCMResourceGroup; }
	| { readonly id: string; readonly folder: IResourceNode<ISCMResource, ISCMResourceGroup>; }
	| { readonly id: string; readonly resource: ISCMResource; };

function isSelectionClick(event: MouseEvent): boolean {
	return event.shiftKey || (isMacintosh ? event.metaKey : event.ctrlKey);
}

/** Displays resources and actions from the selected SCM provider. */
export class ScmViewPane extends ViewPane {
	private readonly welcomeController: ViewWelcomeController;
	private readonly commitInput: SCMInputWidget;
	private readonly commitForm: HTMLFormElement;
	private readonly commitActionButton = this._register(new MutableDisposable<Button | ButtonWithDropdown>());
	private readonly commitActions: HTMLDivElement;
	private readonly statusElement: HTMLDivElement;
	private readonly tree: WorkbenchObjectTree<TreeElement>;
	private readonly resourceLabels: ResourceLabels;
	private readonly renderedRows = this._register(new DisposableMap<HTMLElement, DisposableStore>());
	private readonly providerListener = this._register(new MutableDisposable());
	private readonly actionViewItems = new Set<ScmActionViewItem>();
	private renderedProvider: ISCMProvider | undefined;
	private renderedGroups: readonly ISCMResourceGroup[] | undefined;
	private renderedGroupRoot: string | undefined;
	private readonly resourceElements = new WeakMap<ISCMResource, Extract<TreeElement, { resource: ISCMResource; }>>();
	private readonly groupElements = new WeakMap<ISCMResourceGroup, Extract<TreeElement, { group: ISCMResourceGroup; }>>();
	private groupRows = new WeakMap<ISCMResourceGroup, ObjectTreeElement<TreeElement>>();
	private readonly titleToolbar = this._register(new MutableDisposable<MenuWorkbenchToolBar>());
	private readonly titleContext: IScopedContextKeyService;
	private readonly providerContext: IContextKey<string>;
	private readonly busyContext: IContextKey<boolean>;
	private readonly busyProgress = this._register(new MutableDisposable());
	private readonly canCommitContext: IContextKey<boolean>;
	private readonly viewModeContext: IContextKey<SCMViewMode>;
	private readonly viewSortKeyContext: IContextKey<SCMViewSortKey>;
	private _viewMode: SCMViewMode;
	private _viewSortKey: SCMViewSortKey;
	private commitTooltip = '';

	constructor(
		container: HTMLElement,
		options: IViewPaneOptions,
		@ISCMService private readonly scmService: ISCMService,
		@ISCMViewService private readonly scmViewService: ISCMViewService,
		@IResourceLabelService resourceLabelService: IResourceLabelService,
		@IContextMenuService private readonly contextMenuProvider: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IResourceIconRenderer resourceIconRenderer: IResourceIconRenderer,
		@IInstantiationService private readonly instantiationService: IInstantiationService,

		@IContextKeyService contextKeyService: IContextKeyService,
		@IStorageService private readonly storageService: IStorageService,
		@ICommandService private readonly commandService: ICommandService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super(container, options);
		this.titleContext = this._register(contextKeyService.createScoped(this.element));
		this.providerContext = SCMProviderContext.bindTo(this.titleContext);
		this.busyContext = SCMBusyContext.bindTo(this.titleContext);
		this.canCommitContext = SCMCanCommitContext.bindTo(this.titleContext);
		this.viewModeContext = SCMViewModeContext.bindTo(this.titleContext);
		this.viewSortKeyContext = SCMViewSortKeyContext.bindTo(this.titleContext);
		this._viewMode = storageService.get('scm.viewMode', StorageScope.WORKSPACE) === 'tree' ? 'tree' : 'list';
		const sortKey = storageService.get('scm.viewSortKey', StorageScope.WORKSPACE);
		this._viewSortKey = sortKey === 'name' || sortKey === 'status' ? sortKey : 'path';
		this.viewModeContext.set(this._viewMode);
		this.viewSortKeyContext.set(this._viewSortKey);
		this.resourceLabels = this._register(resourceLabelService.createGroup());
		this.contentElement.classList.add('ash-scm');
		const document = container.ownerDocument;
		const commitForm = h(document, 'form');
		this.commitForm = commitForm;
		commitForm.className = 'ash-scm-commit-form';
		this.commitInput = this._register(instantiationService.createInstance(SCMInputWidget, commitForm));
		this.commitActions = h(document, 'div');
		this.commitActions.className = 'ash-scm-commit-actions';
		commitForm.append(this.commitActions);
		this.statusElement = h(document, 'div');
		this.statusElement.className = 'ash-scm-status ash-aria-live';
		this.statusElement.setAttribute('role', 'status');
		this.statusElement.setAttribute('aria-live', 'polite');
		const changesContainer = h(document, 'div');
		changesContainer.className = 'ash-scm-changes';
		this.contentElement.append(commitForm, this.statusElement, changesContainer);
		this.tree = this._register(new WorkbenchObjectTree<TreeElement>(changesContainer, {
			configurationService,
			multipleSelectionSupport: true,
			ariaLabel: localize('scm.changesTree', 'Source control changes'),
			scrolling: 'managed',
			modelOptions: { identityProvider: { getId: element => element.id } },
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: element => 'group' in element ? element.group.label : 'folder' in element ? element.folder.name : element.resource.path },
			expandOnlyOnTwistieClick: false,
			expandOnDoubleClick: false,
			reuseRows: true,
			onDidRemoveRow: row => {
				const content = row.querySelector<HTMLElement>('.ash-scm-section-heading, .ash-scm-change, .ash-scm-folder');
				if (content) { this.renderedRows.deleteAndDispose(content); }
			},
			renderElement: element => 'group' in element ? this.renderGroup(element.group) : 'folder' in element ? this.renderFolder(element.folder) : this.renderResource(element),
		}));
		const updateTwistieLayout = () => {
			const theme = resourceIconRenderer.getFileIconTheme();
			// Leaf file icons occupy the unused arrow column; folders retain their expansion arrows.
			this.tree.updateOptions({
				twistieAdditionalCssClass: element => 'resource' in element && theme.hasFileIcons
					? 'ash-tree-twistie-hidden'
					: 'ash-tree-twistie-with-icon-gap'
			});
		};
		updateTwistieLayout();
		this._register(resourceIconRenderer.onDidChangeResourceIcons(updateTwistieLayout));
		this.tree.element.setAttribute('aria-description', localize('scm.changesTreeHelp', 'Use the title toolbar and More Actions to run provider actions or change list, tree and sorting. Files are grouped by directory. Use Up and Down to navigate and preview files, Left to collapse, and Right to expand a group or directory. Press Enter or Space on a directory to toggle it. Press Shift+F10 on a group in tree view, then choose Collapse All to fold its directories. Right-click a file or press Shift+F10 to open its menu with change navigation, provider actions, file location and path copying. Escape closes the menu and returns focus. Press Enter on a file to open and pin it, or Space to preview while keeping focus here. Use Command-click on Mac or Ctrl-click on other platforms to select multiple files. Open Changes in their context menu opens each selected comparison. Alt-click or Ctrl, Command, or Alt+Enter opens a file in a side group. Double-click pins the file and focuses its editor. Use Tab to reach the inline group and file actions. During a Git operation, the Merge Changes group offers Continue and Abort. Continue is available after all conflicts are resolved. The View All action on a group opens its files together in a multi-file diff editor. The inline Open File action opens the editable working file, including from staged changes. Press F1 to find commands contributed by the provider. Previous resource group: workbench.scm.action.focusPreviousResourceGroup. Next resource group: workbench.scm.action.focusNextResourceGroup. Assign shortcuts in Keyboard Shortcuts to cycle through this repository’s groups without changing their expansion.'));
		this.welcomeController = this._register(instantiationService.createInstance(ViewWelcomeController, this.contentElement, this, ViewsRegistry));
		this.trackBodyMinimum(changesContainer, options.minimumBodySize ?? 120, () => !this.welcomeController.enabled);
		this._register(this.onDidFocus(() => {
			if (this.welcomeController.enabled && configurationService.getValue<boolean>(AccessibilityVerbositySettingId.Scm) !== false) {
				status(localize('scm.welcome.helpHint', 'Press Alt+F1 for accessibility help.'));
			}
		}));
		this._register(this.tree.onDidOpen(event => {
			if (event.browserEvent.type === 'click' && isSelectionClick(event.browserEvent as MouseEvent)) return;
			if ('resource' in event.element) {
				void event.element.resource.open(event.editorOptions, event.sideBySide);
			} else if ('key' in event.browserEvent && (event.browserEvent.key === 'Enter' || event.browserEvent.key === ' ')) {
				this.tree.toggleCollapsed(event.element.id);
			}
		}));
		this._register(addDisposableListener(this.tree.element, 'keydown', event => {
			const keyboardEvent = event as KeyboardEvent;
			// macOS menu-key events keep the host path, whose keyboard normalization differs from other platforms.
			if (keyboardEvent.target !== this.tree.element || !((!isMacintosh && keyboardEvent.key === 'ContextMenu') || (keyboardEvent.shiftKey && keyboardEvent.key === 'F10'))) {
				return;
			}
			const focused = this.tree.focus;
			if (focused && ('resource' in focused || ('group' in focused && this.viewMode === 'tree'))) {
				keyboardEvent.preventDefault();
				keyboardEvent.stopPropagation();
				const anchor = this.tree.element.ownerDocument.getElementById(this.tree.element.getAttribute('aria-activedescendant') ?? '') ?? this.tree.element;
				if ('resource' in focused) this.showResourceMenu(focused.resource, anchor);
				else this.showGroupMenu(focused.group, anchor);
			}
		}));
		this._register(addDisposableListener(commitForm, 'submit', event => { event.preventDefault(); void this.commit(); }));
		// Capture acceptance before the editor handles Enter; plain Enter remains a message line break.
		this._register(addDisposableListener(commitForm, 'keydown', event => {
			const keyboardEvent = event as KeyboardEvent;
			if (!keyboardEvent.isComposing && !keyboardEvent.altKey && !keyboardEvent.shiftKey && keyboardEvent.key === 'Enter' && (keyboardEvent.ctrlKey || keyboardEvent.metaKey)) {
				event.preventDefault();
				event.stopPropagation();
				void this.commit();
			}
		}, { capture: true }));
		this._register(scmService.onDidAddRepository(() => this.render()));
		this._register(scmService.onDidRemoveRepository(() => this.render()));
		this._register(scmViewService.onDidChangeActiveRepository(() => this.bindProvider()));
		this.bindProvider();
	}

	private get provider(): ISCMProvider | undefined { return this.scmViewService.activeRepository?.provider; }
	private get commitButton(): Button {
		const button = this.commitActionButton.value!;
		return button instanceof ButtonWithDropdown ? button.primaryButton : button;
	}

	public override shouldShowWelcome(): boolean {
		return [...this.scmService.repositories].length === 0;
	}

	public override focus(): void {
		if (this.welcomeController.enabled) {
			this.welcomeController.focus();
		} else if (this.tree.selection.length === 0 && this.commitInput.input) {
			this.commitInput.focus();
		} else {
			this.tree.domFocus();
		}
	}

	private bindProvider(): void {
		const provider = this.provider;
		this.providerListener.value = provider?.onDidChangeResources(() => this.render());
		// Capture the repository when constructing actions; a later selection must not retarget an open menu.
		this.titleToolbar.clear();
		this.titleToolbar.value = this.instantiationService.createInstance(MenuWorkbenchToolBar, this.headerActionsElement, MenuId.SCMTitle, {
			ariaLabel: localize('scm.titleActions', 'Source control actions'),
			contextKeyService: this.titleContext, menuOptions: { arg: this.scmViewService.activeRepository?.id },
		});
		this.render();
	}

	public async refresh(): Promise<void> {
		await this.provider?.refresh();
	}

	public focusPreviousResourceGroup(): void {
		this.moveResourceGroupFocus(-1);
	}

	public focusNextResourceGroup(): void {
		this.moveResourceGroupFocus(1);
	}

	private moveResourceGroupFocus(direction: -1 | 1): void {
		if (this.isDisposed) return;
		const groups = this.tree.model.rootNodes;
		if (groups.length === 0) return;
		// Only a group header with DOM focus continues a cycle; files, folders and other controls start at the first group.
		const focused = this.tree.element.ownerDocument.activeElement === this.tree.element ? this.tree.focus : undefined;
		const current = groups.findIndex(node => node.element === focused);
		if (current >= 0 && groups.length === 1) return;
		const target = groups[current < 0 ? 0 : (current + direction + groups.length) % groups.length]!;
		this.tree.setSelection([target.id]);
		this.tree.setFocus(target.id);
		this.tree.domFocus();
	}

	public collapseAllResources(group: ISCMResourceGroup): void {
		if (this.isDisposed || this.viewMode !== 'tree' || !this.provider?.groups.includes(group)) {
			return;
		}
		const node = this.tree.model.rootNodes.find(node => 'group' in node.element && node.element.group === group);
		if (!node) {
			return;
		}
		for (const child of node.children) {
			if ('folder' in child.element) {
				this.tree.collapseRecursive(child.id);
			}
		}
	}

	private showGroupMenu(group: ISCMResourceGroup, anchor: HTMLElement, event?: MouseEvent): void {
		const repository = this.scmViewService.activeRepository;
		if (this.isDisposed || this.viewMode !== 'tree' || !repository?.provider.groups.includes(group)) {
			return;
		}
		this.contextMenuProvider.showContextMenu({
			menuId: MenuId.SCMResourceGroupContext,
			contextKeyService: this.titleContext,
			// Snapshots replace group objects, so both repository and group must still match when the menu runs.
			menuActionOptions: { args: [group, repository] },
			getAnchor: () => event ? { x: event.clientX, y: event.clientY, targetWindow: anchor.ownerDocument.defaultView ?? undefined } : anchor,
		});
	}

	private showResourceMenu(resource: ISCMResource, anchor: HTMLElement, event?: MouseEvent): void {
		const repository = this.scmViewService.activeRepository;
		const group = repository?.provider.groups.find(group => group.resources.includes(resource));
		if (!repository || !group || this.isDisposed) return;
		// Menus capture the original snapshot, just like the provider's inline actions.
		const isCurrent = (): boolean => !this.isDisposed && this.isBodyVisible()
			&& this.scmService.getRepository(repository.id) === repository
			&& this.scmViewService.activeRepository === repository
			&& repository.provider.groups.includes(group) && group.resources.includes(resource);
		const guard = (action: IAction): IAction => ({
			...action,
			get enabled() { return action.enabled && isCurrent() && !repository.provider.isBusy; },
			run: async () => {
				if (!action.enabled || !isCurrent() || repository.provider.isBusy) return;
				try {
					await action.run();
				} catch (error) {
					this.notificationService.error(error instanceof Error ? error : String(error));
				}
			},
		});
		const selection = this.tree.selection.flatMap(row => 'resource' in row ? [row.resource] : []);
		const targets = selection.includes(resource) ? selection : [resource];
		const openChanges = async () => {
			for (const target of targets) {
				if (!isCurrent() || !repository.provider.groups.some(current => current.resources.includes(target))) break;
				await target.open({ pinned: true, preserveFocus: false }, false);
			}
		};
		const navigation: IAction[] = [
			{ id: 'scm.openChange', label: localize('scm.history.openChanges', 'Open Changes'), tooltip: '', enabled: true, run: openChanges },
			{ id: 'scm.openChangeToSide', label: localize({ bundle: 'ash', key: 'files.openToSide' }, 'Open to the Side'), tooltip: '', enabled: true, run: () => resource.open({ pinned: true, preserveFocus: false }, true) },
		];
		const fileActions: IAction[] = [];
		const addCommand = (id: string, label: string): void => {
			fileActions.push({ id, label, tooltip: label, enabled: true, run: () => this.commandService.executeCommand(id, resource.sourceUri) });
		};
		if (resource.sourceUri.scheme === Schemas.file || isRemoteResource(resource.sourceUri)) {
			if (resource.sourceUri.scheme === Schemas.file && CommandsRegistry.getCommand('revealFileInOS')) {
				let label = localize({ bundle: 'ash', key: 'files.revealInLinux' }, 'Open Containing Folder');
				if (isMacintosh) label = localize({ bundle: 'ash', key: 'files.revealInMac' }, 'Reveal in Finder');
				else if (isWindows) label = localize({ bundle: 'ash', key: 'files.revealInWindows' }, 'Reveal in File Explorer');
				addCommand('revealFileInOS', label);
			}
			addCommand('revealInExplorer', localize({ bundle: 'ash', key: 'files.revealInExplorer' }, 'Reveal in Explorer View'));
			addCommand('copyFilePath', localize({ bundle: 'ash', key: 'workbench.copyPath' }, 'Copy Path'));
			addCommand('copyRelativeFilePath', localize({ bundle: 'ash', key: 'workbench.copyRelativePath' }, 'Copy Relative Path'));
		}
		const actions = Separator.join(navigation.map(guard), resource.actions.map(guard), fileActions.map(guard));
		this.contextMenuProvider.showContextMenu({
			getAnchor: () => event ? { x: event.clientX, y: event.clientY, targetWindow: anchor.ownerDocument.defaultView ?? undefined } : anchor,
			getActions: () => actions,
		});
	}

	private async commit(): Promise<void> {
		const provider = this.provider;
		if (!provider || !this.commitButton.enabled) return;
		if (provider.actionButton) await this.executeCommand(provider.actionButton.command);
		else await provider.input.accept();
		if (!this.isDisposed && this.provider === provider) {
			if (provider.statusMessage === 'Enter a commit message.') this.commitInput.focus();
			this.render();
		}
	}

	private async executeCommand(command: Command): Promise<void> {
		try {
			await this.commandService.executeCommand(command.id, ...(command.arguments ?? []));
		} catch (error) {
			this.notificationService.error(error instanceof Error ? error : String(error));
		}
	}

	private getCommitMenuActions(): readonly IAction[] {
		const provider = this.provider;
		if (!provider) {
			return [];
		}
		const groups = provider.actionButton?.secondaryCommands ?? [];
		return Separator.join(...groups.map(group => group.map(command => ({
			id: command.id, label: stripIcons(command.title), tooltip: command.tooltip ?? stripIcons(command.title), enabled: true,
			run: async () => {
				// A menu belongs to the repository that opened it, even if selection changes before execution.
				if (this.isDisposed || this.provider !== provider || provider.isBusy) return;
				await this.executeCommand(command);
			},
		}))));
	}

	public get viewMode(): SCMViewMode { return this._viewMode; }
	public set viewMode(mode: SCMViewMode) {
		if (this._viewMode === mode) return;
		this._viewMode = mode;
		this.viewModeContext.set(mode);
		this.storageService.store('scm.viewMode', mode, StorageScope.WORKSPACE, StorageTarget.USER);
		this.renderedGroups = undefined;
		this.groupRows = new WeakMap();
		this.render();
	}

	public get viewSortKey(): SCMViewSortKey { return this._viewSortKey; }
	public set viewSortKey(key: SCMViewSortKey) {
		if (this._viewSortKey === key) return;
		this._viewSortKey = key;
		this.viewSortKeyContext.set(key);
		this.storageService.store('scm.viewSortKey', key, StorageScope.WORKSPACE, StorageTarget.USER);
		this.renderedGroups = undefined;
		if (this.viewMode === 'list') { this.groupRows = new WeakMap(); }
		this.render();
	}

	private render(): void {
		if (this.isDisposed) return;
		const active = this.scmViewService.activeRepository;
		const provider = active?.provider;
		if (provider?.isBusy && !this.busyProgress.value) {
			const progress = this.getProgressIndicator().show(true, 250);
			this.busyProgress.value = toDisposable(() => progress.done());
		} else if (!provider?.isBusy) {
			this.busyProgress.clear();
		}
		this.titleContext.bufferChangeEvents(() => {
			this.providerContext.set(provider?.providerId ?? '');
			this.busyContext.set(provider?.isBusy === true);
			this.canCommitContext.set(provider?.isBusy !== true && provider?.input.enabled === true && provider.input.canAccept);
		});
		const descriptor = provider?.actionButton;
		const hasDropdown = descriptor?.secondaryCommands?.some(group => group.length > 0) === true;
		let actionButton = this.commitActionButton.value;
		if (!actionButton || (actionButton instanceof ButtonWithDropdown) !== hasDropdown) {
			const hadFocus = actionButton instanceof ButtonWithDropdown
				? actionButton.element.contains(this.element.ownerDocument.activeElement)
				: actionButton?.hasFocus();
			const options = {
				...defaultButtonStyles, label: localize('scm.commit', 'Commit'), presentation: 'primary' as const,
				contentAlignment: 'groupCentered' as const, type: 'submit' as const,
			};
			actionButton = hasDropdown ? new ButtonWithDropdown(this.commitActions, {
				...options, contextMenuProvider: this.contextMenuProvider,
				actions: { getActions: () => this.getCommitMenuActions() }, addPrimaryActionToDropdown: false,
			}) : new Button(this.commitActions, options);
			this.commitActionButton.value = actionButton;
			this.commitButton.toggleClassName('ash-scm-commit', true);
			if (actionButton instanceof ButtonWithDropdown) {
				const dropdown = actionButton.dropdownButton;
				dropdown.toggleClassName('ash-scm-commit-dropdown', true);
				dropdown.element.setAttribute('aria-label', localize('scm.actionButton.moreActions', 'More commit actions'));
				dropdown.setTitle(localize('scm.actionButton.moreActions', 'More commit actions'));
			}
			this.commitTooltip = '';
			if (hadFocus) {
				this.commitButton.focus();
			}
		}
		if (actionButton instanceof ButtonWithDropdown && (!provider || provider !== this.renderedProvider || provider.isBusy || provider.input.buttonVisible === false || !descriptor?.enabled)) {
			actionButton.enabled = false;
		}
		this.commitForm.hidden = !provider;
		this.commitForm.classList.toggle('hidden', !provider);
		this.commitInput.input = provider?.input;
		this.commitInput.domNode.hidden = provider?.input.visible === false;
		this.commitActions.hidden = provider?.input.buttonVisible === false;
		const buttonTitle = descriptor?.command.title ?? provider?.input.buttonLabel ?? localize('scm.commit', 'Commit');
		const buttonLabel = stripIcons(buttonTitle).trim();
		const iconToken = buttonTitle.match(/^\$\(([a-z0-9-]+)(?:~([a-z]+))?\)/u);
		const icon = iconToken?.[1];
		this.commitButton.icon = icon ? getRegisteredIcon(icon, this.element.ownerDocument) : descriptor ? undefined : Lxicon.check;
		this.commitButton.toggleClassName('ash-scm-commit-spinning', iconToken?.[2] === 'spin');
		if (this.commitButton.label !== buttonLabel) this.commitButton.label = buttonLabel;
		const buttonTooltip = descriptor?.command.tooltip ?? provider?.input.buttonTooltip ?? buttonLabel;
		if (this.commitTooltip !== buttonTooltip) {
			this.commitTooltip = buttonTooltip;
			this.commitButton.setTitle(buttonTooltip);
		}
		actionButton.enabled = provider?.isBusy !== true && provider?.input.enabled === true && (descriptor?.enabled ?? provider.input.canAccept);
		this.statusElement.classList.toggle('ash-aria-live', provider?.statusMessageVisible !== true);
		this.statusElement.hidden = !provider;
		this.statusElement.textContent = provider?.input.validationMessage || provider?.statusMessage || '';
		const groups = provider?.groups;
		const rootUri = this.viewMode === 'tree' ? provider?.rootUri : undefined;
		const root = rootUri?.toString();
		const sourceChanged = provider !== this.renderedProvider || root !== this.renderedGroupRoot;
		if (sourceChanged || groups !== this.renderedGroups) {
			if (sourceChanged) { this.groupRows = new WeakMap(); }
			this.renderedProvider = provider;
			this.renderedGroups = groups;
			this.renderedGroupRoot = root;
			this.tree.setChildren(active && groups ? groups.map(group => this.groupRow(group, active.id, rootUri)) : []);
		}
		for (const item of this.actionViewItems) item.setBusy(provider?.isBusy === true);
		this.viewWelcomeState.fire();
	}

	private groupRow(group: ISCMResourceGroup, repositoryId: string, rootUri: URI | undefined): ObjectTreeElement<TreeElement> {
		const id = JSON.stringify([repositoryId, group.id]);
		const previous = this.groupRows.get(group);
		if (previous?.element.id === id) { return previous; }
		let children: ObjectTreeElement<TreeElement>[];
		if (this.viewMode === 'tree') {
			const resources = new ResourceTree<ISCMResource, ISCMResourceGroup>(group, rootUri, extUriBiasedIgnorePathCase);
			for (const resource of group.resources) { resources.add(resource.sourceUri, resource); }
			children = this.resourceChildren(resources.root, repositoryId);
		} else {
			children = this.listChildren(group, repositoryId);
		}
		// An unchanged provider group keeps its projection and row identity.
		let element = this.groupElements.get(group);
		if (element?.id !== id) {
			element = { id, group };
			this.groupElements.set(group, element);
		}
		const row = { element, children };
		this.groupRows.set(group, row);
		return row;
	}

	private listChildren(group: ISCMResourceGroup, repositoryId: string): ObjectTreeElement<TreeElement>[] {
		return [...group.resources].sort((left, right) => {
			const primary = this.viewSortKey === 'name' ? basename(left.path).localeCompare(basename(right.path))
				: this.viewSortKey === 'status' ? left.decorations.kind.localeCompare(right.decorations.kind) : 0;
			return primary || left.path.localeCompare(right.path);
		}).map(resource => ({ element: this.resourceElement(resource, JSON.stringify([repositoryId, group.id, extUriBiasedIgnorePathCase.getComparisonKey(resource.sourceUri)])) }));
	}
	private resourceElement(resource: ISCMResource, id: string): Extract<TreeElement, { resource: ISCMResource; }> {
		let element = this.resourceElements.get(resource);
		if (element?.id !== id) {
			element = { id, resource };
			this.resourceElements.set(resource, element);
		}
		return element;
	}

	private resourceChildren(parent: IResourceNode<ISCMResource, ISCMResourceGroup>, repositoryId: string): ObjectTreeElement<TreeElement>[] {
		const nodes = [...parent.children].sort((left, right) => Number(left.element !== undefined) - Number(right.element !== undefined) || left.name.localeCompare(right.name));
		return nodes.map(node => {
			const id = JSON.stringify([repositoryId, node.context.id, extUriBiasedIgnorePathCase.getComparisonKey(node.uri)]);
			return node.element
				? { element: this.resourceElement(node.element, id) }
				: { element: { id, folder: node }, children: this.resourceChildren(node, repositoryId) };
		});
	}

	private renderFolder(folder: IResourceNode<ISCMResource, ISCMResourceGroup>): HTMLElement {
		const row = h(this.element.ownerDocument, 'div');
		row.className = 'ash-scm-folder';
		const resources = this.renderedRows.set(row, new DisposableStore());
		const label = resources.add(this.resourceLabels.create(row));
		label.setResource({ resource: folder.uri, name: folder.name }, {
			fileKind: FileKind.Directory,
			title: folder.relativePath.slice(1),
			extraClasses: ['ash-scm-change-label'],
		});
		row.append(label.element);
		return row;
	}

	private renderGroup(group: ISCMResourceGroup): HTMLElement {
		const document = this.element.ownerDocument;
		const heading = h(document, 'div');
		heading.className = 'ash-scm-section-heading';
		const resources = this.renderedRows.set(heading, new DisposableStore());
		const label = h(document, 'span');
		label.className = 'ash-scm-section-label';
		label.textContent = group.label;
		resources.add(setupLabelHover(label));
		heading.append(label);
		resources.add(addDisposableListener(heading, 'contextmenu', event => {
			event.preventDefault();
			event.stopPropagation();
			this.showGroupMenu(group, heading, event as MouseEvent);
		}));
		this.renderActionToolbar(heading, group.actions, `${group.label} actions`, resources).classList.add('ash-scm-section-actions', 'ash-fade-actions');
		const countContainer = h(heading.ownerDocument, 'span', { className: 'ash-scm-section-count' });
		heading.append(countContainer);
		const count = resources.add(new CountBadge(countContainer, {
			titleFormat: localize('scm.resourceCount', '{0} changes')
		}, defaultCountBadgeStyles));
		count.setCount(group.resources.length);
		return heading;
	}

	private renderResource(element: { readonly id: string; readonly resource: ISCMResource; }): HTMLElement {
		const resource = element.resource;
		const document = this.element.ownerDocument;
		const item = h(document, 'div');
		item.className = 'ash-scm-change';
		const resources = this.renderedRows.set(item, new DisposableStore());
		resources.add(addDisposableListener(item, 'contextmenu', event => {
			event.preventDefault();
			event.stopPropagation();
			this.showResourceMenu(resource, item, event as MouseEvent);
		}));
		const open = h(document, 'button');
		open.type = 'button';
		open.className = 'ash-scm-change-open';
		const name = basename(resource.path);
		const parentPath = dirname(resource.path);
		const fileLabel = resources.add(this.resourceLabels.create(open));
		fileLabel.setResource({ resource: resource.sourceUri, name, description: parentPath || undefined }, {
			reserveIconSpace: true,
			strikethrough: resource.decorations.kind === 'deleted',
			title: resource.originalPath ? `${resource.originalPath} → ${resource.path}` : resource.path,
			extraClasses: ['ash-scm-change-label'],
		});
		open.setAttribute('aria-label', resource.openLabel);
		open.append(fileLabel.element);
		resources.add(addDisposableListener(open, 'mousedown', event => event.stopPropagation()));
		resources.add(addDisposableListener(open, 'keydown', event => {
			event.stopPropagation();
			if ((!isMacintosh && event.key === 'ContextMenu') || (event.shiftKey && event.key === 'F10')) {
				event.preventDefault();
				this.showResourceMenu(resource, open);
			}
		}));
		resources.add(addDisposableListener(open, 'keydown', event => {
			if (event.key === 'Enter' && (event.ctrlKey || event.metaKey || event.altKey)) {
				event.preventDefault();
				void resource.open({ pinned: true, preserveFocus: false }, true);
			}
		}));
		resources.add(registerOpenEditorListeners(open, options => {
			this.tree.setFocus(element.id);
			this.tree.setSelection([element.id]);
			// Provider snapshots replace row buttons; previews keep focus on the retained tree instead.
			if (options.editorOptions.preserveFocus) {
				this.tree.domFocus();
			}
			void resource.open(options.editorOptions, options.openToSide);
		}, isSelectionClick));
		item.append(open);
		this.renderActionToolbar(item, resource.actions, `Actions for ${resource.path}`, resources).classList.add('ash-scm-change-actions', 'ash-fade-actions');
		const badge = h(document, 'span');
		badge.className = `ash-scm-change-status status-${resource.decorations.kind}`;
		badge.textContent = resource.decorations.badge;
		badge.title = resource.decorations.tooltip;
		item.append(badge);
		return item;
	}

	private renderActionToolbar(container: HTMLElement, actions: readonly IAction[], ariaLabel: string, resources: DisposableStore): HTMLDivElement {
		const toolbar = resources.add(new WorkbenchToolBar(container, this.contextMenuProvider, {
			ariaLabel,
			presentation: 'inherit-foreground',
			actionViewItemProvider: (action, options) => {
				const item = new ScmActionViewItem(action, () => this.provider?.isBusy === true, options);
				this.actionViewItems.add(item);
				resources.add(toDisposable(() => this.actionViewItems.delete(item)));
				return item;
			},
		}));
		toolbar.setActions(actions);
		toolbar.element.classList.add('ash-scm-action-toolbar');
		// Toolbar input belongs to its buttons, rather than the containing tree row.
		for (const type of ['mousedown', 'click', 'dblclick', 'keydown']) {
			resources.add(addDisposableListener(toolbar.element, type, event => event.stopPropagation()));
		}
		return toolbar.element;
	}
}

registerAction2(class CollapseAllAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.scm.action.collapseAll',
			title: localize2('scmCollapseAll', 'Collapse All'),
			f1: false,
			menu: { id: MenuId.SCMResourceGroupContext, group: '9_collapse', when: SCMViewModeContext.isEqualTo('tree') },
		});
	}

	public override run(accessor: ServicesAccessor, group?: ISCMResourceGroup, repository?: ISCMRepository): void {
		if (!group || !repository || accessor.get(ISCMViewService).activeRepository !== repository) {
			return;
		}
		accessor.get(IViewsService).getViewWithId<ScmViewPane>(VIEW_PANE_ID)?.collapseAllResources(group);
	}
});

class ScmActionViewItem extends ButtonActionViewItem {
	constructor(action: IAction, private readonly isBusy: () => boolean, options: ActionViewItemOptions) { super(action, options); }
	public override render(container: HTMLElement): void { super.render(container); this.setBusy(this.isBusy()); }
	public setBusy(busy: boolean): void { this.button.enabled = this.action.enabled && !busy; }
}

function basename(path: string): string { return path.replaceAll('\\', '/').split('/').at(-1) ?? path; }
function dirname(path: string): string {
	const normalized = path.replaceAll('\\', '/');
	const separator = normalized.lastIndexOf('/');
	return separator < 0 ? '' : normalized.slice(0, separator);
}
