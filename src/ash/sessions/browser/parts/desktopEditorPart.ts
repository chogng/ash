import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { IUriIdentityService } from '../../../platform/uriIdentity/common/uriIdentity.js';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import type { IDimension } from '../../../base/browser/dom.js';
import { AgentWindowEditorColumns, agentWindowEditorGroupOptions } from '../agentWindowEditorLayout.js';
import type { EditorWorkingSetLayout } from '../../../workbench/services/editor/common/editorWorkingSet.js';
import { toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { Emitter } from '../../../base/common/event.js';
import { SessionsCodeEditorContext } from '../../../workbench/common/contextkeys.js';
import type { IEditorGroupView } from '../../../workbench/browser/parts/editor/editor.js';
import type { IEditorPartOptions } from '../../../workbench/browser/parts/editor/editorPart.js';
import { DesktopDetailPanelCoordinator, SESSIONS_FILES_CONTAINER_ID } from '../desktopDetailPanelCoordinator.js';
import { DockedAuxiliaryBarController } from '../dockedAuxiliaryBarController.js';
import { MainEditorPart } from './editorPart.js';
import { DesktopAuxiliaryBarPart } from './desktopAuxiliaryBarPart.js';
import { editorTool, editorToolHeader, usesWorkspaceFileTree } from './editorTool.js';
import { Menus } from '../../../workbench/contrib/sessions/browser/menus.js';
import { EDITOR_PART_MINIMUM_WIDTH } from '../../../workbench/browser/parts/sessions/editorPartSizing.js';
import { EmptyFileEditorInput } from '../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { SessionsConfiguration, type SessionsDetailsPosition } from '../../../workbench/services/sessions/common/configuration.js';

export { SESSIONS_FILES_CONTAINER_ID };

const DEFAULT_FILES_TREE_WIDTH = 300;
const DEFAULT_FILES_TREE_HEIGHT = 240;
const MINIMUM_FILES_TREE_HEIGHT = 88;
const MINIMUM_NARROW_EDITOR_WIDTH = 160;

/** Owns the main editor groups and the geometry of their docked details. */
export class DesktopMainEditorPart extends MainEditorPart {
	private readonly columns = new AgentWindowEditorColumns();
	private auxiliary: DesktopAuxiliaryBarPart | undefined;
	private containsFileGroup: (id: number) => boolean = () => true;
	private supportsFilesDetails: () => boolean = () => true;
	private details: DesktopDetailPanelCoordinator | undefined;
	private detailsDocked = true;
	private propertiesContainer: string | undefined;
	private productWidth: number | undefined;
	private resizeProduct: ((width: number) => void) | undefined;
	private detailsRequested = false;
	private showEditors = true;
	private hostVisible = true;
	private preferredDetailsWidth: number;
	private preferredDetailsHeight: number;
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
		const isCode = () => services.get(IContextKeyService).getValue(SessionsCodeEditorContext.key) === true;
		super(container, {
			...options,
			groupViewOptions: {
				...agentWindowEditorGroupOptions,
				showHeaderFor: editor => editorToolHeader(editor, isCode) !== 'hidden',
				hostEditorActionsWithTabs: editor => editorToolHeader(editor, isCode) === 'withTabs',
				menuIds: {
					headerPrimary: Menus.SessionsEditorHeaderPrimary,
					headerLayout: Menus.SessionsEditorHeaderLayout,
					editorActions: Menus.SessionsEditorTitle,
					tabsBarAddTab: Menus.EditorAddTab,
				},
				...options.groupViewOptions,
			},
		}, services, theme, storage, identities);
		this.domNode.classList.add('ash-code-editor-groups');
		this.preferredDetailsWidth = this.readDetailsSize(false);
		this.preferredDetailsHeight = this.readDetailsSize(true);
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(SessionsConfiguration.detailsPosition)) this.layoutDetails();
		}));
		storage.remove('sessions.code.filesGroup', StorageScope.WORKSPACE);
		this._register(this.onDidLayout(() => this.layoutDetails()));
		this._register(this.onDidChangeEditors(event => {
			if (event.kind === 'groupChanged' && event.event.kind === 'activeEditorChanged') {
				this.showEditors = this.fileGroups.some(group => !!group.activeInput);
			}
			this.layoutDetails();
		}));
	}

	/** Contributions and the editor layout use the same lazily created Part instance. */
	public get auxiliaryBar(): DesktopAuxiliaryBarPart {
		if (!this.auxiliary) {
			const container = this.domNode;
			const part = this.services.createInstance(DesktopAuxiliaryBarPart, container);
			this.auxiliary = part;
			this.details = this._register(this.services.createInstance(DesktopDetailPanelCoordinator, part, this, this.contentDomNode, {
				setSize: (size: number, vertical: boolean) => this.resizeDetails(size, vertical),
				commitSize: (size: number, vertical: boolean) => {
					if (!this.resizeProduct || vertical) this.storage.store(vertical ? 'sessions.code.filesTreeHeight' : 'sessions.code.filesTreeWidth', size, StorageScope.PROFILE, StorageTarget.MACHINE);
				},
				resetSize: (vertical: boolean) => this.resizeDetails(vertical ? DEFAULT_FILES_TREE_HEIGHT : DEFAULT_FILES_TREE_WIDTH, vertical),
			}));
			this._register(part);
			if (this.detailsDocked) this.details.setDocked(true, container);
			this.layoutDetails();
		}
		return this.auxiliary;
	}

	public createWindowAuxiliaryBar(): DesktopAuxiliaryBarPart {
		this.detailsDocked = false;
		return this.auxiliaryBar;
	}

	public setDetailsDocked(docked: boolean, home: HTMLElement, resize?: (width: number) => void): void {
		this.detailsDocked = docked;
		this.resizeProduct = resize;
		this.productWidth = undefined;
		this.propertiesContainer = undefined;
		this.details!.setDocked(docked, home);
		this.layoutDetails();
	}

	public layoutProductDetails(width: number | undefined, containerId: string): void {
		this.propertiesContainer = containerId;
		this.productWidth = width;
		this.layoutDetails();
	}

	public get dockedAuxiliaryBarSize(): IDimension {
		return this.details?.size ?? { width: 0, height: 0 };
	}

	public layoutColumns(availableWidth: number): void {
		if (this.hasProductPage || this.hasMaximizedGroup() || (!this.columns.preferredLayout && availableWidth >= this.minimumWidth)) return;
		const visible = this.groups.filter(group => this.isGroupVisible(group.id)).map(group => group.id);
		const layout = this.columns.resize(availableWidth, this.minimumWidth, visible, () => super.serializeLayout());
		if (layout) this.restoreLayout(layout, new Map(this.groups.map(group => [group.id, group.id])));
	}

	public override serializeLayout(): EditorWorkingSetLayout {
		return this.columns.preferredLayout ?? super.serializeLayout();
	}

	private readDetailsSize(vertical: boolean): number {
		const fallback = vertical ? DEFAULT_FILES_TREE_HEIGHT : DEFAULT_FILES_TREE_WIDTH;
		const size = this.storage.getNumber(vertical ? 'sessions.code.filesTreeHeight' : 'sessions.code.filesTreeWidth', StorageScope.PROFILE, fallback);
		return Number.isFinite(size) && size >= (vertical ? MINIMUM_FILES_TREE_HEIGHT : MINIMUM_NARROW_EDITOR_WIDTH) && size <= 800 ? size : fallback;
	}

	private resizeDetails(size: number, vertical: boolean): void {
		if (!vertical && this.resizeProduct) {
			this.resizeProduct(Math.max(DockedAuxiliaryBarController.MIN_WIDTH, size));
			return;
		}
		if (vertical) this.preferredDetailsHeight = size;
		else this.preferredDetailsWidth = size;
		this.layoutDetails();
	}

	public get detailsOpen(): boolean { return this.detailsRequested; }

	private get filesDetailsGroup(): IEditorGroupView | undefined {
		if (!this.hostVisible || !this.detailsRequested || !this.supportsFilesDetails() || this.hasProductPage) return undefined;
		const candidates = this.fileGroups.filter(group => this.isGroupVisible(group.id) && group.activeInput && usesWorkspaceFileTree(group.activeInput));
		return candidates.find(group => group === this.activeGroup) ?? candidates[0];
	}

	public get detailsVisible(): boolean {
		return !!this.filesDetailsGroup;
	}

	public get isEditorVisible(): boolean { return this.showEditors; }
	public get fileGroups(): readonly IEditorGroupView[] {
		return this.groups.filter(group => this.containsFileGroup(group.id) && !!group.activeInput && !this.isPage(group.activeInput) && editorTool(group.activeInput) === 'files');
	}

	public setGroupScope(contains: (groupId: number) => boolean, supportsFilesDetails: () => boolean = () => true): IDisposable {
		this.containsFileGroup = contains;
		this.supportsFilesDetails = supportsFilesDetails;
		return toDisposable(() => {
			this.containsFileGroup = () => true;
			this.supportsFilesDetails = () => true;
		});
	}

	public showDetails(): void {
		const bar = this.auxiliaryBar;
		const changed = !this.detailsRequested || bar.activeCompositeId !== SESSIONS_FILES_CONTAINER_ID;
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
		this.showDetails();
		this.auxiliaryBar.focus();
	}

	private layoutDetails(): void {
		const bar = this.auxiliary;
		if (this.isDisposed || !this.detailsDocked || !bar || !this.details || !this.groups.length) return;
		const code = !this.resizeProduct;
		const position = code || (this.activeInput && editorTool(this.activeInput) === 'artifacts')
			? this.configuration.getValue<SessionsDetailsPosition>(SessionsConfiguration.detailsPosition) : 'right';
		const vertical = position === 'top' || position === 'bottom';
		const files = code ? this.filesDetailsGroup : undefined;
		const visible = code ? !!files : this.productWidth !== undefined && !this.domNode.hidden;
		const owner = files && this.groups.some(group => group !== files && this.isGroupVisible(group.id)) ? files : undefined;
		const width = owner ? this.getSize(owner).width : this.contentDimension.width;
		const minimumEditorWidth = owner ? agentWindowEditorGroupOptions.minimumWidth
			: Math.min(EDITOR_PART_MINIMUM_WIDTH, Math.max(MINIMUM_NARROW_EDITOR_WIDTH, width - bar.minimumWidth));
		const treeOnly = owner?.activeInput instanceof EmptyFileEditorInput && !vertical && position !== 'floating'
			&& width < bar.minimumWidth + minimumEditorWidth;
		const preferred = vertical ? this.preferredDetailsHeight : this.productWidth ?? this.preferredDetailsWidth;
		this.details.layout({
			requestedSize: visible ? preferred : undefined,
			minimumSize: vertical ? MINIMUM_FILES_TREE_HEIGHT : bar.minimumWidth,
			minimumEditorSize: vertical ? 120 : minimumEditorWidth,
			position,
			editorVisible: !code || (this.isEditorVisible && !treeOnly),
			hideWhenConstrained: !code || !!owner,
			collapse: code ? () => {
				if (vertical) this.preferredDetailsHeight = this.readDetailsSize(true);
				else this.preferredDetailsWidth = this.readDetailsSize(false);
				this.hideDetails();
				this.activeGroup.focus();
			} : undefined,
		}, this.propertiesContainer, owner);
	}

	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.hostVisible = visible;
		this.layoutDetails();
	}
}
