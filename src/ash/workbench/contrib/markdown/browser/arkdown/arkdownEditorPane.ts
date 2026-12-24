import './arkdown.contribution.js';
import { type BufferCollabProfile, IBufferCollabService, BufferCollabState, type BufferCollabSession } from '../../../../services/collab/common/bufferCollabService.js';
import type { TextModel } from '../../../../../editor/common/model/textModel.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { h, type IDimension } from '../../../../../base/browser/dom.js';
import { type IAction } from '../../../../../base/common/actions.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { URI } from '../../../../../base/common/uri.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorPart } from '../../../../browser/parts/editor/editorPart.js';
import { CODE_EDITOR_ID, EditorWorkingCopy } from '../../../../browser/parts/editor/textResourceEditor.js';
import type { IResourceEditorInput, ISaveOptions } from '../../../../common/editor.js';
import { IFilesConfigurationService } from '../../../../services/filesConfiguration/common/filesConfigurationService.js';
import { ITextModelResourceService } from '../../../../services/textmodelResolver/common/textModelResourceService.js';
import type { IWorkingCopy } from '../../../../services/workingCopy/common/workingCopy.js';
import { IWorkingCopyService } from '../../../../services/workingCopy/common/workingCopyService.js';
import { TextFileSaveErrorHandler } from '../../../files/browser/editors/textFileSaveErrorHandler.js';
import type { ArkdownEditorMode } from '../../common/arkdownEditor.js';
import { loadArkdown } from './arkdownRuntime.js';
import { createArkdownCollabProfile } from './arkdownCollabProfile.js';
import { ArkdownEditor } from './arkdownEditor.js';
import { ArkdownFileResources } from './arkdownFileResources.js';

interface NotesCopy extends IWorkingCopy {
	readonly model: TextModel;
	readonly session: BufferCollabSession;
}
type OpenNotes = (input: IResourceEditorInput, profile: BufferCollabProfile, signal: AbortSignal, lifetime: DisposableStore, services: IInstantiationService) => Promise<NotesCopy>;

/** Shared file and working-copy lifecycle for Arkdown views. */
export class ArkdownEditorPane extends EditorPane {
	readonly id: string;
	private root!: HTMLElement;
	private readonly inputLifetime = this._register(new MutableDisposable<DisposableStore>());
	private widget: ArkdownEditor | undefined;
	private copy: (IWorkingCopy & { readonly isReadonly?: boolean; }) | undefined;
	private input: IResourceEditorInput | undefined;
	private readOnly = false;
	private model: TextModel | undefined;
	private connecting = false;
	private readonly collaborationPresentation = this._register(new MutableDisposable());
	private observedSession: BufferCollabSession | undefined;
	private get collaborationSession() { return this.notes?.session ?? (this.model ? this.bufferCollab.get(this.model) : undefined); }
	private notes: NotesCopy | undefined;

	private collaborationAbort: AbortController | undefined;
	private readonly saveErrors: TextFileSaveErrorHandler;

	constructor(
		private readonly options: { readonly id: string; readonly onSave?: () => Promise<void | boolean>; readonly fileEditor?: boolean; readonly openNotes?: OpenNotes; },
		@ITextModelResourceService private readonly models: ITextModelResourceService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
		@INotificationService private readonly notifications: INotificationService,
		@IFilesConfigurationService private readonly filesConfiguration: IFilesConfigurationService,
		@IWorkingCopyService private readonly workingCopies: IWorkingCopyService,
		@IOpenerService private readonly opener: IOpenerService,
		@IDialogService private readonly dialogs: IDialogService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IBufferCollabService private readonly bufferCollab: IBufferCollabService,
		@IFileService private readonly files: IFileService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
	) {
		super(options.id, theme, storage);
		this.id = options.id;
		this.saveErrors = instantiation.createInstance(TextFileSaveErrorHandler);
		this._register(filesConfiguration.onDidChangeReadonly(() => this.updateReadOnly()));
		this._register(bufferCollab.onDidChange(model => {
			if (model !== this.model) return;
			this.updateReadOnly();
			const state = this.collaborationSession?.state;
			if (state) status(this.collaborationStatus(state));
		}));
	}

