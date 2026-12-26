import { VSBuffer } from '../../../../base/common/buffer.js';
import { TEXT_FILE_WORKING_COPY_TYPE_ID } from '../../workingCopy/common/workingCopy.js';
import { CancellationTokenSource, throwIfCancelled } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableMap, toDisposable, type IDisposable, type IReference } from '../../../../base/common/lifecycle.js';
import { isCancellationError, onUnexpectedError } from '../../../../base/common/errors.js';
import { URI } from '../../../../base/common/uri.js';
import { extUri } from '../../../../base/common/resources.js';
import { Schemas } from '../../../../base/common/network.js';
import { Position } from '../../../../editor/common/core/position.js';
import { Range, type IRange } from '../../../../editor/common/core/range.js';
import { getReferencesAtPosition } from '../../../../editor/contrib/gotoSymbol/browser/goToSymbol.js';
import { prepareRenameAtPosition, renameEditOptions } from '../../../../editor/contrib/rename/browser/rename.js';
import { createLanguageFeatureRequest, isLanguageFeatureRequestCurrent, type WorkspaceEdit, type WorkspaceEditEntry, type LanguageRenameRequest } from '../../../../editor/common/languages.js';
import { IFileTextModelService, TextModelConflictError } from '../../textmodelResolver/common/textModelResourceService.js';
import { type ITextModel } from '../../../../editor/common/model.js';
import { TextModel } from '../../../../editor/common/model/textModel.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { ITextModelService, type ITextModelService as ITextModelServiceContract, type IResolvedTextEditorModel } from '../../../../editor/common/services/resolverService.js';
import { AppServerProtocolClient } from '../../../../platform/agentHost/browser/appServerProtocolClient.js';
import { APP_SERVER_METHODS, APP_SERVER_SERVER_REQUESTS, type LanguageLocationDto, type LanguageRangeDto, type TextDocumentReadParams, type TextDocumentApplyParams, type TextDocumentApplyRenameParams, type TextDocumentApplyResult, type TextDocumentPrepareRenameParams, type TextDocumentPrepareRenameResult, type TextDocumentReadResult, type TextDocumentSymbolParams, type TextDocumentReferencesResult, type TextDocumentListResult } from '../../../../../../.build/protocol/typescript/index.js';
import { AppServerRemoteError } from '../../../../platform/agentHost/common/appServerError.js';
import { FileNotFoundError } from '../../../../platform/files/common/files.js';
import { IBulkEditService, WorkspaceEditConflictError } from '../../../../editor/browser/services/bulkEditService.js';
import { IWorkingCopyService, type IWorkingCopyService as IWorkingCopyServiceContract } from '../../workingCopy/common/workingCopyService.js';
import type { ChatEditSource, ChatEditOutcome } from '../../chat/common/chatService.js';

const MAX_READ_PAGE_BYTES = 256 * 1024;
const MAX_EDIT_BYTES = 10 * 1024 * 1024;
// One extra Unicode scalar lets the tool distinguish an exact fit from a truncated line.
const LINE_PREFIX_UNITS = 2 * (2000 + 1);

interface DocumentEditReview {
	applyEdits(edit: WorkspaceEdit, signal: AbortSignal, source: ChatEditSource): Promise<{ readonly isApplied: boolean; }>;
	finishTurn(source: ChatEditSource, outcome: ChatEditOutcome): Promise<void>;
}

interface DocumentSnapshot extends IDisposable {
	readonly reference: IReference<IResolvedTextEditorModel>;
	readonly resource: URI;
	readonly version: number;
}

interface RenameSnapshot extends IDisposable {
	readonly context: LanguageRenameRequest;
	readonly newName: string;
	readonly edit: WorkspaceEdit;
}

/** Holds protocol snapshot leases; document state, undo and persistence stay in editor services. */
export class AppServerTextDocumentHost extends Disposable {
	private readonly snapshots = this._register(new DisposableMap<string, DocumentSnapshot>());
	private readonly renames = this._register(new DisposableMap<string, RenameSnapshot>());

