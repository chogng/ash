import { TEXT_FILE_WORKING_COPY_TYPE_ID } from '../../../services/workingCopy/common/workingCopy.js';
import { IWorkingCopyFileService, type WorkingCopyFileOperationRunner } from '../../../services/workingCopy/common/workingCopyFileService.js';
import { BulkTextEdits, type BulkTextEditModel } from './bulkTextEdits.js';
import { BulkFileEdits, sameFileBytes } from './bulkFileEdits.js';
import { type URI } from '../../../../base/common/uri.js';
import { normalizeTextLineEndings } from '../../../../editor/common/core/textChange.js';
import { TextModel, type TextModelUndoRedoSnapshot } from '../../../../editor/common/model/textModel.js';
import { EditOperation } from '../../../../editor/common/core/editOperation.js';
import { Range } from '../../../../editor/common/core/range.js';
import type { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { ITextModelResourceService, type TextModelReference } from '../../../services/textmodelResolver/common/textModelResourceService.js';
import { FileKind, FileNotFoundError, IFileService } from '../../../../platform/files/common/files.js';
import { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../base/common/lifecycle.js';
import { throwIfCancelled } from '../../../../base/common/cancellation.js';
import { normalizeLanguageWorkspaceEdit, type LanguageTextDocumentEdit, type LanguageWorkspaceEdit, type LanguageWorkspaceEditEntry, type WorkspaceEdit } from '../../../../editor/common/languages.js';
import { type IBulkEditOptions, type IBulkEditPreviewHandler, type IBulkEditResult, IBulkEditService, ResourceEdit, ResourceFileEdit, ResourceTextEdit, WorkspaceEditConflictError } from '../../../../editor/browser/services/bulkEditService.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { Extensions, type IConfigurationRegistry, ConfigurationScope } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { getErrorMessage } from '../../../../base/common/errors.js';
import type { VSBuffer } from '../../../../base/common/buffer.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';

const autoSaveSetting = Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration<boolean>({
	key: 'files.refactoring.autoSave',
	defaultValue: true,
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'boolean' },
	parse: value => {
		if (typeof value !== 'boolean') {
			throw new TypeError('files.refactoring.autoSave must be a boolean');
		}
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('bulkEdit.autoSaveTitle', 'Save files after refactoring'); },
		get description() { return localize('bulkEdit.autoSaveDescription', 'Controls whether files changed by a refactoring are saved automatically.'); },
	},
});

interface WorkspaceEditResult {
	readonly resources: readonly URI[];
	readonly undo: () => Promise<void>;
	readonly states: readonly AppliedResourceState[];
}

interface OpenDocument {
	readonly origin: URI;
	destination: URI;
	model?: BulkTextEditModel;
}

interface VirtualFile {
	exists: boolean;
	text: string | undefined;
	revision?: string;
	bytes?: Uint8Array;
	synthetic: boolean;
	document?: BulkTextEditModel;
	serializedText?: string;
}

interface PreparedTextEdit {
	readonly kind: 'textDocument';
	readonly entry: LanguageTextDocumentEdit;
	readonly model: BulkTextEditModel;
	readonly open?: OpenDocument;
	readonly before: string;
	readonly after: string;
}

interface PreparedResourceEdit {
	readonly kind: 'create' | 'rename' | 'delete';
	readonly entry: Exclude<LanguageWorkspaceEditEntry, LanguageTextDocumentEdit>;
	readonly applies: boolean;
	readonly sourceBefore?: string;
	readonly sourceRevision?: string;
	readonly sourceBytes?: Uint8Array;
	readonly targetBefore?: string;
	readonly targetBytes?: Uint8Array;
	readonly binaryCreate?: { readonly contents: Uint8Array; readonly before?: Uint8Array; };
}

type PreparedEdit = PreparedTextEdit | PreparedResourceEdit;
type UndoOperation = (execute?: WorkingCopyFileOperationRunner) => Promise<void>;
interface AppliedResourceState {
	readonly resource: URI;
	readonly expected: VirtualFile;
	readonly textModel: boolean;
	readonly alternativeVersionId?: number;
	readonly undoRedoSnapshot?: TextModelUndoRedoSnapshot;
}