	override create(parent: HTMLElement): void {
		this.root = h(parent.ownerDocument, 'div', { className: 'stanza-arkdown-editor-pane' });
		this.root.style.height = '100%';
		parent.append(this.root);
		this._register(toDisposable(() => this.root.remove()));
		super.create(this.root);
	}

	/** A format adapter can supply its own model and persistence. The pane owns it from this call on. */
	override async setInput(input: IResourceEditorInput, signal: AbortSignal, provided?: IWorkingCopy & { readonly model: TextModel; readonly isReadonly: boolean; }): Promise<void> {
		const lifetime = new DisposableStore();
		if (provided) lifetime.add(provided);
		try {
			const runtime = await loadArkdown();
			signal.throwIfAborted();
			let model: TextModel;
			let copy: IWorkingCopy;
			let notes: NotesCopy | undefined;
			if (this.options.openNotes) {
				notes = await this.options.openNotes(input, createArkdownCollabProfile(runtime), signal, lifetime, this.instantiation);
				signal.throwIfAborted();
				model = notes.model;
				copy = notes;
				lifetime.add(notes.session.onDidChangeState(state => {
					if (this.notes !== notes) return;
					this.updateReadOnly();
					status(this.collaborationStatus(state));
				}));
			} else if (provided) {
				copy = provided;
				model = provided.model;
				lifetime.add(this.workingCopies.register(provided));
				lifetime.add(provided.onDidChangeContent(() => {
					if (this.copy === provided && this.readOnly !== provided.isReadonly) this.updateReadOnly();
				}));
			} else {
				const reference = await this.models.acquire({
					resource: input.resource,
					languageId: 'markdown',
					contentType: input.contentType,
					initialText: input.initialText,
					readOnly: input.readOnly,
					encoding: input.encoding,
				}, signal, { waitForSyntax: false, activateLanguageFeatures: false });
				model = reference.model;
				copy = lifetime.add(new EditorWorkingCopy(reference, input, this.workingCopies, this.options.onSave));
			}
			const fileResources = this.options.fileEditor ? new ArkdownFileResources(input.resource, this.files, this.workspace) : undefined;
			const widget = lifetime.add(this.instantiation.createInstance(ArkdownEditor, this.root, model, runtime, 'rich',
				(error: unknown) => this.notifications.error(error instanceof Error ? error : String(error)),
				(url: string) => { void this.opener.open(URI.parse(url), { openExternal: !fileResources }).catch(error => this.notifications.error(String(error))); },
				fileResources));
			signal.throwIfAborted();
			this.collaborationAbort?.abort(); this.collaborationAbort = undefined; this.connecting = false;
			this.inputLifetime.value = lifetime;
			this.collaborationPresentation.clear(); this.observedSession = undefined;
			this.notes = notes;
			this.model = model;
			this.widget = widget;
			this.copy = copy;
			this.input = input;
			lifetime.add(widget.onDidChangeMode(() => this.updateTitleArea()));
			lifetime.add(widget.onDidChangeSelection(() => this.updateTitleArea()));
			this.updateReadOnly();
		} catch (error) { lifetime.dispose(); throw error; }
	}

	get workingCopy(): IWorkingCopy | undefined { return this.copy; }

