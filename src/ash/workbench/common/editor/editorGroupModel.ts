import { validateJsonValue, type JsonValue } from '../../../base/common/jsonValue.js';
import { isSerializedEditorInput, migrateLegacyEditorId, UnknownEditorInputSerializerError, EditorInputCapabilities, type IResourceEditorInput, type IEditorFactoryRegistry, type IEditorInstanceIdentifier, type EditorCloseReason, type GroupIdentifier, type EditorInstanceId } from '../editor.js';
import { extUri, type IExtUri } from '../../../base/common/resources.js';
import { EditorInput } from './editorInput.js';

/** Observable state of one editor instance without exposing its browser pane. */
export interface IEditorInstanceState extends IEditorInstanceIdentifier {
	readonly index: number;
	readonly isActive: boolean;
	readonly isPreview: boolean;
	readonly isSticky: boolean;
	readonly isDirty: boolean;
	readonly canRevert: boolean;
	readonly hasExternalChange: boolean;
}

/** Ordered editor state owned by one Workbench editor group. */
export interface IEditorGroupState {
	readonly id: GroupIdentifier;
	readonly editors: readonly IEditorInstanceState[];
	readonly activeEditorInstanceId: EditorInstanceId | undefined;
}

export type IGroupModelChangeEvent =
	| (IEditorInstanceState & { readonly kind: 'editorOpened'; })
	| (IEditorInstanceState & { readonly kind: 'editorClosed'; readonly reason: EditorCloseReason; })
	| ((IEditorInstanceState | { readonly editor: undefined; }) & {
		readonly kind: 'activeEditorChanged';
		/** The tab selection can change while another editor part remains active. */
		readonly preserveFocus?: true;
	})
	| (IEditorInstanceState & { readonly kind: 'editorMoved'; readonly previousIndex: number; })
	| (IEditorInstanceState & { readonly kind: 'editorStateChanged'; readonly dirtyOnly?: true; });

export interface ISerializedEditorInput {
	readonly typeId: string;
	readonly value: unknown;
}

/** Pane-owned, JSON-safe state scoped to one concrete editor instance. */
export interface ISerializedEditorViewState {
	readonly typeId: string;
	readonly value: JsonValue;
}

export interface ISerializedEditorGroupEntry {
	readonly input: ISerializedEditorInput;
	/** Reopening a source with another view does not change its resource input identity. */
	readonly paneId?: string;
	readonly preview: boolean;
	readonly sticky?: boolean;
	readonly viewState?: ISerializedEditorViewState;
}

/** A document owner's groups and selection, independent of grid geometry. */
export interface ISerializedEditorGroups {
	readonly id: string;
	readonly activeGroupIndex: number;
	readonly groups: readonly ISerializedEditorGroupModel[];
}

export interface ISerializedEditorGroupModel {
	/** Stable identity used by the serialized two-dimensional layout tree. */
	readonly id?: number;
	readonly locked?: boolean;
	readonly editors: readonly ISerializedEditorGroupEntry[];
	readonly activeEditorIndex: number;
	/** Legacy horizontal-layout ratio retained for backward compatibility. */
	readonly size: number;
}

/** Validate stored tab metadata before any live editor is closed or replaced. */
export function parseSerializedEditorGroup(group: ISerializedEditorGroupModel): ISerializedEditorGroupModel {
	if (!group || typeof group !== 'object' || !Array.isArray(group.editors) || !Number.isInteger(group.activeEditorIndex) || group.activeEditorIndex < -1 || group.activeEditorIndex >= group.editors.length || (group.locked !== undefined && typeof group.locked !== 'boolean') || !Number.isFinite(group.size) || group.size < 0) {
		throw new TypeError('Invalid editor group working set');
	}
	for (const editor of group.editors) {
		if (!editor || typeof editor !== 'object' || typeof editor.preview !== 'boolean' || (editor.sticky !== undefined && typeof editor.sticky !== 'boolean') || (editor.sticky === true && editor.preview) || !isSerializedEditorInput(editor.input)) {
			throw new TypeError('Invalid editor working set entry');
		}
		if (editor.paneId !== undefined && (typeof editor.paneId !== 'string' || !editor.paneId.trim() || editor.paneId.length > 256)) {
			throw new TypeError('Invalid editor working set pane ID');
		}
		if (editor.viewState !== undefined) {
			if (!editor.viewState || typeof editor.viewState !== 'object' || typeof editor.viewState.typeId !== 'string' || !/^[A-Za-z][A-Za-z0-9._-]{0,127}$/u.test(editor.viewState.typeId) || !('value' in editor.viewState)) {
				throw new TypeError('Invalid editor working set view state');
			}
			validateJsonValue(editor.viewState.value, { path: 'editor working set view state' });
		}
	}
	return {
		...group,
		editors: group.editors.map(editor => {
			const paneId = migrateLegacyEditorId(editor.paneId);
			return paneId === editor.paneId ? editor : { ...editor, paneId };
		}),
	};
}