/** Owns preview approval, ordered workspace transactions and their inverse operations. */
export class BulkEditService extends Disposable implements IBulkEditService {
	declare readonly _serviceBrand: undefined;
	private previewHandler: IBulkEditPreviewHandler | undefined;

	private readonly retainedFailedSaves = this._register(new DisposableMap<string, TextModelReference>());
	private readonly undoGroups = new Map<number, { readonly edits: WorkspaceEditResult[]; reverted: boolean; }>();

	constructor(
		@ITextModelResourceService private readonly models: ITextModelResourceService,
		@IWorkingCopyService private readonly workingCopies: IWorkingCopyService,
		@IFileService private readonly files: IFileService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IDialogService private readonly dialogs: IDialogService,
		@IWorkingCopyFileService private readonly workingCopyFiles: IWorkingCopyFileService,
	) {
		super();
		this._register(toDisposable(() => {
			this.previewHandler = undefined;
			this.undoGroups.clear();
		}));
	}

	hasPreviewHandler(): boolean {
		return this.previewHandler !== undefined;
	}

	setPreviewHandler(handler: IBulkEditPreviewHandler): ReturnType<typeof toDisposable> {
		this.assertNotDisposed();
		this.previewHandler = handler;
		return toDisposable(() => {
			if (this.previewHandler === handler) this.previewHandler = undefined;
		});
	}

	async apply(value: ResourceEdit[] | WorkspaceEdit | LanguageWorkspaceEdit, options: IBulkEditOptions = {}): Promise<IBulkEditResult> {
		this.assertNotDisposed();
		if (!Array.isArray(value) && 'edits' in value) {
			value = ResourceEdit.convert(value);
		}
		const sourceEdit = Array.isArray(value) ? undefined : normalizeLanguageWorkspaceEdit(value);
		let edits: ResourceEdit[];
		if (Array.isArray(value)) {
			edits = value.map(edit => {
				if (ResourceTextEdit.is(edit)) return ResourceTextEdit.lift(edit);
				if (ResourceFileEdit.is(edit)) return ResourceFileEdit.lift(edit);
				throw new TypeError('Unknown resource edit');
			});
		} else {
			edits = ResourceEdit.convert(sourceEdit!);
		}
		const signal = options.token ?? new AbortController().signal;
		throwIfCancelled(signal);
		if (edits.length === 0) return { ariaSummary: localize('bulkEdit.noneApplied', 'No edits were applied'), isApplied: false };
		let previewed = false;
		if (options.showPreview === true || edits.some(edit => edit.metadata?.needsConfirmation) || (options.showPreview !== false && edits.length > 1 && this.previewHandler)) {
			const previewHandler = this.previewHandler;
			if (!previewHandler) throw new Error('Bulk edit preview is not available');
			edits = await previewHandler(edits, { ...options, token: signal });
			previewed = true;
			if (signal.aborted || edits.length === 0) return { ariaSummary: localize('bulkEdit.noneApplied', 'No edits were applied'), isApplied: false };
		}
		const editorModel = options.editor?.getModel();
		if (!sourceEdit && editorModel instanceof TextModel && !this.files.hasProvider(editorModel.uri)
			&& edits.every((edit): edit is ResourceTextEdit => edit instanceof ResourceTextEdit && edit.resource.toString() === editorModel.uri.toString())) {
			// Embedded inputs own their models, not a persisted file. Keep their text,
			// cursor history and reference metadata on that exact model's undo stack.
			if (options.validateBeforeCommit) {
				await options.validateBeforeCommit();
				throwIfCancelled(signal);
			}
			return this.applyToEmbeddedEditor(options.editor!, editorModel, edits, signal);
		}
		const binaryCreates = new Map<number, VSBuffer>();
		const edit = sourceEdit && !previewed ? sourceEdit : await toLanguageWorkspaceEdit(edits, binaryCreates);
		throwIfCancelled(signal);
		if (edit.entries.length === 0) return { ariaSummary: localize('bulkEdit.noneApplied', 'No edits were applied'), isApplied: false };
		// Approval transfers ownership to the transaction. Its own document changes can retire
		// the originating language request, which must not cancel an approved multi-file commit.
		const result: WorkspaceEditResult = await this.applyTransaction(edit, binaryCreates, previewed ? new AbortController().signal : signal, options);
		if (result.resources.length === 0) return { ariaSummary: localize('bulkEdit.noneApplied', 'No edits were applied'), isApplied: false };
		let group: { readonly edits: WorkspaceEditResult[]; reverted: boolean; };
		if (options.undoRedoGroupId !== undefined) {
			group = this.undoGroups.get(options.undoRedoGroupId) ?? { edits: [], reverted: false };
			group.edits.push(result);
			this.undoGroups.set(options.undoRedoGroupId, group);
		} else {
			group = { edits: [result], reverted: false };
		}
		const undo = async (): Promise<void> => {
			this.assertNotDisposed();
			if (group.reverted) {
				throw new Error('Workspace edit was already reverted');
			}
			if (options.confirmBeforeUndo) {
				const confirmation = await this.dialogs.confirm({
					message: localize('bulkEdit.confirmUndo', 'Undo {0}?', options.label ?? localize('bulkEdit.workspaceEdit', 'Workspace edit')),
					primaryButton: localize('bulkEdit.undo', 'Undo'),
					cancelButton: localize('bulkEdit.cancel', 'Cancel'),
				});
				if (!confirmation.confirmed) {
					return;
				}
			}
			const latest = new Map<string, AppliedResourceState>();
			for (const application of group.edits) {
				for (const state of application.states) {
					latest.set(`${state.textModel ? 'text' : 'file'}:${state.resource.toString()}`, state);
				}
			}
			await this.verifyAppliedState([...latest.values()]);
			for (const application of [...group.edits].reverse()) {
				await application.undo();
			}
			group.reverted = true;
			if (options.undoRedoGroupId !== undefined) {
				this.undoGroups.delete(options.undoRedoGroupId);
			}
		};
		return { ariaSummary: localize('bulkEdit.resourcesChanged', '{0} resources changed', result.resources.length), isApplied: true, undo, resources: result.resources };
	}