	private collaborationStatus(state: BufferCollabState): string {
		switch (state) {
			case BufferCollabState.Connecting: return localize({ bundle: 'ash.arkdown', key: 'collabConnecting' }, 'Connecting to collaboration room.');
			case BufferCollabState.Connected: return localize({ bundle: 'ash.arkdown', key: 'roomConnected' }, 'Connected to collaboration room.');
			case BufferCollabState.Offline: return localize({ bundle: 'ash.arkdown', key: 'reconnecting' }, 'Reconnecting collaboration. Local edits are retained.');
			case BufferCollabState.Rejected: return localize({ bundle: 'ash.arkdown', key: 'collabRejected' }, 'The collaboration update was rejected. Local edits are retained.');
			case BufferCollabState.Forbidden: return localize({ bundle: 'ash.arkdown', key: 'collabForbidden' }, 'Collaboration access has expired. Leave and rejoin to continue.');
		}
	}
	get isDirty(): boolean { return this.copy?.isDirty ?? false; }
	get hasExternalChange(): boolean { return this.copy?.hasExternalChange ?? false; }
	get isReadonly(): boolean { return this.readOnly; }
	setMode(mode: ArkdownEditorMode): void { this.widget?.setMode(mode); }
	private getMode(): ArkdownEditorMode { return this.widget?.getMode() ?? 'rich'; }
	override getControl(): ArkdownEditor | undefined { return this.widget; }
	override focus(): void { this.widget?.focus(); }
	override layout(dimension: IDimension): void { this.widget?.layout({ width: this.root.clientWidth || dimension.width, height: this.root.clientHeight || dimension.height }); }
	override clearInput(): void { this.notes = undefined; this.collaborationAbort?.abort(); this.collaborationAbort = undefined; this.connecting = false; this.collaborationPresentation.clear(); this.observedSession = undefined; this.model = undefined; this.widget = undefined; this.copy = undefined; this.input = undefined; this.inputLifetime.clear(); }
	async save(options?: ISaveOptions): Promise<void> {
		try { await this.copy?.save(new AbortController().signal, options); }
		catch (error) { if (isCancellationError(error)) throw error; if (!await this.saveErrors.onSaveError(error, this.copy?.resource)) throw new CancellationError(undefined, error); }
	}
	async saveAs(resource: URI): Promise<void> { await this.copy?.saveAs(resource, new AbortController().signal); }
	containsAccessibilityFocus(target: HTMLElement): boolean { return this.getMode() === 'rich' && this.root.contains(target); }
	getAccessibleContent(): string { return (this.options.fileEditor ? this.copy?.backup() : this.widget?.getAccessibleText()) ?? ''; }
	getAccessibilityHelp(): readonly string[] {
		const compositionHelp = localize({ bundle: 'ash.arkdown', key: 'compositionHelp' }, 'If another edit overlaps with typing, copy the uncommitted text before reloading the document.');
		if (this.options.openNotes) return [localize('collaboration.notesHelp', 'Channel notes sync automatically. Undo affects your own edits. Viewers can read but cannot edit.'), compositionHelp];
		if (this.options.fileEditor) {
			return [localize({ bundle: 'ash.arkdown', key: 'fileHelp' }, 'Edit the formatted Markdown directly. Use Control or Command+S to save, Z to undo, and Shift+Z to redo. Use the editor picker or Show Markdown source to edit the same document as text. Tab focuses task checkboxes and form fields. Apply Changes writes a JSON form back to the document in one undo step. Run <keybinding:editor.action.accessibleView> to read the Markdown source.'), compositionHelp];
		}
		return [localize({ bundle: 'ash.arkdown', key: 'arkdownHelp' }, 'Edit the document directly. Use Control or Command+B for bold, Control or Command+I for italic, and Control or Command+Z to undo. Use Control or Command+Alt+0 through 6 for a paragraph or heading. Use Control or Command+Shift+7, 8, or 9 for numbered, bulleted, or task lists. In a table, Tab and Shift+Tab move between cells; Tab in the last cell adds a row. Show Markdown source opens the code editor on the same document; Show document returns to the formatted document. Changes save automatically. Export creates a separate copy. Read-only files cannot be edited. Collaborate creates or joins a room. Copy room ID shares its identifier; remote rooms also require an access token. Undo during collaboration affects local edits and preserves remote edits. Disconnected edits are retried after reconnection. Leave collaboration stops synchronization and keeps the current local document. Saving still writes the local file. Collaboration stays active when switching tabs or views; leave the room to stop it. Collaboration undo history is checkpointed after 256 operations or 16 MiB.'), compositionHelp, localize({ bundle: 'ash.docs', key: 'tableHelp' }, 'In a table, right-click a cell or press Shift+F10 to open Cell actions. Alt+F10 focuses the table handles. The table handle selects the whole table; drag it to move the table between document blocks, or focus it and press Alt+Up or Alt+Down. Row and column handles select a row or column and open its options. Drag a handle to move it; Escape cancels a drag. Add row and Add column extend the table. Drag a column boundary to resize it, or use Set column width in Cell actions. Selecting cells or the whole table opens the inline formatting toolbar. Bold, italic, underline, strikethrough, code, text color and highlight apply to selected nonempty cells in one undo step. Paragraphs, headings, bulleted lists, numbered lists and checklists are available inside cells and for cell rectangles. In a cell list, Enter adds an item; Enter in an empty item returns to a paragraph. Enter after a cell heading starts a paragraph. Shift+Enter inserts a line break. Links are unavailable for a cell rectangle. Table options opens the table menu. Shift-click another cell or use Shift+arrow keys to extend a rectangular selection. Escape returns to one cell. Delete clears selected cells, deletes selected rows or columns, or deletes a selected table. Copy and cut preserve a rectangular table; paste accepts table cells or tab-separated text. Cell actions also provide sorting, alignment, cell color, merge, split and header options. Merged tables cannot be sorted or reordered until their cells are split. Table changes, including column widths, save with the document and support undo and redo. Read-only tables allow selection and copying.'), localize({ bundle: 'ash.arkdown', key: 'taskHelp' }, 'Click a checklist checkbox to toggle completion. Use Tab to focus a checkbox and Space to check or uncheck it. With the caret in task text, Control or Command+Enter toggles completion. Checkbox changes support undo and redo. Checkboxes in read-only documents are disabled.'), localize({ bundle: 'ash.arkdown', key: 'remoteChangesHelp' }, 'Recent remote changes expands a session-local list of the last 20 received changes with connection labels and insertion or deletion previews. The affected ranges are highlighted in matching colors in the document and source views. These ranges describe received updates, not permanent text authorship. Connection IDs are not verified user names. The list is available in the accessible view and clears when leaving collaboration.')];
	}

