import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { IUriIdentityService } from '../../../platform/uriIdentity/common/uriIdentity.js';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IViewDescriptorService, WorkbenchViewRegistry } from '../../../workbench/common/views.js';
import { ViewDescriptorService } from '../../../workbench/services/views/browser/viewDescriptorService.js';
import { Direction } from '../../../base/browser/ui/grid/grid.js';
import { computeScreenAwareSize, type IDimension } from '../../../base/browser/dom.js';
import { MutableDisposable, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { Emitter } from '../../../base/common/event.js';
import type { IResourceEditorInput, IEditorPane } from '../../../workbench/common/editor.js';
import { SessionsCodeEditorContext } from '../../../workbench/common/contextkeys.js';
import type { IEditorGroupView, IEditorGroupViewOptions } from '../../../workbench/browser/parts/editor/editor.js';
import type { EditorGroupView } from '../../../workbench/browser/parts/editor/editorGroupView.js';
import type { IEditorPartOptions } from '../../../workbench/browser/parts/editor/editorPart.js';
import type { EditorOpenOptions, EditorOpenTarget } from '../../../workbench/services/editor/common/editorService.js';
import { DesktopToolEditorPart } from './desktopToolEditorPart.js';
import type { Part } from '../../../workbench/browser/part.js';
import { DockedAuxiliaryBarController } from '../dockedAuxiliaryBarController.js';
import { Menus } from '../menus.js';
import { desktopEditorGroupOptions, EditorPart } from './editorPart.js';
import { DesktopAuxiliaryBarPart } from './desktopAuxiliaryBarPart.js';
import { EDITOR_PART_MINIMUM_WIDTH } from '../../../workbench/browser/parts/sessions/editorPartSizing.js';
import { EmptyFileEditorInput } from '../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { COLLAB_CONTAINER_ID } from '../../../workbench/contrib/collab/common/collab.js';
import { SessionsConfiguration, type SessionsDetailsPosition } from '../../common/configuration.js';

export const SESSIONS_FILES_CONTAINER_ID = 'workbench.sessions.auxiliaryBar.filesContainer';

const DEFAULT_FILES_TREE_WIDTH = 300;
const DEFAULT_FILES_TREE_HEIGHT = 240;
const MINIMUM_FILES_TREE_HEIGHT = 88;
const MINIMUM_NARROW_EDITOR_WIDTH = 160;

/** Owns the main editor groups and the geometry of their docked details. */
export class DesktopMainEditorPart extends EditorPart {
	private readonly auxiliary = this._register(new MutableDisposable<DesktopAuxiliaryBarPart>());
	private inWorkingSet: (groupId: number) => boolean = () => true;
	private supportsFilesDetails: () => boolean = () => true;
	private detailsDimension: IDimension = { width: 0, height: 0 };
	private detailsRequested = false;
	private showEditors = true;
	private hostVisible = true;
	private preferredDetailsWidth: number;
	private preferredDetailsHeight: number;
	private dockedAuxiliaryBar: DockedAuxiliaryBarController | undefined;
	private readonly detailsVisibility = this._register(new Emitter<void>());
	public readonly onDidChangeDetailsVisibility = this.detailsVisibility.event;

	constructor(
		container: HTMLElement,
		options: IEditorPartOptions,
		@IInstantiationService private readonly services: IInstantiationService,
		@IThemeService theme: IThemeService,
		@IStorageService private readonly storage: IStorageService,
		@IUriIdentityService identities: IUriIdentityService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super(container, options, services, theme, storage, identities);
		this.domNode.classList.add('ash-code-editor-groups');
		this.groups.find(group => group.id === this.pageGroupId)!.domNode.classList.add('ash-code-page-group');
		this.preferredDetailsWidth = this.readDetailsSize(false);
		this.preferredDetailsHeight = this.readDetailsSize(true);
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(SessionsConfiguration.detailsPosition)) this.layoutDetails();
		}));
		storage.remove('sessions.code.filesGroup', StorageScope.WORKSPACE);
		this._register(this.onDidLayout(dimension => {
			this.detailsDimension = dimension;
			this.layoutDetails();
		}));
		this._register(this.onDidChangeEditors(event => {
			if (event.kind === 'groupChanged' && event.groupId !== this.pageGroupId && event.event.kind === 'activeEditorChanged') {
				this.showEditors = this.fileGroups.some(group => !!group.activeInput);
			}
			this.layoutDetails();
		}));
	}

	/** Contributions and the editor layout use the same lazily created Part instance. */
	public get auxiliaryBar(): DesktopAuxiliaryBarPart {
		if (!this.auxiliary.value) {
			const scope = this._register(this.services.createChild());
			// Commands belong to the contribution once per realm, rather than to each retained Part instance.
			const registry = this._register(new WorkbenchViewRegistry({ registerActions: false }));
			const descriptors = this._register(scope.createInstance(ViewDescriptorService, {
				registry, customizationsStorageKey: 'sessions.editorDetails.views',
			}));
			scope.registerInstance(IViewDescriptorService, descriptors);
			const container = this.domNode.ownerDocument.createElement('div');
			container.className = 'ash-editor-details-host';
			this.domNode.append(container);
			this._register(toDisposable(() => container.remove()));
			const context = this._register(this.services.get(IContextKeyService).createScoped(container));
			scope.registerInstance(IContextKeyService, context);
			const part = scope.createInstance(DesktopAuxiliaryBarPart, container, registry);
			this.auxiliary.value = part;
			this._register(part.onDidRequestClose(() => this.hideDetails()));
			this.layoutDetails();
		}
		return this.auxiliary.value;
	}

	private getDockedAuxiliaryBar(): DockedAuxiliaryBarController {
		return this.dockedAuxiliaryBar ??= this._register(new DockedAuxiliaryBarController(this.domNode, {
			// The local action row spans the dock even when the tabs move to the window title bar.
			getTopInset: () => this.getTabsHeight(),
			setEditorContentInsets: insets => this.setContentInsets(insets),
			setEditorContentVisible: visible => this.setEditorContentVisible(visible),
			setSize: (size, vertical) => this.resizeDetails(size, vertical),
			commitSize: (size, vertical) => {
				this.storage.store(vertical ? 'sessions.code.filesTreeHeight' : 'sessions.code.filesTreeWidth', size, StorageScope.PROFILE, StorageTarget.MACHINE);
			},
			resetSize: vertical => this.resizeDetails(vertical ? DEFAULT_FILES_TREE_HEIGHT : DEFAULT_FILES_TREE_WIDTH, vertical),
		}));
	}

	private readDetailsSize(vertical: boolean): number {
		const fallback = vertical ? DEFAULT_FILES_TREE_HEIGHT : DEFAULT_FILES_TREE_WIDTH;
		const size = this.storage.getNumber(vertical ? 'sessions.code.filesTreeHeight' : 'sessions.code.filesTreeWidth', StorageScope.PROFILE, fallback);
		return Number.isFinite(size) && size >= (vertical ? MINIMUM_FILES_TREE_HEIGHT : MINIMUM_NARROW_EDITOR_WIDTH) && size <= 800 ? size : fallback;
	}

	private resizeDetails(size: number, vertical: boolean): void {
		if (vertical) this.preferredDetailsHeight = size;
		else this.preferredDetailsWidth = size;
		this.layoutDetails();
	}

	public get detailsOpen(): boolean { return this.detailsRequested; }

	/** A collaboration pane can occupy an empty group without opening a Files tab. */
	public get standaloneDetails(): boolean {
		return this.detailsRequested && !this.activeGroup.activeInput && this.canShowDetails;
	}

	private get canShowDetails(): boolean {
		const group = this.activeGroup;
		if (!this.supportsFilesDetails() || this.isGroupVisible(this.pageGroupId)
			|| !this.fileGroups.includes(group) || !this.isGroupVisible(group.id)) return false;
		return this.auxiliary.value?.activeCompositeId === COLLAB_CONTAINER_ID
			|| (!!group.activeInput && group.activeInput.resource.scheme !== 'ash-session-changes');
	}

	public get detailsVisible(): boolean {
		return this.hostVisible && this.detailsRequested && this.canShowDetails;
	}

	public get isEditorVisible(): boolean { return this.showEditors; }
	public get fileGroups(): readonly IEditorGroupView[] {
		return this.groups.filter(group => this.inWorkingSet(group.id) && group.id !== this.pageGroupId);
	}

	public setGroupScope(contains: (groupId: number) => boolean, supportsFilesDetails: () => boolean): IDisposable {
		this.inWorkingSet = contains;
		this.supportsFilesDetails = supportsFilesDetails;
		return toDisposable(() => {
			this.inWorkingSet = () => true;
			this.supportsFilesDetails = () => true;
		});
	}

	public showDetails(containerId?: string): void {
		const changed = !this.detailsRequested || (containerId !== undefined && this.auxiliaryBar.activeCompositeId !== containerId);
		const part = this.auxiliaryBar;
		const composite = containerId ?? part.activeCompositeId ?? part.getCompositeIdToRestore();
		if (composite) part.showComposite(composite);
		this.detailsRequested = true;
		this.showEditors = this.fileGroups.some(group => !!group.activeInput);
		this.storage.store('sessions.code.filesVisible', true, StorageScope.PROFILE, StorageTarget.MACHINE);
		this.layoutDetails();
		if (changed) this.detailsVisibility.fire();
	}

	public hideDetails(): void {
		const changed = this.detailsRequested;
		this.detailsRequested = false;
		this.storage.store('sessions.code.filesVisible', false, StorageScope.PROFILE, StorageTarget.MACHINE);
		this.layoutDetails();
		if (changed) this.detailsVisibility.fire();
	}

	public toggleDetails(): void {
		if (this.detailsRequested) this.hideDetails();
		else this.showDetails();
	}

	public setEditorVisible(visible: boolean): void {
		this.showEditors = visible;
		this.layoutDetails();
	}

	public async openFiles(target?: { readonly groupId: number; }): Promise<void> {
		await this.openEditor(new EmptyFileEditorInput(), { pinned: true }, target);
		this.showDetails(SESSIONS_FILES_CONTAINER_ID);
		this.auxiliaryBar.focus();
	}

	private layoutDetails(): void {
		// Working-set restoration temporarily detaches the entire group grid.
		if (this.isDisposed || this.groups.length === 0) return;
		const files = this.auxiliary.value;
		if (files || this.dockedAuxiliaryBar) {
			const minimumWidth = files?.minimumWidth ?? 0;
			const minimumEditorWidth = Math.min(EDITOR_PART_MINIMUM_WIDTH, Math.max(MINIMUM_NARROW_EDITOR_WIDTH, this.detailsDimension.width - minimumWidth));
			const position = files?.activeCompositeId === COLLAB_CONTAINER_ID ? 'right' : this.configuration.getValue<SessionsDetailsPosition>(SessionsConfiguration.detailsPosition);
			const vertical = position === 'top' || position === 'bottom';
			const preferredSize = vertical ? this.preferredDetailsHeight : this.preferredDetailsWidth;
			this.getDockedAuxiliaryBar().layout(this.detailsDimension, {
				part: files,
				requestedSize: this.detailsVisible ? preferredSize : undefined,
				minimumSize: vertical ? MINIMUM_FILES_TREE_HEIGHT : minimumWidth,
				minimumEditorSize: vertical ? 120 : minimumEditorWidth,
				position,
				editorVisible: this.isEditorVisible && this.fileGroups.some(group => !!group.activeInput),
				collapse: () => {
					// A collapse gesture leaves the last saved width available when Files is reopened.
					if (vertical) this.preferredDetailsHeight = this.readDetailsSize(true);
					else this.preferredDetailsWidth = this.readDetailsSize(false);
					this.hideDetails();
					this.activeGroup.focus();
				},
			});
		}
	}

	protected override getGroupInsets(group: IEditorGroupView): number {
		return this.domNode.closest('.ash-desktop-editor-area') || group.id === this.pageGroupId ? 0 : computeScreenAwareSize(this.domNode.ownerDocument.defaultView!, 6);
	}

	protected override getFloatingBorderWidth(): number {
		return this.domNode.closest('.ash-desktop-editor-area') ? 0 : super.getFloatingBorderWidth();
	}

	protected override getGroupViewOptions(): IEditorGroupViewOptions {
		return {
			...desktopEditorGroupOptions,
			showHeaderFor: editor => !!editor && (!(editor instanceof EmptyFileEditorInput)
				|| this.services.get(IContextKeyService).getValue(SessionsCodeEditorContext.key) === true),
			hostLayoutActionsWithTabs: true,
		};
	}

	protected override removeEmptyGroup(group: EditorGroupView): void {
		if (this.detailsOpen && this.fileGroups.length === 1 && this.fileGroups[0] === group) return;
		super.removeEmptyGroup(group);
	}

	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.hostVisible = visible;
		this.layoutDetails();
	}

	public resolveDefaultGroup(input?: IResourceEditorInput) {
		const groups = this.fileGroups;
		const existing = input && groups.find(group => group.inputs.some(candidate => candidate.resource.toString() === input.resource.toString()));
		return existing ?? groups.find(group => group === this.activeGroup) ?? groups[0]
			?? this.insertGroup(this.activeGroup, Direction.Right).group;
	}

	public createRetainedGroup(): IEditorGroupView {
		const group = this.insertGroup(this.activeGroup, Direction.Right).group;
		this.setGroupVisible(group.id, false);
		return group;
	}

	public override async openEditor(input: IResourceEditorInput, options: EditorOpenOptions = {}, target?: EditorOpenTarget): Promise<IEditorPane> {
		// A first side open should reveal the tool's own group, even if its last active group is hidden.
		if (target === undefined || (target === 'sideGroup' && (!this.isGroupVisible(this.activeGroup.id) || !this.activeGroup.inputs.length))) {
			target = { groupId: this.resolveDefaultGroup(input).id };
		}
		if (typeof target === 'object' && !options.inactive) this.setGroupVisible(target.groupId, true);
		return super.openEditor(input, options, target);
	}
}