	private applyToEmbeddedEditor(editor: ICodeEditor, model: TextModel, edits: readonly ResourceTextEdit[], signal: AbortSignal): IBulkEditResult {
		throwIfCancelled(signal);
		for (const edit of edits) {
			if (edit.versionId !== undefined && edit.versionId !== model.getVersionId() || !model.isValidRange(edit.textEdit.range)) {
				throw new WorkspaceEditConflictError(localize('bulkEdit.embeddedStale', 'The input changed before the edit could be applied.'));
			}
		}
		const before = model.getAlternativeVersionId();
		const appliedVersion = model.getVersionId() + 1;
		model.pushStackElement();
		model.pushEditOperations(editor.getSelections(), edits.map(edit => EditOperation.replaceMove(Range.lift(edit.textEdit.range), edit.textEdit.text)), () => null);
		model.pushStackElement();
		if (before === model.getAlternativeVersionId()) return { ariaSummary: localize('bulkEdit.noneApplied', 'No edits were applied'), isApplied: false };
		// A content listener may retire this input and install a newer draft. Never
		// return an undo handle (or roll back cancellation) against that newer state.
		if (model.getVersionId() !== appliedVersion) {
			throw new WorkspaceEditConflictError(localize('bulkEdit.embeddedChangedDuringEdit', 'The input changed while the edit was being applied.'));
		}
		const after = model.getAlternativeVersionId();
		const text = model.getText();
		if (signal.aborted) {
			model.undo();
			throwIfCancelled(signal);
		}
		return {
			ariaSummary: localize('bulkEdit.resourcesChanged', '{0} resources changed', 1),
			isApplied: true,
			resources: [model.uri],
			undo: async () => {
				if (model.isDisposed() || model.getAlternativeVersionId() !== after || model.getText() !== text) {
					throw new WorkspaceEditConflictError(localize('bulkEdit.embeddedReplacementStale', 'The input changed before the paste option could be replaced.'));
				}
				model.undo();
			},
		};
	}