	override getActions(): readonly IAction[] {
		if (this.options.fileEditor || this.options.openNotes) return this.getEditingActions();
		const roomId = this.collaborationSession?.roomId;
		const collaborationLabel = roomId ? localize({ bundle: 'ash.arkdown', key: 'leaveCollaboration' }, 'Leave collaboration') : localize({ bundle: 'ash.arkdown', key: 'collaborate' }, 'Collaborate');
		return [
			{ id: 'arkdown.editor.collaborate', label: collaborationLabel, tooltip: roomId ? `${localize({ bundle: 'ash.arkdown', key: 'collaborationRoom' }, 'Room {0}', roomId)} · ${this.collaborationStatus(this.collaborationSession!.state)}` : collaborationLabel, icon: Lxicon.link, enabled: !!this.model && !this.connecting && (!this.readOnly || !!roomId), run: () => roomId ? this.stopCollaboration() : this.startCollaboration() },
			...(roomId ? [{ id: 'arkdown.editor.copyRoom', label: localize({ bundle: 'ash.arkdown', key: 'copyRoom' }, 'Copy room ID'), tooltip: localize({ bundle: 'ash.arkdown', key: 'copyRoom' }, 'Copy room ID'), icon: Lxicon.copy, enabled: true, run: () => this.clipboard.writeText(roomId) }] : []),
			...this.getEditingActions(),
		];
	}