export interface IEditorGroupModelEntry {
	readonly input: IResourceEditorInput;
	readonly instanceId: EditorInstanceId;
	readonly preview: boolean;
	readonly sticky: boolean;
}

interface EditorEntry {
	input: IResourceEditorInput;
	readonly instanceId: EditorInstanceId;
	preview: boolean;
	sticky: boolean;
}

export interface IEditorOpenOptions {
	readonly pinned?: boolean;
	readonly index?: number;
	/** Moving a tab keeps its identity across groups; newly opened tabs allocate their own. */
	readonly instanceId?: EditorInstanceId;
}

export interface IEditorOpenResult {
	readonly editor: IEditorGroupModelEntry;
	readonly replaced: IEditorGroupModelEntry | undefined;
}

/** Owns tab order and selection; panes and their resources belong to the group view. */
export class EditorGroupModel {
	public readonly id: GroupIdentifier;
	private readonly editors: EditorEntry[] = [];
	private readonly selection = new Set<EditorInstanceId>();
	private readonly recentEditors: EditorInstanceId[] = [];
	private active: EditorEntry | undefined;
	private selectionAnchor: EditorInstanceId | undefined;
	private locked = false;

	constructor(id?: GroupIdentifier, public readonly editorLimit?: 1, private readonly resourceIdentity: IExtUri = extUri) {
		this.id = id ?? ++editorGroupId;
		editorGroupId = Math.max(editorGroupId, this.id);
	}

	serialize(registry: IEditorFactoryRegistry, size: number, getView: (input: IResourceEditorInput) => Pick<ISerializedEditorGroupEntry, 'paneId' | 'viewState'>): ISerializedEditorGroupModel {
		return Object.freeze({
			id: this.id,
			locked: this.locked,
			editors: Object.freeze(this.editors.map(({ input, preview, sticky }) => Object.freeze({
				input: registry.serialize(input),
				preview,
				sticky,
				...getView(input),
			}))),
			activeEditorIndex: this.active ? this.editors.indexOf(this.active) : -1,
			size,
		});
	}

	/** A missing contribution only invalidates the tab it owns. */
	static deserializeEditor(registry: IEditorFactoryRegistry, entry: ISerializedEditorGroupEntry): IResourceEditorInput | undefined {
		try {
			return registry.deserialize(entry.input);
		} catch (error) {
			if (error instanceof UnknownEditorInputSerializerError) return undefined;
			throw error;
		}
	}

	public get entries(): readonly IEditorGroupModelEntry[] {
		return this.editors;
	}

	public get activeEditor(): IResourceEditorInput | undefined {
		return this.active?.input;
	}

	public get activeEditorInstanceId(): EditorInstanceId | undefined {
		return this.active?.instanceId;
	}

	public get previewEditor(): IResourceEditorInput | undefined {
		return this.editors.find(editor => editor.preview)?.input;
	}

	public get selectedEditors(): readonly IResourceEditorInput[] {
		return this.editors.filter(editor => this.selection.has(editor.instanceId)).map(editor => editor.input);
	}

	public get selectedEditorIds(): ReadonlySet<EditorInstanceId> {
		return this.selection;
	}

	public get isLocked(): boolean {
		return this.locked;
	}

	private get stickyCount(): number {
		return this.editors.filter(editor => editor.sticky).length;
	}

	public setLocked(locked: boolean): void {
		this.locked = locked;
	}