	private async applyTransaction(value: LanguageWorkspaceEdit, binaryCreates: ReadonlyMap<number, VSBuffer>, signal: AbortSignal, options: IBulkEditOptions): Promise<WorkspaceEditResult> {
		const progress = options.progress;
		const edit = normalizeLanguageWorkspaceEdit(value);
		const states = new Map<string, VirtualFile>();
		const acquired = new Map<string, BulkTextEditModel>();
		const openDocuments = new Map<string, OpenDocument | undefined>();
		const openStates = new Map<string, VirtualFile>();
		const editedOpenDocuments = new Set<OpenDocument>();
		const changedFiles = new Set<string>();
		const prepared: PreparedEdit[] = [];
		const touched = new Map<string, { readonly resource: URI; readonly kind: PreparedEdit['kind']; }>();
		try {
			for (const [index, entry] of edit.entries.entries()) {
				throwIfCancelled(signal, 'Workspace edit was cancelled');
				prepared.push(await this.preflight(entry, states, acquired, openDocuments, openStates, signal, binaryCreates.get(index)?.buffer));
			}
			const operations = prepared.filter(operation => operation.kind === 'textDocument' ? operation.before !== operation.after : operation.applies);
			if (operations.length && options.validateBeforeCommit) {
				const authoritySignal = options.token ?? signal;
				throwIfCancelled(authoritySignal);
				await options.validateBeforeCommit();
				throwIfCancelled(authoritySignal);
			}
			const undo: UndoOperation[] = [];
			progress?.report({ total: operations.length, increment: 0 });
			const { completionErrors } = await this.workingCopyFiles.runFileOperations(async execute => {
				try {
					for (const operation of operations) {
						throwIfCancelled(signal, 'Workspace edit was cancelled');
						let resources: readonly URI[];
						if (operation.kind === 'textDocument') {
							const skipSave = options.skipSaveForResources?.some(resource => resource.toString() === operation.entry.resource.toString()) === true;
							resources = await new BulkTextEdits(operation, this.models, undo, this.retainedFailedSaves, signal, options.reason, skipSave).apply();
							if (operation.open && resources.length) editedOpenDocuments.add(operation.open);
						} else {
							resources = await new BulkFileEdits(operation, this.files, undo, (event, write) => execute(event, async () => {
								throwIfCancelled(signal, 'Workspace edit was cancelled');
								return write();
							}), operation.entry.kind === 'rename' ? this.workingCopies.get(operation.entry.source) : []).apply();
							for (const resource of resources) changedFiles.add(resource.toString());
						}
						for (const resource of resources) {
							touched.set(resource.toString(), { resource, kind: operation.kind });
						}
						// Writes may commit despite cancellation; rollback must use their settled revision.
						throwIfCancelled(signal, 'Workspace edit was cancelled');
						progress?.report({ increment: 1 });
					}
				} catch (error) {
					const rollbackErrors = await rollback(undo);
					if (rollbackErrors.length > 0) throw new AggregateError([error, ...rollbackErrors], 'Workspace edit failed and could not be fully rolled back');
					throw error;
				}
			});
			if (completionErrors.length) await this.reportFileOperationParticipantErrors(completionErrors);
			if (options.respectAutoSaveConfig && this.configuration.getValue<boolean>(autoSaveSetting) === true && touched.size > 1) {
				try {
					for (const { resource, kind } of touched.values()) {
						// Moving or deleting a resource must never publish an existing editor draft.
						if (kind !== 'textDocument' || changedFiles.has(resource.toString())) continue;
						if (options.skipSaveForResources?.some(skipped => skipped.toString() === resource.toString())) continue;
						for (const copy of this.workingCopies.get(resource)) {
							if (copy.isDirty) {
								await copy.save(signal);
							}
						}
					}
				} catch (error) {
					// Working copies own saving after commit. A save failure leaves the edit
					// applied and undoable, including copies that were already saved.
					await this.dialogs.error(localize('bulkEdit.autoSaveFailed', 'The changes were applied, but automatic saving failed: {0}', getErrorMessage(error)));
				}
			}
			const openMutationKeys = new Set(operations.flatMap(operation => operation.kind === 'textDocument' && operation.open ? [operation.entry.resource.toString()] : []));
			const finalStates: AppliedResourceState[] = [...touched.values()].filter(({ resource }) => !openMutationKeys.has(resource.toString()) || changedFiles.has(resource.toString())).map(({ resource, kind }) => {
				const textModel = kind === 'textDocument' && !openMutationKeys.has(resource.toString());
				return {
					resource,
					expected: { ...states.get(resource.toString())! },
					textModel,
					...(textModel ? {
						alternativeVersionId: acquired.get(resource.toString())!.reference.model.getAlternativeVersionId(),
						undoRedoSnapshot: acquired.get(resource.toString())!.undoRedoSnapshot,
					} : {}),
				};
			});
			for (const document of editedOpenDocuments) {
				finalStates.push(await this.resolveAppliedOpenDocument(document, openStates.get(document.origin.toString())!));
			}
			let reverted = false;
			return Object.freeze({
				resources: Object.freeze([...touched.values()].map(({ resource }) => resource)),
				states: finalStates,
				undo: async (): Promise<void> => {
					if (reverted) throw new Error('Workspace edit was already reverted');
					await this.verifyAppliedState(finalStates);
					const { result: errors, completionErrors } = await this.workingCopyFiles.runFileOperations(execute => rollback(undo, execute));
					if (completionErrors.length) await this.reportFileOperationParticipantErrors(completionErrors);
					if (errors.length > 0) throw new AggregateError(errors, `Workspace edit could not be fully reverted: ${errors.map(String).join('; ')}`);
					reverted = true;
				},
			});
		} finally {
			for (const [key, model] of acquired) {
				if (this.retainedFailedSaves.get(key) === model.reference) continue;
				model.reference.dispose();
			}
		}
	}

