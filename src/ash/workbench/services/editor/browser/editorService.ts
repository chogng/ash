import type { IEditorIdentifier, IEditorPane, IResourceEditorInput } from '../../../common/editor.js';
import { Schemas } from '../../../../base/common/network.js';
import { EditorOpenSource } from '../../../../platform/editor/common/editor.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import type { IEditorPart } from '../../../browser/parts/editor/editorPart.js';
import type { IEditorPartsService } from '../../../browser/parts/editor/editorParts.js';
import type { EditorOpenOptions, EditorOpenTarget, IEditorService, ISaveAllEditorsOptions, ISaveEditorsOptions, ISaveEditorsResult } from '../common/editorService.js';
import { findGroup } from '../common/editorGroupFinder.js';
import type { EditorPartChangeEvent, EditorPartState } from '../common/editorState.js';

/** Projects the Editor Part into the resource-oriented Workbench editor contract. */
export class EditorService extends Disposable implements IEditorService {
	declare readonly _serviceBrand: undefined;
	private readonly activeEditorChangeEmitter = this._register(new Emitter<void>());
	private readonly visibleEditorsChangeEmitter = this._register(new Emitter<void>());
	private activeEditorSignature: string;
	private visibleEditorSignature: string;
	private lastVisiblePanes: readonly IEditorPane[];
	private pendingOpens = 0;
	private pendingOpensFinished: DeferredPromise<void> | undefined;

	readonly onDidActiveEditorChange = this.activeEditorChangeEmitter.event;
	readonly onDidVisibleEditorsChange = this.visibleEditorsChangeEmitter.event;

	constructor(
		private readonly editorPart: IEditorPart & Partial<Pick<IEditorPartsService, 'mainPart' | 'parts' | 'activeWindowId'>>,
		private readonly startupRestoration?: Promise<void>,
		private readonly prepareUserOpen?: (input: IResourceEditorInput, options: EditorOpenOptions) => string | Promise<void> | undefined,
		private readonly openStartupEditor?: (input: IResourceEditorInput, options: EditorOpenOptions, target?: EditorOpenTarget) => Promise<IEditorPane | undefined>,
	) {
		super();
		this.activeEditorSignature = this.getActiveEditorSignature();
		this.visibleEditorSignature = this.getVisibleEditorSignature();
		this.lastVisiblePanes = this.visibleEditorPanes;
		this._register(editorPart.onDidChangeEditors(() => this.publishState()));
		this._register(toDisposable(() => { void this.pendingOpensFinished?.complete(); }));
	}

	get onDidChangeEditors(): Event<EditorPartChangeEvent> {
		return this.editorPart.onDidChangeEditors;
	}

	getEditorState(): EditorPartState {
		return this.editorPart.getEditorState();
	}

	get activeEditor(): IResourceEditorInput | undefined {
		return this.editorPart.activeInput;
	}

	get activeEditorPane(): IEditorPane | undefined {
		return this.editorPart.activePane;
	}

	private get visibleModalParts(): readonly IEditorPart[] {
		const parts = this.editorPart.parts ?? [this.editorPart];
		return parts.filter(part => part.isModalEditorVisible);
	}

	get visibleEditors(): readonly IResourceEditorInput[] {
		const editors = this.editorPart.groups.flatMap(group => this.editorPart.isGroupVisible(group.id) && group.activeInput ? [group.activeInput] : []);
		for (const part of this.visibleModalParts) if (part.activeInput) editors.unshift(part.activeInput);
		return Object.freeze(editors);
	}

	get visibleEditorPanes(): readonly IEditorPane[] {
		const panes = this.editorPart.groups.flatMap(group => this.editorPart.isGroupVisible(group.id) && group.activePane ? [group.activePane] : []);
		for (const part of this.visibleModalParts) if (part.activePane) panes.unshift(part.activePane);
		return panes;
	}

	/** Lets background Workbench work yield to editor opens already in flight. */
	whenPendingOpensFinish(): Promise<void> {
		if (this.isDisposed || this.pendingOpens === 0) return Promise.resolve();
		return (this.pendingOpensFinished ??= new DeferredPromise<void>()).p;
	}

