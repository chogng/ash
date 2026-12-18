import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { IUriIdentityService } from '../../../platform/uriIdentity/common/uriIdentity.js';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { computeScreenAwareSize, type IDimension } from '../../../base/browser/dom.js';
import { MutableDisposable, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { Emitter } from '../../../base/common/event.js';
import { SessionsCodeEditorContext } from '../../../workbench/common/contextkeys.js';
import type { IEditorGroupView, IEditorGroupViewOptions } from '../../../workbench/browser/parts/editor/editor.js';
import type { EditorGroupView } from '../../../workbench/browser/parts/editor/editorGroupView.js';
import type { EditorPart, IEditorPartOptions } from '../../../workbench/browser/parts/editor/editorPart.js';
import { DesktopDetailPanelCoordinator, SESSIONS_FILES_CONTAINER_ID } from '../desktopDetailPanelCoordinator.js';
import { DockedAuxiliaryBarController } from '../dockedAuxiliaryBarController.js';
import { desktopEditorGroupOptions, MainEditorPart } from './editorPart.js';
import { DesktopAuxiliaryBarPart } from './desktopAuxiliaryBarPart.js';
import { EDITOR_PART_MINIMUM_WIDTH } from '../../../workbench/browser/parts/sessions/editorPartSizing.js';
import { EmptyFileEditorInput } from '../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { SessionsConfiguration, type SessionsDetailsPosition } from '../../common/configuration.js';

export { SESSIONS_FILES_CONTAINER_ID };

const DEFAULT_FILES_TREE_WIDTH = 300;
const DEFAULT_FILES_TREE_HEIGHT = 240;
const MINIMUM_FILES_TREE_HEIGHT = 88;
const MINIMUM_NARROW_EDITOR_WIDTH = 160;

/** Owns the main editor groups and the geometry of their docked details. */
export class DesktopMainEditorPart extends MainEditorPart {
	private auxiliary: DesktopAuxiliaryBarPart | undefined;
	private containsFileGroup: (id: number) => boolean = () => true;
	private supportsFilesDetails: () => boolean = () => true;
	private details: DesktopDetailPanelCoordinator | undefined;
	private detailsHost: EditorPart | undefined = this;
	private readonly detailsLayout = this._register(new MutableDisposable());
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
		super(container, options, services, theme, storage, identities);
		this.domNode.classList.add('ash-code-editor-groups');
		this.groups.find(group => group.id === this.pageGroupId)!.domNode.classList.add('ash-code-page-group');
		this.preferredDetailsWidth = this.readDetailsSize(false);
		this.preferredDetailsHeight = this.readDetailsSize(true);
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(SessionsConfiguration.detailsPosition)) this.layoutDetails();
		}));
		storage.remove('sessions.code.filesGroup', StorageScope.WORKSPACE);
		this._register(this.onDidLayout(() => this.layoutDetails()));
		this._register(this.onDidChangeEditors(event => {
			if (event.kind === 'groupChanged' && event.groupId !== this.pageGroupId && event.event.kind === 'activeEditorChanged') {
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
			this.details = this._register(this.services.createInstance(DesktopDetailPanelCoordinator, part, {
				setSize: (size: number, vertical: boolean) => this.resizeDetails(size, vertical),
				commitSize: (size: number, vertical: boolean) => {
					if (this.detailsHost === this || vertical) this.storage.store(vertical ? 'sessions.code.filesTreeHeight' : 'sessions.code.filesTreeWidth', size, StorageScope.PROFILE, StorageTarget.MACHINE);
				},
				resetSize: (vertical: boolean) => this.resizeDetails(vertical ? DEFAULT_FILES_TREE_HEIGHT : DEFAULT_FILES_TREE_WIDTH, vertical),
			}));
			this._register(part);
			if (this.detailsHost) this.details.attach(this.detailsHost, container);
			this.layoutDetails();
		}
		return this.auxiliary;
	}

	public createWindowAuxiliaryBar(): DesktopAuxiliaryBarPart {
		this.detailsHost = undefined;
		return this.auxiliaryBar;
	}

	public setDetailsHost(host: EditorPart | undefined, home: HTMLElement, resize?: (width: number) => void): void {
		this.detailsLayout.clear();
		this.detailsHost = host;
		this.resizeProduct = resize;
		this.productWidth = undefined;
		this.propertiesContainer = undefined;
		this.details!.attach(host, home);
		if (host && host !== this) this.detailsLayout.value = host.onDidLayout(() => this.layoutDetails());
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

	/** A collaboration pane can occupy an empty group without opening a Files tab. */
	public get standaloneDetails(): boolean {
		return this.detailsRequested && !this.activeGroup.activeInput && this.canShowDetails;
	}

	private get canShowDetails(): boolean {
		const group = this.activeGroup;
		if (!this.supportsFilesDetails() || this.isGroupVisible(this.pageGroupId)
			|| !this.fileGroups.includes(group) || !this.isGroupVisible(group.id)) return false;
		return this.details?.collaboration === true || !!group.activeInput;
	}

	public get detailsVisible(): boolean {
		return this.hostVisible && this.detailsRequested && this.canShowDetails;
	}

	public get isEditorVisible(): boolean { return this.showEditors; }
	public get fileGroups(): readonly IEditorGroupView[] {
		return this.groups.filter(group => group.id !== this.pageGroupId && this.containsFileGroup(group.id));
	}

	public setGroupScope(contains: (groupId: number) => boolean, supportsFilesDetails: () => boolean = () => true): IDisposable {
		this.containsFileGroup = contains;
		this.supportsFilesDetails = supportsFilesDetails;
		return toDisposable(() => {
			this.containsFileGroup = () => true;
			this.supportsFilesDetails = () => true;
		});
	}

	public showDetails(containerId?: string): void {
		const changed = !this.detailsRequested || (containerId !== undefined && this.auxiliaryBar.activeCompositeId !== containerId);
		const bar = this.auxiliaryBar;
		this.details!.selectCodeContainer(containerId ?? bar.getCompositeIdToRestore());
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
		const host = this.detailsHost;
		const bar = this.auxiliary;
		if (this.isDisposed || !host || !bar || !this.details || !host.groups.length) return;
		const code = host === this;
		const position = code && this.details.collaboration ? 'right' : this.configuration.getValue<SessionsDetailsPosition>(SessionsConfiguration.detailsPosition);
		const vertical = position === 'top' || position === 'bottom';
		const minimumEditorWidth = Math.min(EDITOR_PART_MINIMUM_WIDTH, Math.max(MINIMUM_NARROW_EDITOR_WIDTH, host.contentDimension.width - bar.minimumWidth));
		const visible = code ? this.detailsVisible : this.productWidth !== undefined && !host.domNode.hidden;
		const preferred = vertical ? this.preferredDetailsHeight : this.productWidth ?? this.preferredDetailsWidth;
		this.details.layout(host, {
			requestedSize: visible ? preferred : undefined,
			minimumSize: vertical ? MINIMUM_FILES_TREE_HEIGHT : bar.minimumWidth,
			minimumEditorSize: vertical ? 120 : minimumEditorWidth,
			position,
			editorVisible: !code || (this.isEditorVisible && this.fileGroups.some(group => !!group.activeInput)),
			hideWhenConstrained: !code,
			collapse: code ? () => {
				if (vertical) this.preferredDetailsHeight = this.readDetailsSize(true);
				else this.preferredDetailsWidth = this.readDetailsSize(false);
				this.hideDetails();
				this.activeGroup.focus();
			} : undefined,
		}, this.propertiesContainer);
	}

	protected override getGroupInsets(group: IEditorGroupView): number {
		return this.domNode.closest('.ash-desktop-editor-area') || group.id === this.pageGroupId ? 0 : computeScreenAwareSize(this.domNode.ownerDocument.defaultView!, 6);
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
}