	private async reportFileOperationParticipantErrors(errors: readonly unknown[]): Promise<void> {
		// Participant completion runs after commit. Keep the inverse available even if reporting fails.
		try { await this.dialogs.error(errors.map(getErrorMessage).join('\n')); }
		catch (error) { console.error(error); }
	}

	private async resolveAppliedOpenDocument(document: OpenDocument, expected: VirtualFile): Promise<AppliedResourceState> {
		const model = document.model!;
		const resource = document.destination;
		// Bind the inverse only to the replacement that received the draft. A failed handoff leaves the original live.
		if (document.origin.toString() !== resource.toString()
			&& !this.workingCopies.get({ resource: document.origin, typeId: TEXT_FILE_WORKING_COPY_TYPE_ID })
			&& this.workingCopies.get({ resource, typeId: TEXT_FILE_WORKING_COPY_TYPE_ID })?.backup() === expected.text) {
			try {
				using target = await this.models.acquire({ resource }, new AbortController().signal);
				const version = target.model.getAlternativeVersionId();
				if (target.model.getText() === expected.text) {
					model.relocated = { resource, model: new WeakRef(target.model), version };
					return { resource, expected: { ...expected }, textModel: true, alternativeVersionId: version };
				}
			} catch (error) {
				// The editor can close during acquisition. Keep the disk inverse available.
				console.error(error);
			}
		}
		return { resource: document.origin, expected: { ...expected }, textModel: true, alternativeVersionId: model.reference.model.getAlternativeVersionId(), undoRedoSnapshot: model.undoRedoSnapshot };
	}

	private async verifyAppliedState(resources: readonly AppliedResourceState[]): Promise<void> {
		for (const { resource, expected, textModel, alternativeVersionId, undoRedoSnapshot } of resources) {
			if (textModel) {
				const reference = await this.models.acquire({ resource }, new AbortController().signal);
				try {
					// Transactions own their undo history independently of the resolver's reopen cache.
					if (undoRedoSnapshot && reference.model.version === 1 && !reference.model.canUndo() && !reference.model.canRedo()) {
						reference.model.restoreUndoRedoSnapshot(undoRedoSnapshot);
					}
					if (reference.model.getText() !== expected.text || reference.model.getAlternativeVersionId() !== alternativeVersionId) {
						throw new Error(`Workspace edit target '${resource.toString()}' changed before replacement`);
					}
				} finally {
					reference.dispose();
				}
				continue;
			}
			if (expected.bytes) {
				const actual = (await this.files.readFileBytes(resource)).bytes;
				if (!sameFileBytes(actual, expected.bytes)) throw new WorkspaceEditConflictError(`Workspace edit target '${resource.toString()}' changed before replacement`);
				continue;
			}
			const actual = await this.fileState(resource, new Map());
			if (actual.exists !== expected.exists || (expected.exists && actual.text !== expected.text)) {
				throw new Error(`Workspace edit target '${resource.toString()}' changed before replacement`);
			}
		}
	}