	public getEditors(): readonly IResourceEditorInput[] {
		return this.editors.map(editor => editor.input);
	}

	public indexOf(input: IResourceEditorInput): number {
		const key = this.resourceIdentity.getComparisonKey(input.resource);
		return this.editors.findIndex(editor => {
			if (editor.input instanceof EditorInput) {
				return editor.input.matches(input, this.resourceIdentity);
			}
			if (input instanceof EditorInput) {
				return input.matches(editor.input, this.resourceIdentity);
			}
			return editor.input.editorId === input.editorId && this.resourceIdentity.getComparisonKey(editor.input.resource) === key;
		});
	}

	public findEditor(input: IResourceEditorInput): IEditorGroupModelEntry | undefined {
		return this.editors[this.indexOf(input)];
	}

	public isPinned(input: IResourceEditorInput): boolean {
		return this.findEditor(input)?.preview === false;
	}

	public isSticky(input: IResourceEditorInput): boolean {
		return this.findEditor(input)?.sticky === true;
	}

	public openEditor(input: IResourceEditorInput, options: IEditorOpenOptions = {}): IEditorOpenResult {
		const existing = this.editors[this.indexOf(input)];
		const replaced = this.getEditorToReplace(input, options);
		const editor: EditorEntry = {
			// A matching live input carries its pane's references and close handler.
			input: existing?.input instanceof EditorInput ? existing.input : input,
			instanceId: existing?.instanceId ?? options.instanceId ?? nextEditorInstanceId(),
			preview: options.pinned === false && !existing?.sticky,
			sticky: existing?.sticky ?? false,
		};
		if (replaced) {
			if (replaced.instanceId !== editor.instanceId) {
				const recentIndex = this.recentEditors.indexOf(replaced.instanceId);
				if (recentIndex >= 0) { this.recentEditors.splice(recentIndex, 1); }
			}
			this.editors[this.editors.indexOf(replaced)] = editor;
			this.selection.delete(replaced.instanceId);
			if (this.active === replaced) {
				this.active = undefined;
			}
		} else {
			const index = options.index === undefined ? this.editors.length : Math.min(Math.max(this.stickyCount, options.index), this.editors.length);
			this.editors.splice(index, 0, editor);
		}
		return { editor, replaced };
	}

	/** Opening confirmation and pane commit must agree on which input the limit can evict. */
	public getEditorToReplace(input: IResourceEditorInput, options: IEditorOpenOptions = {}): IEditorGroupModelEntry | undefined {
		const existing = this.findEditor(input);
		if (existing) {
			return existing;
		}
		if (this.editorLimit === 1) {
			const excluded = (candidate: IResourceEditorInput): boolean =>
				((candidate.capabilities ?? EditorInputCapabilities.None) & EditorInputCapabilities.ExcludeFromEditorLimit) !== 0;
			return excluded(input) ? undefined : this.editors.find(editor => !excluded(editor.input));
		}
		return options.pinned === false ? this.editors.find(editor => editor.preview) : undefined;
	}

	public updateEditor(input: IResourceEditorInput, options: IEditorOpenOptions): void {
		const editor = this.requireEditor(input);
		if (!(editor.input instanceof EditorInput)) editor.input = input;
		if (options.pinned === true) {
			editor.preview = false;
		}
		if (options.index !== undefined) {
			this.moveEditor(input, options.index);
		}
	}

	public pin(input: IResourceEditorInput): void {
		this.requireEditor(input).preview = false;
	}

	public stick(input: IResourceEditorInput): void {
		const editor = this.requireEditor(input);
		editor.sticky = true;
		editor.preview = false;
		this.moveEditor(input, this.stickyCount - 1);
	}

	public unstick(input: IResourceEditorInput): void {
		const editor = this.requireEditor(input);
		editor.sticky = false;
		this.moveEditor(input, this.stickyCount);
	}

	public moveEditor(input: IResourceEditorInput, index: number): void {
		const editor = this.requireEditor(input);
		this.editors.splice(this.editors.indexOf(editor), 1);
		const target = Math.min(Math.max(editor.sticky ? 0 : this.stickyCount, index), editor.sticky ? this.stickyCount : this.editors.length);
		this.editors.splice(target, 0, editor);
	}