	async openEditor(input: IResourceEditorInput, options?: EditorOpenOptions, target?: EditorOpenTarget): Promise<IEditorPane | undefined> {
		if (this.isDisposed) return;
		if (options?.onlyWhenEmpty) {
			// Embedded parts such as Chat have their own startup content.
			const main = this.editorPart.mainPart ?? this.editorPart;
			if (this.pendingOpens > 0 || main.isModalEditorVisible || main.groups.some(group => group.activeInput && main.isGroupVisible(group.id))) return;
		}
		this.pendingOpens++;
		try {
			if (options?.source === EditorOpenSource.USER && this.startupRestoration) {
				if (target === 'modalGroup' && options.modal?.windowId === undefined && this.editorPart.activeWindowId !== undefined) {
					options = { ...options, modal: { ...options.modal, windowId: this.editorPart.activeWindowId } };
				}
				const startupPane = await this.openStartupEditor?.(input, options, target);
				if (this.isDisposed) return;
				if (startupPane) {
					if (!options.preserveFocus) this.editorPart.focus();
					return startupPane;
				}
				await this.startupRestoration;
				if (this.isDisposed) return;
				const editor = this.prepareUserOpen?.(input, options);
				if (typeof editor === 'string') options = { ...options, preferredEditorId: editor };
				else if (editor) {
					await editor;
					if (this.isDisposed) return;
				}
			}
			const group = findGroup(this.editorPart, input, target);
			const pane = await this.editorPart.openEditor(input, options, group);
			if (this.isDisposed || (target === 'modalGroup' && this.editorPart.activePane !== pane)) return;
			if (!options?.preserveFocus && !options?.inactive) this.editorPart.focus();
			return pane;
		} catch (error) {
			// Resource navigation can be replaced or closed while its pane loads.
			// The part retains its rejection contract; UI callers need no error or focus change.
			if (isCancellationError(error) && !options?.ignoreError) return;
			throw error;
		} finally {
			this.pendingOpens--;
			if (this.pendingOpens === 0) {
				void this.pendingOpensFinished?.complete();
				this.pendingOpensFinished = undefined;
			}
		}
	}

	focusActiveEditor(): void {
		this.editorPart.focus();
	}

	async save(editors: IEditorIdentifier | readonly IEditorIdentifier[], options?: ISaveEditorsOptions): Promise<ISaveEditorsResult> {
		const saved: IResourceEditorInput[] = [];
		let success = true;
		for (const { editor, groupId } of Array.isArray(editors) ? editors : [editors as IEditorIdentifier]) {
			const group = this.editorPart.groups.find(group => group.id === groupId);
			const result = await group?.saveEditor(editor, options);
			if (result) { saved.push(result); }
			else { success = false; }
		}
		return { success, editors: saved };
	}

	async saveAll(options: ISaveAllEditorsOptions = {}): Promise<ISaveEditorsResult> {
		const { includeUntitled, excludeSticky, ...saveOptions } = options;
		// Snapshot identities rather than activate tabs: retained panes own save
		// participants and read-only recovery even when their group is hidden.
		const editors = this.editorPart.groups.flatMap(group => group.editors
			.filter(editor => editor.isDirty && (!excludeSticky || !editor.isSticky) && (includeUntitled || editor.input.resource.scheme !== Schemas.untitled))
			.map(editor => ({ editor: editor.input, groupId: group.id })));
		return this.save(editors, saveOptions);
	}

	private publishState(): void {
		const activeEditorSignature = this.getActiveEditorSignature();
		if (activeEditorSignature !== this.activeEditorSignature) {
			this.activeEditorSignature = activeEditorSignature;
			this.activeEditorChangeEmitter.fire();
		}
		const visibleEditorSignature = this.getVisibleEditorSignature();
		const panes = this.visibleEditorPanes;
		if (visibleEditorSignature !== this.visibleEditorSignature || panes.length !== this.lastVisiblePanes.length || panes.some((pane, index) => pane !== this.lastVisiblePanes[index])) {
			this.lastVisiblePanes = panes;
			this.visibleEditorSignature = visibleEditorSignature;
			this.visibleEditorsChangeEmitter.fire();
		}
	}

	private getActiveEditorSignature(): string {
		if (this.editorPart.isModalEditorVisible) return `modal:${this.editorPart.activeGroup.id}:${editorInputSignature(this.editorPart.activeInput)}`;
		const active = this.editorPart.activeGroup.activeEditor;
		return active ? `${active.instanceId}:${active.paneId}` : '';
	}

	private getVisibleEditorSignature(): string {
		const visible = this.editorPart.groups.flatMap(group => {
			if (!this.editorPart.isGroupVisible(group.id)) return [];
			const active = group.activeEditor;
			return active ? [`${active.instanceId}:${active.paneId}`] : [];
		});
		for (const part of this.visibleModalParts) visible.unshift(`modal:${part.activeGroup.id}:${editorInputSignature(part.activeInput)}`);
		return visible.join('\0');
	}
}

function editorInputSignature(input: IResourceEditorInput | undefined): string {
	return input ? `${input.resource.toString()}\0${input.contentType ?? ''}\0${input.languageId ?? ''}` : '';
}