	private async preflight(entry: LanguageWorkspaceEditEntry, states: Map<string, VirtualFile>, acquired: Map<string, BulkTextEditModel>, openDocuments: Map<string, OpenDocument | undefined>, openStates: Map<string, VirtualFile>, signal: AbortSignal, bytes?: Uint8Array): Promise<PreparedEdit> {
		switch (entry.kind) {
			case 'textDocument': {
				const disk = states.get(entry.resource.toString());
				if (disk?.exists === false) throw new Error(`Workspace edit target '${entry.resource.toString()}' does not exist`);
				const open = this.openDocument(entry.resource, openDocuments);
				const origin = open?.origin ?? entry.resource;
				const state = await this.textState(origin, open ? openStates : states, acquired, signal);
				if (!state.exists || state.text === undefined) throw new Error(`Workspace edit target '${entry.resource.toString()}' does not exist`);
				const model = acquired.get(origin.toString())!;
				if (open) open.model = model;
				if (entry.version !== undefined && model.reference.model.version !== entry.version) throw new WorkspaceEditConflictError(`Workspace edit for '${entry.resource.toString()}' is stale`);
				if (entry.expectedText !== undefined && normalizeTextLineEndings(entry.expectedText) !== normalizeTextLineEndings(state.text)) throw new WorkspaceEditConflictError(`Workspace edit content for '${entry.resource.toString()}' is stale`);
				using snapshot = new TextModel(state.text);
				for (const edit of entry.edits) {
					if (!snapshot.isValidRange(edit.range)) throw new Error('Workspace edit range is outside the document: ' + entry.resource.toString());
				}
				snapshot.applyEdits(entry.edits);
				const before = state.text;
				const after = snapshot.getText();
				state.text = after;
				return { kind: 'textDocument', entry, model, open, before, after };
			}
			case 'create': {
				this.requireClosed(entry.resource, 'create');
				if (bytes) {
					const key = entry.resource.toString();
					const previous = states.get(key);
					let exists = previous?.exists;
					if (exists === undefined) {
						try { await this.files.stat(entry.resource); exists = true; }
						catch (error) { if (!(error instanceof FileNotFoundError)) throw error; exists = false; }
					}
					if (exists && entry.existing === 'error') throw new Error(`Workspace create target '${key}' already exists`);
					if (exists && entry.existing === 'ignore') return { kind: entry.kind, entry, applies: false };
					const before = !exists ? undefined : previous?.bytes ?? (previous?.text === undefined
						? (await this.files.readFileBytes(entry.resource)).bytes : new TextEncoder().encode(previous.text));
					states.set(key, { exists: true, text: undefined, bytes, synthetic: true });
					return { kind: entry.kind, entry, applies: true, binaryCreate: { contents: bytes, before } };
				}
				const target = await this.fileState(entry.resource, states);
				if (target.exists && entry.existing === 'error') throw new Error(`Workspace create target '${entry.resource.toString()}' already exists`);
				const applies = !target.exists || entry.existing === 'overwrite';
				if (applies && target.bytes) throw new Error(`Cannot replace binary workspace create target '${entry.resource.toString()}' with a text edit`);
				const targetBefore = target.exists ? target.text : undefined;
				if (applies) states.set(entry.resource.toString(), { exists: true, text: entry.contents ?? '', synthetic: true });
				return { kind: entry.kind, entry, applies, targetBefore };
			}
			case 'rename': {
				const source = await this.fileState(entry.source, states);
				const target = await this.fileState(entry.target, states);
				if (!source.exists || (source.text === undefined && source.bytes === undefined)) throw new Error(`Workspace rename source '${entry.source.toString()}' is not an existing regular file`);
				if (target.exists && entry.existing === 'error') throw new Error(`Workspace rename target '${entry.target.toString()}' already exists`);
				const applies = !target.exists || entry.existing === 'overwrite';
				if (applies && target.exists && target.text === undefined && target.bytes === undefined) throw new Error('Workspace rename target is not a regular file: ' + entry.target.toString());
				const targetBefore = target.exists ? target.text : undefined;
				if (applies) {
					states.set(entry.source.toString(), { exists: false, text: undefined, synthetic: true });
					states.set(entry.target.toString(), { exists: true, text: source.text, bytes: source.bytes, synthetic: true });
					const open = this.openDocument(entry.source, openDocuments);
					openDocuments.set(entry.source.toString(), undefined);
					if (open) open.destination = entry.target;
					// The former destination model no longer represents the document at this path.
					openDocuments.set(entry.target.toString(), open);
				}
				return { kind: entry.kind, entry, applies, sourceBefore: source.text, sourceBytes: source.bytes, targetBefore, targetBytes: target.bytes };
			}
			case 'delete': {
				const source = await this.fileState(entry.resource, states);
				if (!source.exists && entry.missing === 'error') throw new Error(`Workspace delete target '${entry.resource.toString()}' does not exist`);
				const applies = source.exists;
				if (applies && source.text === undefined && source.bytes === undefined) throw new Error(`Workspace delete target '${entry.resource.toString()}' is not a regular file`);
				if (applies) {
					states.set(entry.resource.toString(), { exists: false, text: undefined, synthetic: true });
					const open = this.openDocument(entry.resource, openDocuments);
					if (open) open.destination = open.origin;
					openDocuments.set(entry.resource.toString(), undefined);
				}
				return { kind: entry.kind, entry, applies, sourceBefore: source.text, sourceBytes: source.bytes, sourceRevision: source.revision };
			}
		}
	}