	constructor(private readonly client: AppServerProtocolClient, private readonly review: DocumentEditReview, @ITextModelService private readonly models: ITextModelServiceContract, @IWorkingCopyService private readonly workingCopies: IWorkingCopyServiceContract, @ILanguageFeaturesService private readonly languageFeatures: ILanguageFeaturesService, @IBulkEditService private readonly bulkEdits: IBulkEditService, @IFileTextModelService private readonly fileModels: IFileTextModelService) {
		super();
		this._register(client.registerRequestHandler(APP_SERVER_SERVER_REQUESTS['textDocument/read'], (params, context) => this.read(params, context.signal)));
		this._register(client.registerRequestHandler(APP_SERVER_SERVER_REQUESTS['textDocument/references'], (params, context) => this.references(params, context.signal)));
		this._register(client.registerRequestHandler(APP_SERVER_SERVER_REQUESTS['textDocument/prepareRename'], (params, context) => this.prepareRename(params, context.signal)));
		this._register(client.registerRequestHandler(APP_SERVER_SERVER_REQUESTS['textDocument/applyRename'], (params, context) => this.applyRename(params, context.signal)));
		this._register(client.registerRequestHandler(APP_SERVER_SERVER_REQUESTS['textDocument/list'], (params, context) => this.list(params.root, context.signal)));
		this._register(client.registerRequestHandler(APP_SERVER_SERVER_REQUESTS['textDocument/apply'], (params, context) => this.apply(params, context.signal)));
		this._register(client.registerRequestHandler(APP_SERVER_SERVER_REQUESTS['textDocument/release'], params => {
			for (const snapshot of params.snapshots) {
				this.snapshots.deleteAndDispose(snapshot);
				this.renames.deleteAndDispose(snapshot);
			}
			return null;
		}));
		this._register(client.onStateChange(state => {
			if (state !== 'ready') {
				this.snapshots.clearAndDisposeAll();
				this.renames.clearAndDisposeAll();
			}
		}));
		this._register(client.onNotification(notification => {
			if (notification.method === 'textDocument/turnFinished') {
				void this.review.finishTurn({ threadId: notification.params.threadId, turnId: notification.params.turnId }, notification.params.outcome).catch(onUnexpectedError);
			}
		}));
	}