	public clearActive(): void {
		this.active = undefined;
		this.selection.clear();
		this.selectionAnchor = undefined;
	}

	public setActive(input: IResourceEditorInput): boolean {
		const editor = this.requireEditor(input);
		const changed = this.active !== editor;
		this.active = editor;
		const recentIndex = this.recentEditors.indexOf(editor.instanceId);
		if (recentIndex >= 0) { this.recentEditors.splice(recentIndex, 1); }
		this.recentEditors.unshift(editor.instanceId);
		this.selection.clear();
		this.selection.add(editor.instanceId);
		this.selectionAnchor = editor.instanceId;
		return changed;
	}

	public setSelection(input: IResourceEditorInput, modifiers: { readonly toggle: boolean; readonly range: boolean; }): void {
		const editor = this.requireEditor(input);
		if (modifiers.range) {
			const anchor = this.editors.findIndex(candidate => candidate.instanceId === this.selectionAnchor);
			const target = this.editors.indexOf(editor);
			const start = anchor < 0 ? target : Math.min(anchor, target);
			const end = anchor < 0 ? target : Math.max(anchor, target);
			if (!modifiers.toggle) {
				this.selection.clear();
			}
			for (let index = start; index <= end; index++) {
				this.selection.add(this.editors[index]!.instanceId);
			}
			return;
		}
		if (this.selection.has(editor.instanceId) && this.selection.size > 1) {
			this.selection.delete(editor.instanceId);
		} else {
			this.selection.add(editor.instanceId);
		}
		this.selectionAnchor = editor.instanceId;
	}

	/** Predict focus for the surviving tabs without mutating selection or recency. */
	public getActiveEditorIn(inputs: readonly IResourceEditorInput[], focusRecentEditorAfterClose: boolean): IResourceEditorInput | undefined {
		if (inputs.length <= 1) return inputs[0];
		if (!this.active || inputs.includes(this.active.input)) return this.active?.input;
		const keep = new Set(inputs);
		const editors = this.editors.filter(entry => keep.has(entry.input));
		const ids = new Set(editors.map(entry => entry.instanceId));
		const recent = focusRecentEditorAfterClose ? this.recentEditors.find(id => ids.has(id)) : undefined;
		const index = this.editors.slice(0, this.editors.indexOf(this.active)).filter(entry => keep.has(entry.input)).length;
		return editorAfterClose(editors, index, recent);
	}

	public closeEditor(input: IResourceEditorInput, focusRecentEditorAfterClose = true): IResourceEditorInput | undefined {
		const editor = this.requireEditor(input);
		const index = this.editors.indexOf(editor);
		this.editors.splice(index, 1);
		const recentIndex = this.recentEditors.indexOf(editor.instanceId);
		if (recentIndex >= 0) { this.recentEditors.splice(recentIndex, 1); }
		this.selection.delete(editor.instanceId);
		if (this.active === editor) { this.active = undefined; }
		if (this.selectionAnchor === editor.instanceId) {
			this.selectionAnchor = this.active?.instanceId;
		}
		if (this.selection.size === 0 && this.active) {
			this.selection.add(this.active.instanceId);
			this.selectionAnchor = this.active.instanceId;
		}
		return editorAfterClose(this.editors, index, focusRecentEditorAfterClose ? this.recentEditors[0] : undefined);
	}

	private requireEditor(input: IResourceEditorInput): EditorEntry {
		const editor = this.editors[this.indexOf(input)];
		if (!editor) {
			throw new RangeError(`Editor is not open in this group: ${input.resource}`);
		}
		return editor;
	}
}

function editorAfterClose(editors: readonly EditorEntry[], index: number, recent: EditorInstanceId | undefined): IResourceEditorInput | undefined {
	const next = recent === undefined ? undefined : editors.find(candidate => candidate.instanceId === recent);
	return (next ?? editors[index] ?? editors[index - 1])?.input;
}

let editorGroupId = 0;
let editorInstanceId = 0;

function nextEditorInstanceId(): EditorInstanceId {
	return `editor-instance-${++editorInstanceId}`;
}