/** A retained tool group for product documents, independent of Code working sets. */
export class DesktopProductEditorPart extends DesktopToolEditorPart {
	private readonly productDock = this._register(new MutableDisposable());
	private productDetails: { readonly part: Part; readonly home: HTMLElement; readonly resize: (width: number) => void; } | undefined;
	private productDetailsWidth: number | undefined;
	private dockedAuxiliaryBar: DockedAuxiliaryBarController | undefined;
	private detailsDimension: IDimension = { width: 0, height: 0 };
	private hostVisible = false;

	protected override getGroupViewOptions(): IEditorGroupViewOptions {
		return {
			...desktopEditorGroupOptions,
			hostLayoutActionsWithTabs: true,
			menuIds: {
				tabsBarAddTab: Menus.NewArtifact,
				editorActions: Menus.SessionsEditorTitle,
				headerLayout: Menus.EditorPartLayout,
			},
		};
	}


	public override layout(dimension: IDimension): void {
		super.layout(dimension);
		this.detailsDimension = dimension;
		this.layoutDetails();
	}

	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.hostVisible = visible;
		this.setEditorContentVisible(visible);
		this.layoutDetails();
	}

	public setDockedAuxiliaryBar(details: typeof this.productDetails): void {
		if (this.productDetails?.part === details?.part) return;
		this.productDock.clear();
		this.productDetails = details;
		this.productDetailsWidth = undefined;
		if (details) this.productDock.value = this.getDockedAuxiliaryBar().dock(details.part, details.home);
		this.layoutDetails();
	}

	public layoutDockedAuxiliaryBar(width: number | undefined): void {
		this.productDetailsWidth = width;
		this.layoutDetails();
	}

	public get dockedAuxiliaryBarSize(): IDimension {
		return this.dockedAuxiliaryBar?.size ?? { width: 0, height: 0 };
	}

	private getDockedAuxiliaryBar(): DockedAuxiliaryBarController {
		return this.dockedAuxiliaryBar ??= this._register(new DockedAuxiliaryBarController(this.domNode, {
			getTopInset: () => this.getTabsHeight(),
			setEditorContentInsets: insets => this.setContentInsets(insets),
			setEditorContentVisible: visible => this.setEditorContentVisible(visible && this.hostVisible),
			setSize: width => this.productDetails?.resize(Math.max(DockedAuxiliaryBarController.MIN_WIDTH, width)),
			commitSize: () => { /* The window owns the requested width. */ },
			resetSize: () => this.productDetails?.resize(this.productDetails.part.preferredWidth ?? DockedAuxiliaryBarController.MIN_WIDTH),
		}));
	}

	private layoutDetails(): void {
		if (!this.dockedAuxiliaryBar || this.isDisposed) return;
		const minimumWidth = DockedAuxiliaryBarController.MIN_WIDTH;
		this.dockedAuxiliaryBar.layout(this.detailsDimension, {
			part: this.productDetails?.part,
			requestedSize: this.hostVisible ? this.productDetailsWidth : undefined,
			minimumSize: minimumWidth,
			minimumEditorSize: Math.min(EDITOR_PART_MINIMUM_WIDTH, Math.max(MINIMUM_NARROW_EDITOR_WIDTH, this.detailsDimension.width - minimumWidth)),
			position: 'right',
			editorVisible: true,
			hideWhenConstrained: true,
		});
	}
}