	/** The same editor-owned actions feed the docked toolbar and the document context menu. */
	getEditingActions(): readonly IAction[] {
		const source = this.getMode() === 'markdown';
		const bold = localize({ bundle: 'ash.arkdown', key: 'bold' }, 'Bold');
		const italic = localize({ bundle: 'ash.arkdown', key: 'italic' }, 'Italic');
		const mode = source
			? localize({ bundle: 'ash.arkdown', key: 'showDocument' }, 'Show document')
			: localize({ bundle: 'ash.arkdown', key: 'showSource' }, 'Show Markdown source');
		const formatting = this.widget?.getSelectionFormatting();
		return [
			{
				id: 'arkdown.editor.bold', label: bold, tooltip: bold, icon: Lxicon.bold,
				checked: formatting?.bold ?? false,
				enabled: !!this.widget && !this.readOnly, run: () => this.widget?.format('**'),
			},
			{
				id: 'arkdown.editor.italic', label: italic, tooltip: italic, icon: Lxicon.italic,
				checked: formatting?.italic ?? false,
				enabled: !!this.widget && !this.readOnly, run: () => this.widget?.format('_'),
			},
			{
				id: 'arkdown.editor.toggleMode', label: mode, tooltip: mode,
				icon: source ? Lxicon.fileText : Lxicon.bracket, enabled: !!this.widget,
				run: () => this.options.fileEditor
					? this.instantiation.get(IEditorPart).reopenActiveEditorWith(CODE_EDITOR_ID)
					: this.setMode(source ? 'rich' : 'markdown'),
			},
		];
	}

	private stopCollaboration(): void {
		this.collaborationAbort?.abort(); this.collaborationAbort = undefined;
		if (this.model) this.bufferCollab.leave(this.model);
		this.connecting = false; this.updateReadOnly();
	}
	protected override disposeCore(): void { this.collaborationAbort?.abort(); super.disposeCore(); }

	private async startCollaboration(): Promise<void> {
		const model = this.model;
		if (!model || this.connecting) return;
		const result = await this.dialogs.input({ title: localize({ bundle: 'ash.arkdown', key: 'collaborate' }, 'Collaborate'), message: localize({ bundle: 'ash.arkdown', key: 'chooseRoom' }, 'Enter a room ID to join, or leave it blank to create one.'), inputs: [{ value: '' }] });
		if (!result.confirmed || model !== this.model) return;
		this.connecting = true; this.updateReadOnly();
		const abort = this.collaborationAbort = new AbortController();
		try {
			const runtime = await loadArkdown();
			if (abort.signal.aborted) return;
			await this.bufferCollab.join(model, { resource: this.input!.resource, languageId: 'markdown', contentType: 'text/markdown' }, createArkdownCollabProfile(runtime), result.values?.[0]?.trim() || undefined, abort.signal);
		} catch (error) {
			const cancelled = abort.signal.aborted;
			if (this.collaborationAbort === abort) this.stopCollaboration();
			if (!cancelled && !isCancellationError(error)) this.notifications.error(localize({ bundle: 'ash.arkdown', key: 'collaborationFailed' }, 'Could not join the collaboration room. Check the server, room ID, and access token.'));
		} finally {
			if (this.collaborationAbort === abort) { this.connecting = false; this.updateReadOnly(); }
		}
	}

	private updateReadOnly(): void {
		if (!this.input) return;
		const session = this.collaborationSession;
		if (session !== this.observedSession) {
			this.collaborationPresentation.clear();
			this.observedSession = session;
			if (session) this.collaborationPresentation.value = session.onDidChangeRemoteChanges(() => this.widget?.setRemoteChanges(session.recentChanges));
		}
		this.widget?.setRemoteChanges(session?.recentChanges ?? []);
		this.readOnly = this.connecting || this.collaborationSession?.state === BufferCollabState.Connecting || this.input.readOnly === true || this.copy?.isReadonly === true || !!this.filesConfiguration.isReadonly(this.input.resource) || (!!this.collaborationSession?.roomId && !this.collaborationSession.canEdit);
		this.widget?.setReadOnly(this.readOnly);
		this.updateTitleArea();
	}
}