	private openDocument(resource: URI, documents: Map<string, OpenDocument | undefined>): OpenDocument | undefined {
		const key = resource.toString();
		if (!documents.has(key)) {
			const copy = this.workingCopies.get({ resource, typeId: TEXT_FILE_WORKING_COPY_TYPE_ID });
			documents.set(key, copy ? { origin: copy.resource, destination: resource } : undefined);
		}
		return documents.get(key);
	}

	private async textState(resource: URI, states: Map<string, VirtualFile>, acquired: Map<string, BulkTextEditModel>, signal: AbortSignal): Promise<VirtualFile> {
		const key = resource.toString();
		const existing = states.get(key);
		if (existing && (!existing.exists || existing.bytes)) return existing;
		let model = acquired.get(key);
		if (!model) {
			const wasOpen = this.workingCopies.get(resource).length > 0;
			const retained = this.retainedFailedSaves.get(key);
			const reference = retained ?? await this.models.acquire({ resource, ...(existing?.synthetic && existing.text !== undefined ? { initialText: existing.text } : {}) }, signal);
			if (retained) this.retainedFailedSaves.deleteAndLeak(key);
			model = { reference, wasOpen, version: reference.model.version };
			acquired.set(key, model);
		}
		const state: VirtualFile = existing ?? { exists: true, text: model.reference.model.getText(), synthetic: false, document: model };
		if (!state.document && state.text !== undefined) {
			state.serializedText = state.text;
			using snapshot = new TextModel(state.text);
			state.text = snapshot.getText();
			state.document = model;
		}
		if (state.text === undefined) state.text = model.reference.model.getText();
		states.set(key, state);
		return state;
	}

