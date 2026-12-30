import { generateUuid } from '../../../../base/common/uuid.js';
import { Direction } from '../../../../base/browser/ui/grid/grid.js';
import { EditorCloseDiscards, EditorInputCapabilities, type IResourceEditorInput, type IEditorPane, type IEditorIdentifier, type GroupIdentifier, type IEditorInstanceIdentifier } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { CODE_EDITOR_ID } from '../../../common/editor/codeEditorId.js';
import { EditorPanes, type IEditorPaneDescriptor } from '../../editor.js';
import { PART_GRID_CLASS } from './partGridClass.js';
import { addDisposableListener, getWindow, getWindowId, isElement } from '../../../../base/browser/dom.js';
import type { IDimension } from '../../../../base/browser/dom.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { DisposableMap, Disposable, DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { rot } from '../../../../base/common/numbers.js';
import { IInstantiationService, createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import type { EditorOpenOptions, EditorOpenTarget } from '../../../services/editor/common/editorService.js';
import { localize } from '../../../../nls.js';
import { EditorCloseEmptyGroupsConfiguration } from '../../../common/configuration.js';
import { parseAuxiliaryWindowState, type AuxiliaryWindowOpenOptions, type AuxiliaryWindowState, type IAuxiliaryWindow, type IAuxiliaryWindowService } from '../../../services/auxiliaryWindow/browser/auxiliaryWindowService.js';

import { editorInputKey } from './editorTabsControl.js';
import {
	EditorOpenSupersededError,
	parseEditorPartState,
	EditorPart,
	type EditorCloseAllOptions,
	type IEditorPart,
	type IEditorPartOptions,
	type IEditorPartStateOptions,
	type IEditorPartUIState,
	type EditorPartStateTarget,
	type StartupEditorRestoration,
} from './editorPart.js';
import type { IEditorGroupView } from './editor.js';
import { bindEditorPartsToWindow, getEditorMoveVeto } from '../../../services/editor/browser/editorPartWindowBinding.js';
import { editorGroupEvent, GroupDirection, type GroupsOrder, type IEditorGroup, type IFindGroupScope, type IEditorPartChangeEvent, type IEditorPartState, type IEditorWorkingSets, type IEditorWorkingSet, type IEditorWorkingSetOptions } from '../../../services/editor/common/editorGroupsService.js';
import {
	AuxiliaryEditorPart,
	type AuxiliaryEditorPartCreation,
	type AuxiliaryEditorPartFactory,
} from './auxiliaryEditorPart.js';

interface IEditorWorkingSetState extends IEditorWorkingSet {
	readonly state: IEditorPartUIState;
}

export interface EditorPartsState {
	readonly version: 1;
	readonly active: number;
	readonly parts: readonly IEditorPartUIState[];
	readonly windows?: readonly (AuxiliaryWindowState | null)[];
}

/** Multi-window coordinator exposed to commands and editor services. */
export interface IEditorPartsService extends IEditorPart, IEditorWorkingSets {
	readonly mainPart: IEditorPart;
	readonly parts: readonly IEditorPart[];
	readonly activePart: IEditorPart;
	readonly activeWindowId: number | undefined;
	readonly onDidCreateAuxiliaryEditorPart: Event<IEditorPart>;
	createEditorPart(container: HTMLElement, options: IEditorPartOptions): IEditorPart;
	registerEditorPart(part: IEditorPart, accepts: (input: IResourceEditorInput) => boolean, reveal: () => void): IDisposable;
	registerWindowEditorPart(part: IEditorPart, getDefaultPart: () => IEditorPart): IDisposable;
	getWindowEditorReturnGroup(input: IResourceEditorInput): IEditorGroupView;
	revealReturnedEditors(group: IEditorGroupView): void;
	whenReadyForWindowEditorReturn(): Promise<void>;
	createAuxiliaryEditorPart(options?: AuxiliaryWindowOpenOptions): Promise<IEditorPart>;
	/** Opens one window for the selected instances; copies share content but receive new instance identities. */
	openEditorsInNewWindow(editors: readonly IEditorInstanceIdentifier[], mode: 'move' | 'copy'): Promise<IEditorPart | undefined>;
	closeAuxiliaryEditorPart(part: IEditorPart): Promise<boolean>;
	replaceEditorResource(source: IEditorGroupView, input: IResourceEditorInput, replacement: IResourceEditorInput): Promise<void>;
	savePartsState(): EditorPartsState;
	restorePartsState(state: EditorPartsState): Promise<void>;
	restoreSavedState(shouldRestore: boolean, otherEditorsReady?: Promise<void>, startup?: StartupEditorRestoration): Promise<void>;
	pauseStatePersistence(): IDisposable;
}

export const IEditorPartsService = createServiceIdentifier<IEditorPartsService>('editorPartsService');

/** Coordinates one primary EditorPart and zero or more auxiliary-window parts. */
export class EditorParts extends Disposable implements IEditorPartsService {
	declare readonly _serviceBrand: undefined;
	private static readonly workingSetsStorageKey = 'editor.workingSets';
	private static readonly stateStorageKey = 'editorparts.state';
	private static readonly windowStateStorageKey = 'auxiliaryEditorWindowState';
	private readonly editorChangeEmitter = this._register(new Emitter<IEditorPartChangeEvent>());
	private readonly auxiliaryCreatedEmitter = this._register(new Emitter<IEditorPart>());
	private readonly partWindows = new Map<IEditorPart, IAuxiliaryWindow>();
	private readonly embedded = new Map<IEditorPart, { readonly accepts: (input: IResourceEditorInput) => boolean; readonly reveal: () => void; }>();
	private readonly gridFocusListeners = this._register(new DisposableMap<Document, DisposableStore>());
	private readonly windowParts = new Map<IEditorPart, () => IEditorPart>();
	private readonly auxiliary = this._register(new DisposableMap<IEditorPart, AuxiliaryEditorPart>());
	private readonly partListeners = this._register(new DisposableMap<IEditorPart, DisposableStore>());
	private _activePart: IEditorPart;
	private hasRestoredState = false;
	private readonly closingAuxiliary = new Map<IEditorPart, Promise<boolean>>();
	private statePersistencePauses = 0;
	readonly onDidChangeEditors = this.editorChangeEmitter.event;
	readonly onDidCreateAuxiliaryEditorPart = this.auxiliaryCreatedEmitter.event;
	readonly whenReady = Promise.resolve();
	readonly onDidChangeGroups = Event.map(this.onDidChangeEditors, () => undefined);
	readonly onDidAddGroup = editorGroupEvent(this.onDidChangeEditors, 'groupAdded', event => event.group);
	readonly onDidRemoveGroup = editorGroupEvent(this.onDidChangeEditors, 'groupRemoved', event => event.groupId);
	readonly onDidActivateGroup = editorGroupEvent(this.onDidChangeEditors, 'activeGroupChanged', () => this.activeGroup.getEditorState());
	readonly onDidChangeActiveGroup = editorGroupEvent(this.onDidChangeEditors, 'activeGroupChanged', () => this.activeGroup);

	constructor(
		readonly mainPart: IEditorPart,
		private readonly windows: IAuxiliaryWindowService,
		private readonly createPart: AuxiliaryEditorPartFactory | undefined,
		@IStorageService private readonly storage: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
		this._register(toDisposable(() => this.partWindows.clear()));
		this._activePart = mainPart;
		this.registerPart(mainPart);
		this._register(storage.onWillSaveState(() => {
			if (this.hasRestoredState && this.statePersistencePauses === 0) {
				storage.store(EditorParts.stateStorageKey, JSON.stringify(this.savePartsState()), StorageScope.WORKSPACE, StorageTarget.MACHINE);
			}
		}));
	}

	get parts(): readonly IEditorPart[] { return [this.mainPart, ...this.embedded.keys(), ...this.auxiliary.keys(), ...this.windowParts.keys()]; }

	createEditorPart(container: HTMLElement, options: IEditorPartOptions): IEditorPart {
		if (!(this.mainPart instanceof EditorPart)) throw new Error('The main editor part cannot create a window editor part');
		return this.mainPart.createEditorPart(container, options);
	}

	/** The window owner handles close and persistence. Register its groups for ordinary editor commands. */
	registerWindowEditorPart(part: IEditorPart, getDefaultPart: () => IEditorPart): IDisposable {
		const document = part.domNode.ownerDocument;
		this.windowParts.set(part, getDefaultPart);
		this.registerPart(part, undefined, true);
		if (!this.gridFocusListeners.has(document)) {
			// A sash belongs to the grid, but overlays such as Quick Input retain the last focused editor.
			const listeners = this.gridFocusListeners.set(document, new DisposableStore());
			const activate = (event: globalThis.Event) => {
				const target = event.target;
				if (!isElement(target)) return;
				const modal = this.modalPartInDocument(document);
				if (modal) {
					this.setActivePart(modal);
					return;
				}
				const grid = target.closest(`.${PART_GRID_CLASS}`);
				if (!grid) return;
				let fallback: (() => IEditorPart) | undefined;
				for (const [candidate, getDefault] of this.windowParts) {
					if (candidate.domNode.ownerDocument !== document) continue;
					if (candidate.domNode.contains(target)) {
						this.setActivePart(candidate);
						return;
					}
					if (!fallback && grid.contains(candidate.domNode)) fallback = getDefault;
				}
				if (fallback) this.setActivePart(fallback());
			};
			listeners.add(addDisposableListener(document, 'focusin', activate, true));
			listeners.add(addDisposableListener(document, 'pointerdown', activate, true));
		}
		for (const group of part.groups) this.editorChangeEmitter.fire({ kind: 'groupAdded', group: group.getEditorState() });
		return toDisposable(() => {
			this.windowParts.delete(part);
			if (![...this.windowParts.keys()].some(other => other.domNode.ownerDocument === document)) {
				this.gridFocusListeners.deleteAndDispose(document);
			}
			this.partListeners.deleteAndDispose(part);
			if (this._activePart === part) this.setActivePart(this.mainPart);
			for (const group of part.groups) this.editorChangeEmitter.fire({ kind: 'groupRemoved', groupId: group.id });
		});
	}

	protected isWindowEditorPart(part: IEditorPart): boolean { return this.windowParts.has(part); }

	getWindowEditorReturnGroup(_input: IResourceEditorInput): IEditorGroupView { return this.getReturnGroup(); }
	revealReturnedEditors(group: IEditorGroupView): void {
		this.activateGroup(group.id);
		group.focus();
	}
	whenReadyForWindowEditorReturn(): Promise<void> { return Promise.resolve(); }

	/** A host retains ownership and persistence of an embedded part; commands share this coordinator. */
	public registerEditorPart(part: IEditorPart, accepts: (input: IResourceEditorInput) => boolean, reveal: () => void): IDisposable {
		this.embedded.set(part, { accepts, reveal });
		this.registerPart(part, undefined, true);
		return toDisposable(() => {
			this.embedded.delete(part);
			this.partListeners.deleteAndDispose(part);
			if (this._activePart === part) { this.setActivePart(this.mainPart); }
		});
	}
	get activePart(): IEditorPart { return this._activePart; }
	get activeWindowId(): number | undefined { return this.windowId(this._activePart); }
	private windowId(part: IEditorPart): number | undefined {
		return this.partWindows.get(part)?.id ?? getWindowId(getWindow(part.domNode));
	}

	/** Resolve the destination before opening or asynchronously loading a preview. */
	getPartForTarget(target: EditorOpenTarget | undefined, windowId?: number): IEditorPart | undefined {
		if (typeof target === 'object') return this.parts.find(part => part.getGroup(target.groupId));
		if (target === 'modalGroup' && windowId !== undefined) return this.parts.find(part => this.windowId(part) === windowId);
		return this._activePart;
	}

	private modalPartInDocument(document: Document): IEditorPart | undefined {
		return this.parts.find(part => part.domNode.ownerDocument === document && part.isModalEditorVisible);
	}
	get domNode(): HTMLElement { return this._activePart.domNode; }
	get groups(): readonly IEditorGroupView[] { return this.parts.flatMap(part => part.groups); }
	get activeGroup(): IEditorGroupView { return this._activePart.activeGroup; }
	get count(): number { return this.groups.length; }
	getGroups(order?: GroupsOrder): readonly IEditorGroupView[] { return this.parts.flatMap(part => part.getGroups(order)); }
	getGroup(id: GroupIdentifier): IEditorGroupView | undefined { return this.groups.find(group => group.id === id); }
	public findGroup(scope: IFindGroupScope, source: IEditorGroup = this.activeGroup): IEditorGroup | undefined {
		const part = this.parts.find(candidate => candidate.groups.some(group => group.id === source.id))!;
		return part.findGroup(scope, source);
	}
	toggleActiveGroupLock(): boolean { return this._activePart.toggleActiveGroupLock(); }
	hasMaximizedGroup(): boolean { return this._activePart.hasMaximizedGroup(); }
	toggleMaximizeGroup(group: IEditorGroup | GroupIdentifier = this.activeGroup): void {
		const id = typeof group === 'number' ? group : group.id;
		this.parts.find(part => part.groups.some(candidate => candidate.id === id))?.toggleMaximizeGroup(group);
	}
	get activeInput(): IResourceEditorInput | undefined { return this._activePart.activeInput; }
	get activePane(): IEditorPane | undefined { return this._activePart.activePane; }
	get isModalEditorVisible(): boolean { return this._activePart.isModalEditorVisible; }
	get canMoveModalEditorToEditorArea(): boolean { return this._activePart.canMoveModalEditorToEditorArea; }
	get modalEditors(): readonly IResourceEditorInput[] { return this._activePart.modalEditors; }
	get editorsMru(): readonly IEditorInstanceIdentifier[] {
		return uniqueEditors([this._activePart, ...this.parts.filter(part => part !== this._activePart)].flatMap(part => part.editorsMru));
	}

	getEditorState(): IEditorPartState { return this._activePart.getEditorState(); }

	saveWorkingSet(name: string): IEditorWorkingSet {
		return this.storeWorkingSet(name, this.createState(name));
	}

	importWorkingSet(name: string, state: unknown): IEditorWorkingSet {
		const lastGroupId = Math.max(0, ...this.groups.map(group => group.id));
		return this.storeWorkingSet(name, parseEditorPartState(state as IEditorPartUIState, lastGroupId));
	}

	private storeWorkingSet(name: string, state: IEditorPartUIState): IEditorWorkingSet {
		const id = generateUuid();
		this.saveWorkingSets([...this.readWorkingSets(), { id, name, state }]);
		return { id, name };
	}

	getWorkingSets(): readonly IEditorWorkingSet[] {
		return this.readWorkingSets().map(({ id, name }) => ({ id, name }));
	}

	async applyWorkingSet(workingSet: IEditorWorkingSet | 'empty', options?: IEditorWorkingSetOptions): Promise<boolean> {
		const state = workingSet === 'empty' ? 'empty' : this.readWorkingSets().find(entry => entry.id === workingSet.id)?.state;
		if (!state) return false;
		await this.applyState(state, options);
		return true;
	}

	deleteWorkingSet(workingSet: IEditorWorkingSet): void {
		const entries = this.readWorkingSets();
		const remaining = entries.filter(entry => entry.id !== workingSet.id);
		if (remaining.length !== entries.length) this.saveWorkingSets(remaining);
	}

	private readWorkingSets(): IEditorWorkingSetState[] {
		const raw = this.storage.get(EditorParts.workingSetsStorageKey, StorageScope.WORKSPACE);
		if (!raw) return [];
		try {
			const data: unknown = JSON.parse(raw);
			if (Array.isArray(data)) {
				return data.filter(entry => entry && typeof entry.id === 'string' && typeof entry.name === 'string' && entry.state && typeof entry.state === 'object');
			}
		} catch { /* Ignore unreadable workspace storage. */ }
		return [];
	}

	private saveWorkingSets(entries: readonly IEditorWorkingSetState[]): void {
		if (entries.length > 0) {
			this.storage.store(EditorParts.workingSetsStorageKey, JSON.stringify(entries), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		} else {
			this.storage.remove(EditorParts.workingSetsStorageKey, StorageScope.WORKSPACE);
		}
	}

	savePartsState(): EditorPartsState {
		const parts = [this.mainPart, ...this.auxiliary.keys()];
		return { version: 1, active: Math.max(0, parts.indexOf(this._activePart)), parts: parts.map(part => part.createState('lastSession', this.getEmptySessionGroups(part).map(group => group.id))), windows: parts.map(part => this.partWindows.get(part)?.createState() ?? null) };
	}

	private getEmptySessionGroups(part: IEditorPart): readonly IEditorGroupView[] {
		if (this.configurationService.getValue<boolean>(EditorCloseEmptyGroupsConfiguration) === false) {
			return [];
		}
		const hasEditors = part.groups.some(group => group.inputs.length > 0);
		// An empty workbench still needs one group, using its saved active identity.
		return part.groups.filter(group => group.inputs.length === 0 && (hasEditors || group !== part.activeGroup));
	}

	async restoreSavedState(shouldRestore: boolean, otherEditorsReady?: Promise<void>, startup?: StartupEditorRestoration): Promise<void> {
		try {
			if (!shouldRestore) return;
			const saved = this.storage.get(EditorParts.stateStorageKey, StorageScope.WORKSPACE);
			if (saved !== undefined) {
				try {
					const state: EditorPartsState = JSON.parse(saved);
					if (otherEditorsReady && state.parts.some(part => part.groups.some(group => group.editors.some(editor =>
						editor.paneId !== CODE_EDITOR_ID && !EditorPanes.canRestoreBeforeExtensions(editor.paneId, editor.input.typeId))))) {
						if (startup) {
							const beforeEditors = startup.beforeEditors;
							startup = { ...startup, beforeEditors: async restoreTargetState => { await beforeEditors(restoreTargetState); await otherEditorsReady; } };
						} else {
							await otherEditorsReady;
							if (this.isDisposed) return;
						}
					}
					await this.restorePartsState(state, startup);
				} catch (error) {
					this.storage.remove(EditorParts.stateStorageKey, StorageScope.WORKSPACE);
					throw error;
				}
			}
		} finally {
			this.hasRestoredState = true;
		}
	}

	pauseStatePersistence(): IDisposable {
		this.statePersistencePauses++;
		return toDisposable(() => { this.statePersistencePauses--; });
	}

	async restorePartsState(state: EditorPartsState, startup?: StartupEditorRestoration): Promise<void> {
		if (state?.version !== 1 || !Array.isArray(state.parts) || state.parts.length === 0 || !Number.isInteger(state.active) || state.active < 0 || state.active >= state.parts.length) {
			throw new TypeError('Invalid saved editor parts state');
		}
		if (state.windows !== undefined && (!Array.isArray(state.windows) || state.windows.length !== state.parts.length || state.windows.some(window => window !== null && !parseAuxiliaryWindowState(JSON.stringify(window))))) throw new TypeError('Invalid saved auxiliary windows');
		const options: IEditorPartStateOptions = { preserveFocus: true, excludeEmptyGroups: this.configurationService.getValue<boolean>(EditorCloseEmptyGroupsConfiguration) !== false };
		if (!startup) await this.mainPart.applyState(state.parts[0]!, options);
		const restoredParts = [this.mainPart];
		for (const [index, workingSet] of state.parts.slice(1).entries()) {
			const savedWindow = state.windows?.[index + 1];
			const windowOptions = savedWindow == null ? undefined : parseAuxiliaryWindowState(JSON.stringify(savedWindow));
			if (savedWindow != null && !windowOptions) throw new TypeError('Invalid saved auxiliary window state');
			const part = await this.createAuxiliaryEditorPart(windowOptions);
			restoredParts.push(part);
			if (!startup) await part.applyState(workingSet, options);
		}
		if (startup) {
			// Native windows can activate when created. Finish creating them before
			// the primary editor accepts input, then load their saved tabs later.
			this.setActivePart(this.mainPart);
			await this.mainPart.applyState(state.parts[0]!, { ...options, startup });
			for (const [index, part] of restoredParts.slice(1).entries()) {
				if (this.isDisposed) return;
				if (this.auxiliary.has(part)) await part.applyState(state.parts[index + 1]!, options);
			}
		}
		const savedPart = restoredParts[state.active]!;
		if (!startup?.hasOpened() && this.parts.includes(savedPart)) this.setActivePart(savedPart);
	}

	async createAuxiliaryEditorPart(options?: AuxiliaryWindowOpenOptions): Promise<IEditorPart> {
		this.assertNotDisposed();
		if (!this.createPart) { throw new Error(localize('workbench.editor.auxiliaryUnavailable', 'Opening an editor in a new window is unavailable in this window.')); }
		const auxiliaryWindow = await this.windows.open({ ...options, stateKey: EditorParts.windowStateStorageKey });
		if (this.isDisposed) {
			auxiliaryWindow.dispose();
			throw new Error('Editor parts were disposed while opening an auxiliary window');
		}
		let creation: AuxiliaryEditorPartCreation;
		try {
			creation = this.createPart(auxiliaryWindow.container);
		} catch (error) {
			auxiliaryWindow[Symbol.dispose]();
			throw error;
		}
		let handle: AuxiliaryEditorPart;
		try {
			handle = this.instantiationService.createInstance(AuxiliaryEditorPart, auxiliaryWindow, creation);
		} catch (error) {
			creation.titlebar.dispose();
			creation.part.dispose();
			for (const resource of creation.resources ?? []) resource.dispose();
			auxiliaryWindow.dispose();
			throw error;
		}
		this.auxiliary.set(creation.part, handle);
		this.partWindows.set(creation.part, auxiliaryWindow);
		this.registerPart(creation.part, auxiliaryWindow);
		this.setActivePart(creation.part);
		this.auxiliaryCreatedEmitter.fire(creation.part);
		return creation.part;
	}

	async openEditorsInNewWindow(editors: readonly IEditorInstanceIdentifier[], mode: 'move' | 'copy'): Promise<IEditorPart | undefined> {
		if (mode === 'copy') editors = editors.filter(editor => {
			const input = this.groups.find(group => group.id === editor.groupId)?.editors.find(candidate => candidate.instanceId === editor.instanceId)?.editor;
			return !((input?.capabilities ?? EditorInputCapabilities.None) & EditorInputCapabilities.Singleton);
		});
		if (editors.length === 0) return undefined;
		const previousActive = this._activePart;
		const target = await this.createAuxiliaryEditorPart();
		try {
			for (const editor of editors) {
				const sourceGroup = this.groups.find(group => group.id === editor.groupId);
				// Opening the popup is asynchronous. Keep the invocation's selection,
				// but skip instances closed or replaced before the popup became ready.
				const current = sourceGroup?.editors.find(candidate => candidate.instanceId === editor.instanceId);
				if (!sourceGroup || !current) continue;
				if (mode === 'move') {
					await sourceGroup.moveEditorTo(current.editor, target.activeGroup, target.activeGroup.inputs.length);
				} else {
					const viewState = sourceGroup.saveEditorViewState(current.editor);
					await target.activeGroup.openEditor(current.editor, { pinned: true, preferredEditorId: current.paneId });
					if (current.isSticky) target.activeGroup.stickEditor(current.editor);
					target.activeGroup.restoreEditorViewState(current.editor, viewState);
				}
			}
			if (target.activeGroup.inputs.length === 0) {
				await this.closeAuxiliaryEditorPart(target);
				return undefined;
			}
			this.setActivePart(target);
			target.focus();
			return target;
		} catch (error) {
			// A partial move must keep the transferred editors reachable; copies
			// can be closed because their source instances still own the content.
			if (mode === 'copy' || target.activeGroup.inputs.length === 0) {
				await this.closeAuxiliaryEditorPart(target);
				this.setActivePart(previousActive);
			}
			throw error;
		}
	}

	closeAuxiliaryEditorPart(part: IEditorPart): Promise<boolean> {
		const pending = this.closingAuxiliary.get(part);
		if (pending) return pending;
		const closing = this.prepareAuxiliaryClose(part).finally(() => this.closingAuxiliary.delete(part));
		this.closingAuxiliary.set(part, closing);
		return closing;
	}

	private getReturnGroup(): IEditorGroupView {
		const recentGroups = this.mainPart.editorsMru.map(editor => editor.groupId);
		return recentGroups.map(id => this.mainPart.groups.find(group => group.id === id)).find(group => group && !group.isLocked)
			?? this.mainPart.groups.find(group => !group.isLocked)
			?? this.mainPart.addGroup(this.mainPart.activeGroup.id, GroupDirection.RIGHT);
	}

	private getAuxiliaryMoveVeto(part: IEditorPart, target?: IEditorGroupView) {
		return getEditorMoveVeto([part], () => target ??= this.getReturnGroup());
	}

	private async prepareAuxiliaryClose(part: IEditorPart): Promise<boolean> {
		if (!this.auxiliary.has(part)) return false;
		// Leave the modal intact when a tab already prevents the window from closing.
		if (part.isModalEditorVisible && this.getAuxiliaryMoveVeto(part)) return false;
		if (!await part.closeModalEditors() || this.isDisposed || !this.auxiliary.has(part) || part.isModalEditorVisible) return false;
		const target = this.getReturnGroup();
		const veto = this.getAuxiliaryMoveVeto(part, target);
		if (veto) {
			part.activateEditorIdentifier(veto.editor);
			return false;
		}
		const editors = part.groups.flatMap(group => group.editors.map(({ editor, isDirty }) => ({ group, editor, isDirty })));
		for (const { group, editor, isDirty } of editors) {
			if (this.isDisposed || !this.auxiliary.has(part) || part.isModalEditorVisible) return false;
			if (isDirty) {
				await group.moveEditorTo(editor, target, target.inputs.length);
			} else {
				await group.closeEditor(editor, { skipConfirmation: true, reason: 'move' });
			}
		}
		if (part.isModalEditorVisible || part.groups.some(group => group.inputs.length > 0)) return false;
		this.removeAuxiliaryPart(part);
		this.mainPart.focus();
		return true;
	}

	async openEditor(input: IResourceEditorInput, options?: EditorOpenOptions, target?: EditorOpenTarget): Promise<IEditorPane> {
		const origin = this.getPartForTarget(target, options?.modal?.windowId);
		if (!origin) throw new EditorOpenSupersededError(input);
		const previousPart = this._activePart;
		const owner = (input.capabilities ?? EditorInputCapabilities.None) & EditorInputCapabilities.Singleton
			? this.findPartForInput(input) : undefined;
		let part = origin;
		if (owner) {
			part = owner;
			target = this.matchesModal(owner, input) ? 'modalGroup' : undefined;
		} else if (typeof target !== 'object') {
			const windowPart = this.windowParts.get(origin)?.();
			const fallback = this.embedded.has(origin) ? this.mainPart : origin;
			part = target === 'modalGroup'
				? this.modalPartInDocument(origin.domNode.ownerDocument) ?? windowPart ?? fallback
				: windowPart ?? [...this.embedded].find(([, registration]) => registration.accepts(input))?.[0] ?? fallback;
		}
		if (target === 'modalGroup' && origin.domNode.ownerDocument !== previousPart.domNode.ownerDocument) {
			options = { ...options, preserveFocus: true };
		} else if (target !== 'modalGroup') {
			// A chat window may contain several editor parts sharing one modal surface.
			const modal = this.modalPartInDocument(part.domNode.ownerDocument);
			if (modal && modal !== part && !await modal.closeModalEditors()) throw new EditorOpenSupersededError(input);
		}
		const pane = await part.openEditor(input, options, target);
		this.embedded.get(part)?.reveal();
		// An explicit open can target a tab already selected by a background open.
		if (!options?.preserveFocus && !options?.inactive
			&& this._activePart === previousPart && this.parts.includes(part) && part.activePane === pane) {
			this.setActivePart(part);
			if (owner && owner.domNode.ownerDocument !== previousPart.domNode.ownerDocument) getWindow(owner.domNode).focus();
		}
		return pane;
	}

	public addGroup(location: IEditorGroup | GroupIdentifier, direction: GroupDirection): IEditorGroupView {
		const id = typeof location === 'number' ? location : location.id;
		return this.parts.find(part => part.getGroup(id))!.addGroup(id, direction);
	}
	public removeGroup(group: IEditorGroup | GroupIdentifier): Promise<boolean> {
		const id = typeof group === 'number' ? group : group.id;
		return this.parts.find(part => part.groups.some(group => group.id === id))?.removeGroup(id) ?? Promise.resolve(true);
	}
	public activateGroup(group: IEditorGroup | GroupIdentifier): IEditorGroup {
		const id = typeof group === 'number' ? group : group.id;
		const part = this.parts.find(part => part.getGroup(id));
		if (!part) throw new RangeError(`Editor group is not open: ${id}`);
		const active = part.activateGroup(id);
		this.setActivePart(part);
		return active;
	}
	public isGroupVisible(id: GroupIdentifier): boolean {
		return this.parts.find(part => part.groups.some(group => group.id === id))!.isGroupVisible(id);
	}
	public setGroupVisible(id: GroupIdentifier, visible: boolean): void {
		this.parts.find(part => part.groups.some(group => group.id === id))!.setGroupVisible(id, visible);
	}

	activateEditor(input: IResourceEditorInput): IEditorPane {
		const part = this.findPartForInput(input) ?? this._activePart;
		this.setActivePart(part);
		return part.activateEditor(input);
	}

	activateEditorIdentifier(identifier: IEditorInstanceIdentifier): IEditorPane | undefined {
		const part = this.parts.find(candidate => candidate.groups.some(group => group.id === identifier.groupId));
		if (!part) return undefined;
		this.setActivePart(part);
		return part.activateEditorIdentifier(identifier);
	}

	activateEditorMru(offset: number): IEditorPane | undefined {
		if (!Number.isInteger(offset) || offset === 0) throw new TypeError('Editor MRU offset must be a non-zero integer');
		const editors = this.editorsMru;
		if (editors.length === 0) return undefined;
		const index = rot(offset, editors.length);
		return this.activateEditorIdentifier(editors[index]!);
	}

	async closeEditor(input: IResourceEditorInput): Promise<boolean> {
		const part = this.findPartForInput(input) ?? this._activePart;
		return part.closeEditor(input);
	}

	closeModalEditors(): Promise<boolean> { return this._activePart.closeModalEditors(); }

	async replaceEditorResource(source: IEditorGroupView, input: IResourceEditorInput, replacement: IResourceEditorInput): Promise<void> {
		const key = editorInputKey(input);
		const groups = this.groups.filter(group => group.inputs.some(candidate => editorInputKey(candidate) === key));
		if (!groups.includes(source)) throw new RangeError(`Editor is not open in its source group: ${input.resource}`);
		const activePart = this._activePart;
		for (const group of groups) {
			if (group !== source) await group.replaceEditor(input, replacement);
		}
		await source.replaceEditor(input, replacement);
		this.setActivePart(activePart);
	}

	closeEditorIdentifier(identifier: IEditorInstanceIdentifier): Promise<boolean> {
		const part = this.parts.find(candidate => candidate.groups.some(group => group.id === identifier.groupId));
		return part?.closeEditorIdentifier(identifier) ?? Promise.resolve(false);
	}

	private getClosingEditors(options: EditorCloseAllOptions): IEditorIdentifier[] {
		return this.parts.flatMap(part => [
			...part.modalEditors.map(editor => ({ editor, groupId: -1 })),
			...part.groups.flatMap(group => group.inputs.filter(input => !options.excludeSticky || !group.isSticky(input)).map(editor => ({ editor, groupId: group.id }))),
		]);
	}

	async confirmCloseAllEditors(options: EditorCloseAllOptions = {}, closingEditors: readonly IEditorIdentifier[] = this.getClosingEditors(options)): Promise<boolean> {
		for (const part of this.parts) if (!await part.confirmCloseAllEditors(options, closingEditors)) return false;
		return true;
	}

	async closeAllEditors(options: EditorCloseAllOptions = {}, closingEditors: readonly IEditorIdentifier[] = this.getClosingEditors(options)): Promise<boolean> {
		const discards = options.discards ?? new EditorCloseDiscards();
		if (!options.skipConfirmation && !await this.confirmCloseAllEditors({ ...options, discards }, closingEditors)) return false;
		for (const part of this.parts) {
			if (!await part.closeAllEditors({ ...options, skipConfirmation: true, discards }, closingEditors)) return false;
		}
		if (options.reason === 'reset') {
			for (const part of [...this.auxiliary.keys()]) this.removeAuxiliaryPart(part);
			this.setActivePart(this.mainPart);
		}
		return true;
	}

	moveActiveEditorTo(target: IEditorPart): Promise<boolean> {
		return this._activePart.moveActiveEditorTo(target === this ? this._activePart : target);
	}

	saveActiveEditor(): Promise<void> { return this._activePart.saveActiveEditor(); }
	setContent(content: Element): Promise<void> { return this._activePart.setContent(content); }
	splitActiveGroup(direction: Direction): Promise<void> { return this._activePart.splitActiveGroup(direction); }
	splitActiveGroupHorizontal(): Promise<void> { return this._activePart.splitActiveGroupHorizontal(); }
	splitActiveGroupVertical(): Promise<void> { return this._activePart.splitActiveGroupVertical(); }
	splitEditors(groupId: GroupIdentifier, inputs: readonly IResourceEditorInput[], direction: Direction): Promise<void> {
		const part = this.parts.find(candidate => candidate.groups.some(group => group.id === groupId));
		if (!part) throw new RangeError(`Editor group is not open: ${groupId}`);
		return part.splitEditors(groupId, inputs, direction);
	}
	getEditorPaneChoices(input?: IResourceEditorInput, options?: { readonly includeExplicit?: boolean; }): readonly IEditorPaneDescriptor[] {
		return this._activePart.getEditorPaneChoices(input, options);
	}
	reopenActiveEditorWith(preferredEditorId: string, preserveFocus?: boolean): Promise<IEditorPane | undefined> { return this._activePart.reopenActiveEditorWith(preferredEditorId, preserveFocus); }
	createState(id: string, excludedGroups?: readonly GroupIdentifier[]): IEditorPartUIState { return this._activePart.createState(id, excludedGroups); }
	applyState(workingSet: EditorPartStateTarget, options?: IEditorPartStateOptions): Promise<void> { return this._activePart.applyState(workingSet, options); }
	layout(dimension: IDimension): void { this.mainPart.layout(dimension); }
	focus(): void { this._activePart.focus(); }

	private registerPart(part: IEditorPart, auxiliaryWindow?: IAuxiliaryWindow, embedded = false): void {
		const listeners = new DisposableStore();
		listeners.add(part.onDidChangeEditors(event => {
			if (isActivationEvent(event) || (event.kind === 'modalEditorChanged' && event.visible
				&& part.domNode.ownerDocument === this._activePart.domNode.ownerDocument)) {
				// A tab activation can change the window without changing its local active group.
				this.setActivePart(part, event.kind !== 'activeGroupChanged');
			}
			this.editorChangeEmitter.fire(event);
		}));
		listeners.add(addDisposableListener(part.domNode, 'focusin', () => this.setActivePart(part)));
		// Window chrome and shortcuts can receive focus without focusing the editor DOM.
		if (!embedded) {
			for (const event of ['focus', 'keydown', 'pointerdown'] as const) {
				listeners.add(addDisposableListener(getWindow(part.domNode), event, e => {
					const target = event === 'focus' ? part.domNode.ownerDocument.activeElement : e.target;
					if (part === this.mainPart && this.embedded.size > 0) {
						const focused = [this.mainPart, ...this.embedded.keys()].find(candidate => candidate.domNode.contains(target as Node));
						if (focused || this.isWindowEditorPart(this._activePart)) this.setActivePart(focused ?? this.mainPart);
						return;
					}
					if ([...this.embedded.keys()].some(candidate => candidate.domNode.contains(target as Node))) { return; }
					this.setActivePart(part);
				}, true));
			}
		}
		if (auxiliaryWindow) listeners.add(addDisposableListener(auxiliaryWindow.container, 'focusin', () => this.setActivePart(part)));
		if (auxiliaryWindow) listeners.add(bindEditorPartsToWindow(auxiliaryWindow, {
			shouldPrepareClose: () => !this.isDisposed,
			getMoveVeto: () => this.getAuxiliaryMoveVeto(part),
			prepareClose: () => this.closeAuxiliaryEditorPart(part),
			onDidClose: () => {
				if (!this.isDisposed) void this.returnEditorsToMainPart(part);
			},
		}));
		this.partListeners.set(part, listeners);
	}

	private async returnEditorsToMainPart(part: IEditorPart): Promise<void> {
		const activeGroup = part.activeGroup;
		const activeInput = activeGroup.activeInput;
		const editors = part.groups.flatMap(group => group.editors.filter(editor => editor.isDirty).map(({ editor }) => ({ group, input: editor })));
		const active = editors.find(editor => editor.group === activeGroup && editor.input === activeInput);
		try {
			for (const editor of editors) {
				if (editor === active) continue;
				await editor.group.moveEditorTo(editor.input, this.mainPart.activeGroup, this.mainPart.activeGroup.inputs.length);
			}
			if (active) await active.group.moveEditorTo(active.input, this.mainPart.activeGroup, this.mainPart.activeGroup.inputs.length);
		} catch (error) {
			onUnexpectedError(error);
		} finally {
			this.removeAuxiliaryPart(part);
			this.mainPart.focus();
		}
	}

	private removeAuxiliaryPart(part: IEditorPart): void {
		if (!this.auxiliary.has(part)) return;
		this.partWindows.delete(part);
		this.partListeners.deleteAndDispose(part);
		this.auxiliary.deleteAndDispose(part);
		if (this._activePart === part) this.setActivePart(this.mainPart);
	}

	private setActivePart(part: IEditorPart, publish = true): void {
		if (this._activePart === part) return;
		this._activePart = part;
		if (publish) this.editorChangeEmitter.fire(Object.freeze({ kind: 'activeGroupChanged', groupId: part.activeGroup.id }));
	}

	protected findPartForInput(input: IResourceEditorInput): IEditorPart | undefined {
		if (this._activePart.modalEditors.includes(input)) return this._activePart;
		const parts = this.parts;
		const exact = parts.find(part => part.modalEditors.includes(input));
		if (exact) return exact;
		const key = editorInputKey(input);
		return parts.find(part => this.matchesModal(part, input) || part.groups.some(group => group.inputs.some(candidate => {
			if (candidate instanceof EditorInput) return candidate.matches(input);
			if (input instanceof EditorInput) return input.matches(candidate);
			return editorInputKey(candidate) === key;
		})));
	}

	private matchesModal(part: IEditorPart, input: IResourceEditorInput): boolean {
		return part.modalEditors.some(candidate => editorInputKey(candidate) === editorInputKey(input));
	}
}

function isActivationEvent(event: IEditorPartChangeEvent): boolean {
	return event.kind === 'activeGroupChanged'
		|| (event.kind === 'groupChanged' && event.event.kind === 'activeEditorChanged' && !event.event.preserveFocus);
}

function uniqueEditors(editors: readonly IEditorInstanceIdentifier[]): readonly IEditorInstanceIdentifier[] {
	const ids = new Set<string>();
	return editors.filter(editor => {
		if (ids.has(editor.instanceId)) return false;
		ids.add(editor.instanceId);
		return true;
	});
}