	private list(path: string, signal: AbortSignal): TextDocumentListResult {
		throwIfCancelled(signal);
		const root = documentComparisonResource(documentResource(path));
		const documents = this.workingCopies.dirtyWorkingCopies
			.filter(copy => copy.typeId === TEXT_FILE_WORKING_COPY_TYPE_ID && extUri.isEqualOrParent(documentComparisonResource(copy.resource), root))
			.map(copy => ({ relativePath: copy.resource.path.slice(root.path.replace(/\/$/u, '').length).replace(/^\//u, ''), text: copy.backup() }));
		return { kind: 'documents', documents };
	}

	private async read(params: TextDocumentReadParams, signal: AbortSignal): Promise<TextDocumentReadResult> {
		let reference: IReference<IResolvedTextEditorModel> | undefined;
		try {
			throwIfCancelled(signal);
			const resource = documentResource(params.path);
			const mode = params.mode;
			const current = mode && this.fileModels.getModel(resource);
			if (mode?.kind === 'range') {
				return current ? readModelRange(current, mode.offset, mode.limit) : { kind: 'unloaded' };
			}
			if (mode?.kind === 'checked' && mode.version !== (current ? modelVersion(current) : null)) {
				return { kind: 'conflict' };
			}
			// A disk page must resolve through its own authorized read. A concurrent
			// opener or an edit while the model is loading invalidates that baseline.
			let expected = mode?.version;
			let readFromDisk = false;
			using added = expected === null ? this.fileModels.onModelAdded(model => {
				if (readFromDisk && expected === null && this.fileModels.getModel(resource) === model) {
					expected = modelVersion(model);
				}
			}) : undefined;
			reference = await this.resolveDocument(resource, params, signal, () => { readFromDisk = true; });
			// Resolution is not cancellable. Closing must also release a late result.
			throwIfCancelled(signal);
			this.assertNotDisposed();
			const model = reference.object.textEditorModel;
			if (mode && expected !== modelVersion(model)) { return { kind: 'conflict' }; }
			if (mode && model.getValueLength() > MAX_EDIT_BYTES) {
				return { kind: 'failed', message: 'Document exceeds the 10 MiB edit limit' };
			}
			// Readers own independent leases, even for the same model. Another agent's
			// read must not invalidate a pending edit; only a changed version does that.
			if (this.snapshots.size >= 128) { throw new Error('Document snapshot limit reached'); }
			const text = model.getValue();
			// UTF-8 needs at most three bytes per UTF-16 code unit. Only large
			// checked snapshots need an exact size check before crossing the wire.
			if (mode && text.length * 3 > MAX_EDIT_BYTES && VSBuffer.fromString(text).byteLength > MAX_EDIT_BYTES) {
				return { kind: 'failed', message: 'Document exceeds the 10 MiB edit limit' };
			}
			const id = crypto.randomUUID();
			const ownedReference = reference;
			this.snapshots.set(id, { reference: ownedReference, resource, version: model.getVersionId(), ...toDisposable(() => ownedReference.dispose()) });
			reference = undefined;
			return { kind: 'document', snapshot: id, text };
		} catch (error) {
			if (isCancellationError(error)) { throw error; }
			if (params.mode?.kind === 'checked' && error instanceof TextModelConflictError) { return { kind: 'conflict' }; }
			if (error instanceof FileNotFoundError || error instanceof AppServerRemoteError && error.errorName === 'FileSystemNotFound') { return { kind: 'notFound' }; }
			return { kind: 'failed', message: String(error) };
		} finally {
			reference?.dispose();
		}
	}

	private resolveDocument(resource: URI, params: TextDocumentReadParams, signal: AbortSignal, onDiskRead?: () => void): Promise<IReference<IResolvedTextEditorModel>> {
		return this.models.createModelReference(resource, {
			readFile: async (target, encoding, options, readSignal) => {
				throwIfCancelled(signal);
				throwIfCancelled(readSignal);
				const { candidateGuessEncodings, ...decoding } = options ?? {};
				const result = await this.client.request(APP_SERVER_METHODS['fs/readFile'], {
					path: params.path, readAccess: params.readAccess, encoding,
					...decoding,
					...(candidateGuessEncodings === undefined ? {} : { candidateGuessEncodings: [...candidateGuessEncodings] }),
				});
				throwIfCancelled(signal);
				throwIfCancelled(readSignal);
				onDiskRead?.();
				return { resource: target, content: result.content, revision: result.revision, ...(result.encoding === undefined ? {} : { encoding: result.encoding }) };
			},
		});
	}

	private async references(params: TextDocumentSymbolParams, signal: AbortSignal): Promise<TextDocumentReferencesResult> {
		try {
			throwIfCancelled(signal);
			const resource = documentResource(params.path);
			using reference = await this.resolveDocument(resource, params, signal);
			throwIfCancelled(signal);
			this.assertNotDisposed();
			const model = reference.object.textEditorModel;
			const position = new Position(params.position.lineIndex + 1, params.position.columnIndex + 1);
			if (!(model instanceof TextModel)) { return { kind: 'unavailable' }; }
			if (!model.validatePosition(position).equals(position)) { return { kind: 'failed', message: 'Symbol position is outside the document' }; }
			if (!this.languageFeatures.referenceProvider.has(model)) { return { kind: 'unavailable' }; }
			const version = model.getVersionId();
			const languageId = model.getLanguageId();
			const failures: unknown[] = [];
			using source = CancellationTokenSource.fromAbortSignal(signal);
			const references = await getReferencesAtPosition(this.languageFeatures.referenceProvider, model, position, false, false, source.token, error => failures.push(error));
			throwIfCancelled(signal);
			if (model.isDisposed() || model.getVersionId() !== version || model.getLanguageId() !== languageId) { return { kind: 'conflict' }; }
			if (failures.length && !references.length) { return { kind: 'failed', message: String(failures[0]) }; }
			const locations = new Map<string, LanguageLocationDto>();
			for (const reference of references) {
				if (reference.uri.scheme !== Schemas.file || reference.uri.query || reference.uri.fragment) { continue; }
				const target = reference.targetSelectionRange ?? reference.range;
				const key = `${reference.uri.toString()}:${target.toString()}`;
				if (locations.has(key)) { continue; }
				if (locations.size === 1024) { return { kind: 'references', locations: [...locations.values()], truncated: true }; }
				locations.set(key, { path: reference.uri.fsPath, range: toLanguageRange(reference.range), selectionRange: toLanguageRange(target) });
			}
			return { kind: 'references', locations: [...locations.values()], truncated: failures.length > 0 };
		} catch (error) {
			if (isCancellationError(error)) { throw error; }
			return { kind: 'failed', message: String(error) };
		}
	}

	private async prepareRename(params: TextDocumentPrepareRenameParams, signal: AbortSignal): Promise<TextDocumentPrepareRenameResult> {
		let reference: IReference<IResolvedTextEditorModel> | undefined;
		try {
			throwIfCancelled(signal);
			if (!this.bulkEdits.hasPreviewHandler()) { return { kind: 'unavailable' }; }
			const resource = documentResource(params.target.path);
			reference = await this.resolveDocument(resource, params.target, signal);
			throwIfCancelled(signal);
			this.assertNotDisposed();
			const model = reference.object.textEditorModel;
			const position = new Position(params.target.position.lineIndex + 1, params.target.position.columnIndex + 1);
			if (!(model instanceof TextModel)) { return { kind: 'unavailable' }; }
			if (!model.validatePosition(position).equals(position)) { return { kind: 'failed', message: 'Symbol position is outside the document' }; }
			using source = CancellationTokenSource.fromAbortSignal(signal);
			const context = Object.freeze({ ...createLanguageFeatureRequest(model, model.getLanguageId(), source.token), resource, position });
			const failures: unknown[] = [];
			const target = await prepareRenameAtPosition(this.languageFeatures.renameProvider, context, error => failures.push(error));
			throwIfCancelled(signal);
			if (!isLanguageFeatureRequestCurrent(context)) { return { kind: 'conflict' }; }
			if (!target) { return failures.length ? { kind: 'failed', message: String(failures[0]) } : { kind: 'unavailable' }; }
			if (model.getValueInRange(target.preparation.range) !== params.symbol) { return { kind: 'conflict' }; }
			const result = await target.provider.provideRenameEdits(model, position, params.newName, source.token);
			if (!result) return { kind: 'unavailable' };
			throwIfCancelled(signal);
			if (!isLanguageFeatureRequestCurrent(context)) { return { kind: 'conflict' }; }
			const edits: WorkspaceEditEntry[] = [];
			const paths = new Set<string>();
			for (const entry of result.edits) {
				if (!('textEdit' in entry) || entry.resource.scheme !== Schemas.file || entry.resource.query || entry.resource.fragment) {
					return { kind: 'failed', message: 'Agent rename requires text edits to existing files' };
				}
				const source = documentComparisonResource(resource).toString() === documentComparisonResource(entry.resource).toString();
				if (!source && entry.versionId === undefined && entry.expectedText === undefined) {
					return { kind: 'failed', message: 'The rename provider omitted a document revision' };
				}
				paths.add(entry.resource.fsPath);
				edits.push(source ? { ...entry, versionId: entry.versionId ?? model.getVersionId() } : entry);
			}
			if (!paths.size) { return { kind: 'unavailable' }; }
			if (paths.size > 128 || this.renames.size >= 16 || this.renames.has(params.snapshot)) {
				return { kind: 'failed', message: 'Rename snapshot or target limit reached' };
			}
			const ownedReference = reference;
			this.renames.set(params.snapshot, Object.assign(toDisposable(() => ownedReference.dispose()), {
				context, newName: params.newName, edit: { edits },
			}));
			reference = undefined;
			return { kind: 'prepared', paths: [...paths] };
		} catch (error) {
			if (isCancellationError(error)) { throw error; }
			return { kind: 'failed', message: String(error) };
		} finally {
			reference?.dispose();
		}
	}

	private async applyRename(params: TextDocumentApplyRenameParams, signal: AbortSignal): Promise<TextDocumentApplyResult> {
		using plan = this.renames.deleteAndLeak(params.snapshot);
		if (!plan || !isLanguageFeatureRequestCurrent(plan.context)) { return { kind: 'conflict' }; }
		try {
			using editSource = CancellationTokenSource.fromAbortSignal(signal);
			const result = await this.bulkEdits.apply(plan.edit, {
				...renameEditOptions(plan.newName),
				showPreview: true,
				token: editSource.token,
				validateBeforeCommit: async () => {
					throwIfCancelled(signal);
					if (!isLanguageFeatureRequestCurrent(plan.context)) { throw new WorkspaceEditConflictError(); }
					await this.client.request(APP_SERVER_METHODS['textDocument/confirmRename'], { access: params.access }, { signal });
					if (!isLanguageFeatureRequestCurrent(plan.context)) { throw new WorkspaceEditConflictError(); }
				},
			});
			return { kind: result.isApplied ? 'applied' : 'cancelled' };
		} catch (error) {
			if (error instanceof WorkspaceEditConflictError) { return { kind: 'conflict' }; }
			if (error instanceof AggregateError) { return { kind: 'outcomeUnknown', message: String(error) }; }
			if (isCancellationError(error)) { return { kind: 'cancelled' }; }
			return { kind: 'failed', message: String(error) };
		}
	}

	private async apply(params: TextDocumentApplyParams, signal: AbortSignal): Promise<TextDocumentApplyResult> {
		const consumed = params.changes.flatMap(change => change.kind === 'create' ? [] : [change.snapshot]);
		let applied = false;
		try {
			throwIfCancelled(signal);
			const edits: WorkspaceEditEntry[] = [];
			const resources = new Set<string>();
			for (const change of params.changes) {
				if (change.kind === 'create') {
					const resource = documentResource(change.path);
					claimResource(resources, resource);
					edits.push({ newResource: resource, options: { contents: Promise.resolve(VSBuffer.fromString(change.text)) } });
					continue;
				}
				const snapshot = this.snapshots.get(change.snapshot);
				if (!snapshot || snapshot.reference.object.textEditorModel.getVersionId() !== snapshot.version) { return { kind: 'conflict' }; }
				claimResource(resources, snapshot.resource);
				const model = snapshot.reference.object.textEditorModel;
				// Check the captured version again inside the transaction after asynchronous preflight.
				edits.push({ resource: snapshot.resource, versionId: snapshot.version, textEdit: { range: model.getFullModelRange(), text: change.kind === 'delete' ? model.getValue() : change.text } });
				if (change.kind === 'delete') { edits.push({ oldResource: snapshot.resource }); }
				if (change.kind === 'move') {
					const target = documentResource(change.target);
					claimResource(resources, target);
					edits.push({ oldResource: snapshot.resource, newResource: target });
				}
			}
			const result = await this.review.applyEdits({ edits }, signal, { threadId: params.threadId, turnId: params.turnId });
			if (!result.isApplied) { return { kind: 'cancelled' }; }
			applied = true;
			// File tools participate in executable Agent tasks. Their success means the next
			// process can read the edits; save retains the model and its existing undo history.
			for (const key of resources) {
				for (const copy of this.workingCopies.get(URI.parse(key))) {
					if (copy.isDirty) { await copy.save(signal); }
				}
			}
			return { kind: 'applied' };
		} catch (error) {
			if (applied) { return { kind: 'outcomeUnknown', message: String(error) }; }
			if (error instanceof WorkspaceEditConflictError) { return { kind: 'conflict' }; }
			if (error instanceof AggregateError) { return { kind: 'outcomeUnknown', message: String(error) }; }
			if (isCancellationError(error)) { return { kind: 'cancelled' }; }
			return { kind: 'failed', message: String(error) };
		} finally {
			for (const snapshot of consumed) { this.snapshots.deleteAndDispose(snapshot); }
		}
	}
}

function modelVersion(model: ITextModel): string {
	return `${model.id}:${model.getVersionId()}`;
}

function readModelRange(model: ITextModel, offset: number, limit: number): TextDocumentReadResult {
	if (!Number.isSafeInteger(offset) || offset < 1 || !Number.isSafeInteger(limit) || limit < 1) {
		return { kind: 'failed', message: 'Line offset and limit must be positive integers' };
	}
	// The editor indexes line boundaries, so even distant lines require no prefix scan.
	const last = model.getLineCount();
	const count = last - Number(model.getLineLength(last) === 0);
	const end = Math.min(count + 1, offset + limit);
	const version = modelVersion(model);
	if (offset >= end) { return { kind: 'range', version, text: '', more: false }; }

	// A typical page fits in one slice. Check offsets without extracting the text.
	const range = end <= last ? new Range(offset, 1, end, 1) : new Range(offset, 1, last, model.getLineMaxColumn(last));
	const units = model.getOffsetAt(range.getEndPosition()) - model.getOffsetAt(range.getStartPosition());
	if (units * 3 <= MAX_READ_PAGE_BYTES) {
		return { kind: 'range', version, text: model.getValueInRange(range), more: end <= count };
	}

	const lines: string[] = [];
	const eol = model.getEOL();
	const encoder = new TextEncoder();
	const scratch = new Uint8Array(LINE_PREFIX_UNITS * 3);
	let remaining = MAX_READ_PAGE_BYTES;
	let line = offset;
	for (; line < end; line++) {
		const length = model.getLineLength(line);
		const column = length > LINE_PREFIX_UNITS
			? model.validatePosition(new Position(line, LINE_PREFIX_UNITS + 1)).column
			: length + 1;
		const text = model.getValueInRange(new Range(line, 1, line, column));
		const separator = line < last ? eol : '';
		const bytes = encoder.encodeInto(text, scratch).written + separator.length;
		if (bytes > remaining) { break; }
		remaining -= bytes;
		lines.push(text, separator);
	}
	return { kind: 'range', version, text: lines.join(''), more: line <= count };
}

function documentComparisonResource(resource: URI): URI {
	if (resource.scheme !== Schemas.file || resource.authority) { return resource; }
	const path = resource.toEncodedComponents().path;
	const drive = /^\/([A-Za-z]|%[\dA-Fa-f]{2}):\//u.exec(path)?.[1];
	if (!drive) { return resource; }
	const letter = drive.startsWith('%') ? String.fromCharCode(Number.parseInt(drive.slice(1), 16)) : drive;
	if (!/^[A-Za-z]$/u.test(letter)) { return resource; }
	// Decode only an unreserved drive letter; preserve path case and every other encoded component.
	return resource.withEncodedPath(`/${letter.toLowerCase()}${path.slice(drive.length + 1)}`);
}

function documentResource(path: string): URI {
	if (!/^(?:[a-zA-Z]:[\\/]|\\\\|\/)/u.test(path)) { throw new TypeError('Document path must be absolute'); }
	return URI.file(path);
}

function toLanguageRange(range: IRange): LanguageRangeDto {
	return {
		start: { lineIndex: range.startLineNumber - 1, columnIndex: range.startColumn - 1 },
		end: { lineIndex: range.endLineNumber - 1, columnIndex: range.endColumn - 1 },
	};
}

function claimResource(resources: Set<string>, resource: URI): void {
	const key = resource.toString();
	if (resources.has(key)) { throw new TypeError('Document transaction repeats a resource'); }
	resources.add(key);
}