	private async fileState(resource: URI, states: Map<string, VirtualFile>): Promise<VirtualFile> {
		const key = resource.toString();
		const current = states.get(key);
		if (current) {
			if (current.document && current.text !== undefined) {
				// File operations and their inverse use serialized bytes. A model snapshot omits
				// the BOM and normalizes mixed EOLs, so an unchanged document keeps its original bytes.
				const original = current.serializedText ?? (await this.files.readFile(resource)).content;
				current.text = current.text === current.document.reference.model.getText()
					? original
					: (original.startsWith('\uFEFF') ? '\uFEFF' : '') + current.text;
				current.serializedText = current.text;
				delete current.document;
				delete current.revision;
			}
			return current;
		}
		try {
			const stat = await this.files.stat(resource);
			if (stat.kind !== FileKind.File) return { exists: true, text: undefined, synthetic: false };
			const content = await this.files.readFileBytes(resource);
			let text: string | undefined;
			try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content.bytes); }
			catch { /* Binary contents still support move, delete, and exact file restoration. */ }
			const state = { exists: true, text, ...(text === undefined ? { bytes: content.bytes } : {}), revision: content.revision, synthetic: false };
			states.set(key, state);
			return state;
		} catch (error) {
			if (!(error instanceof FileNotFoundError)) throw error;
			const state = { exists: false, text: undefined, synthetic: false };
			states.set(key, state);
			return state;
		}
	}

	private requireClosed(resource: URI, operation: string): void {
		if (this.workingCopies.get(resource).length > 0) throw new Error(`Cannot ${operation} open editor resource '${resource.toString()}'`);
	}
}

export async function toLanguageWorkspaceEdit(edits: readonly ResourceEdit[], binaryCreates?: Map<number, VSBuffer>): Promise<LanguageWorkspaceEdit> {
	const entries: LanguageWorkspaceEditEntry[] = [];
	const groups = new Map<string, { kind: 'textDocument'; resource: ResourceTextEdit['resource']; version?: number; expectedText?: string; edits: ResourceTextEdit['textEdit'][]; }>();
	let snapshot: LanguageTextDocumentEdit | undefined;
	const flushText = (): void => {
		entries.push(...groups.values());
		groups.clear();
	};
	for (const edit of edits) {
		if (edit instanceof ResourceTextEdit) {
			const currentSnapshot = edit.snapshot;
			if (snapshot !== currentSnapshot) {
				flushText();
				snapshot = currentSnapshot;
			}
			const key = edit.resource.toString();
			let group = groups.get(key);
			if (!group) {
				group = { kind: 'textDocument', resource: edit.resource, version: edit.versionId, expectedText: snapshot?.expectedText, edits: [] };
				groups.set(key, group);
			} else if (edit.versionId !== undefined) {
				if (group.version !== undefined && group.version !== edit.versionId) throw new Error(`Conflicting workspace edit versions for ${key}`);
				group.version = edit.versionId;
			}
			group.edits.push(edit.textEdit);
			continue;
		}
		flushText();
		snapshot = undefined;
		if (!(edit instanceof ResourceFileEdit)) throw new TypeError('Unknown resource edit');
		if (edit.oldResource && edit.newResource) entries.push({ kind: 'rename', source: edit.oldResource, target: edit.newResource, existing: existing(edit.options) });
		else if (edit.newResource) {
			const data = await edit.options.contents;
			let contents: string | undefined;
			if (data) {
				// The language edit remains a text projection. Keep non-text bytes
				// in the local transaction, indexed by their ordered create step.
				try { contents = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data.buffer); }
				catch { binaryCreates?.set(entries.length, data); }
			}
			entries.push({ kind: 'create', resource: edit.newResource, existing: existing(edit.options), ...(contents !== undefined ? { contents } : {}) });
		}
		else entries.push({ kind: 'delete', resource: edit.oldResource!, missing: edit.options.ignoreIfNotExists ? 'ignore' : 'error', mode: edit.options.recursive ? 'recursive' : 'fileOrEmptyDirectory' });
	}
	flushText();
	return normalizeLanguageWorkspaceEdit({ entries });
}

function existing(options: ResourceFileEdit['options']): 'error' | 'overwrite' | 'ignore' {
	return options.ignoreIfExists ? 'ignore' : options.overwrite ? 'overwrite' : 'error';
}

async function rollback(operations: readonly UndoOperation[], execute?: WorkingCopyFileOperationRunner): Promise<unknown[]> {
	const errors: unknown[] = [];
	for (let index = operations.length - 1; index >= 0; index--) {
		try { await operations[index]!(execute); } catch (error) { errors.push(error); }
	}
	return errors;
}

registerSingleton(IBulkEditService, BulkEditService, InstantiationType.Delayed);
