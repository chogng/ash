import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { createChatArtifact } from '../../artifact/browser/newArtifactAction.js';
import { LRUCache } from '../../../../base/common/map.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { extUri } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IWorkingCopyService } from '../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { DOCS_EDITOR_ID, isBoundDocsDraft, isLocalDocx } from '../../docs/common/docs.js';
import { DocsWorkingCopy } from '../../docs/browser/docsWorkingCopy.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { getActiveArtifactBinding, getThreadArtifactBindings, type ArtifactSessionBinding } from '../../../common/artifactSessionBinding.js';
import type { ArtifactToolOperation, IArtifactTools } from '../../../services/appTools/common/artifactTools.js';
import { IArtifactDraftService } from '../../artifact/common/artifactDraftService.js';
import { serializeCanvasDocument } from '../../canvasEditor/common/model/canvasDocument.js';
import { ICanvasEditorService } from '../../canvasEditor/browser/canvasEditorService.js';
import { getArtifactDraftHome } from '../../artifact/browser/artifactStorage.js';
import { ArtifactVersionHistory } from '../../artifact/browser/artifactVersionHistory.js';
import { canvasEdits } from '../../canvasEditor/browser/tools/canvasEdits.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { refreshData } from '../../data/browser/dataRefresh.js';
import { dataEdits, dataPage } from '../../data/browser/dataEdits.js';
import { worksheetEdits } from '../../sheets/browser/tools/worksheetEdits.js';

const maxContentBytes = 512 * 1024;

interface ArtifactContent {
	readonly content: string;
	readonly format: string;
	readonly instructions: string;
	readonly version?: string;
	page?(offset: number): ReturnType<typeof dataPage>;
	commit(operation: Exclude<ArtifactToolOperation, { type: 'readBoundArtifact' | 'readBoundData' | 'createArtifact'; }>): Promise<{ content: string; version?: string; }>;
}

/** Agent operations use the same model and save path as manual editing. */
export class ArtifactTools implements IArtifactTools {
	// A tab switch must not redirect subsequent calls in a turn that already read a resource.
	private readonly turnResources = new LRUCache<string, string>(128);
	private readonly createdDocs = new LRUCache<string, string>(128);

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IFileService private readonly files: IFileService,
		@INotificationService private readonly notifications: INotificationService,
		@IStorageService private readonly storage: IStorageService,
		@IArtifactDraftService private readonly store: IArtifactDraftService,
		@ICanvasEditorService private readonly canvases: ICanvasEditorService,
		@IUserDataProfileService private readonly profiles: IUserDataProfileService,
		@IWorkingCopyService private readonly copies: IWorkingCopyService,
	) { }

	public async execute(caller: Parameters<IArtifactTools['execute']>[0], operation: ArtifactToolOperation, signal: AbortSignal): Promise<unknown> {
		const { sessionId, threadId, turnId } = caller;
		const key = turnId && JSON.stringify([sessionId, threadId, turnId]);
		const pinned = key && this.turnResources.get(key);
		let binding: ArtifactSessionBinding | undefined;
		if (operation.type === 'createArtifact') {
			if (!turnId || pinned) throw artifactUnavailable();
			binding = await this.instantiation.invokeFunction(createChatArtifact, operation, sessionId, threadId, turnId, signal);
			if (key && binding.kind === 'docs') this.createdDocs.set(key, binding.resource.toString());
		} else {
			binding = pinned ? getThreadArtifactBindings(this.storage, sessionId, threadId).find(item => item.resource.toString() === pinned)
				: getActiveArtifactBinding(this.storage, sessionId, threadId);
		}
		if (!binding) throw new Error(localize('sessions.artifacts.noBoundArtifact', 'This Session has no bound artifact.'));
		const { resource, kind } = binding;
		if (key && !pinned) this.turnResources.set(key, resource.toString());
		if (operation.type === 'readBoundData' && kind !== 'data' || operation.type === 'readBoundArtifact' && kind === 'data') throw mismatchedEdit();
		const history = new ArtifactVersionHistory(this.files, getArtifactDraftHome(this.profiles.currentProfile.location), resource);
		const recordSaved = async (content: string) => {
			// A history failure after saving must not cause the caller to retry an applied edit.
			try { await history.record(content, 'chat'); }
			catch { this.notifications.warn(localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.archiveFailed' }, 'Changes were saved, but this version could not be added to history.')); }
		};
		switch (kind) {
			case 'docs': {
				if (!isLocalDocx(resource) && !isBoundDocsDraft(this.profiles.currentProfile.location, resource)) {
					throw artifactUnavailable();
				}
				// Only this host's creating turn may lease a managed draft without an editor.
				// A persisted path or an arbitrary local DOCX is never enough to grant access.
				const connected = () => this.copies.get({ resource, typeId: DOCS_EDITOR_ID });
				const owned = key && this.createdDocs.get(key) === resource.toString()
					&& isBoundDocsDraft(this.profiles.currentProfile.location, resource);
				const editor = connected();
				using background = !editor && owned ? await DocsWorkingCopy.open(resource, this.files,
					this.instantiation.get(IEditorPart).domNode.ownerDocument, signal, true, this.storage) : undefined;
				const copy = editor ?? background;
				if (!(copy instanceof DocsWorkingCopy) || copy.hasExternalChange || background && connected()) {
					if (operation.type === 'createArtifact') return operation.content.type === 'blank' ? creationResult(binding, undefined, 'Edit this draft to save it.', false) : creationResult(binding);
					throw artifactUnavailable();
				}
				const currentVersion = () => owned && !copy.isDirty ? copy.savedRevision : copy.editVersion;
				const version = copy.editVersion;
				const source = copy.model.getValue();
				return await applyArtifactOperation(binding, operation, {
					content: source, version: currentVersion(), format: 'docx',
					instructions: 'Paragraphs are separated by newlines. Replace a unique exact plain-text passage inside one paragraph or append new plain-text paragraphs. Do not use Markdown. Fields, drawings and revisions are protected.',
					commit: async edit => {
						if (edit.type !== 'editBoundDocument') throw mismatchedEdit();
						if (copy.supportsVersions) await history.record(source, 'before');
						if (background && connected()) throw revisionConflict();
						const content = await copy.editFromChat(version, edit.edits, signal);
						const savedVersion = currentVersion();
						if (copy.supportsVersions) await recordSaved(content);
						return { content, version: savedVersion };
					},
				}, signal);
			}
			case 'sheet':
			case 'data': {
				const catalog = this.store.forKind(kind);
				await catalog.ready;
				const book = [...catalog.drafts.get().values()].find(book => book.kind === kind && extUri.isEqual(this.store.resource(book), resource));
				if (!book) throw artifactUnavailable();
				const version = book.version.get();
				const snapshot = () => book.kind === 'data'
					? { content: JSON.stringify(book.content), version: String(book.version.get()) }
					: { content: JSON.stringify(book.rows), version: JSON.stringify([book.activeSheet, book.sheet.name, book.version.get()]) };
				const check = () => {
					signal.throwIfAborted();
					if (catalog.drafts.get().get(book.id) !== book || book.version.get() !== version) throw revisionConflict();
				};
				return applyArtifactOperation(binding, operation, {
					...snapshot(),
					format: book.kind === 'data' ? 'data-dashboard-json' : 'sheet-rows-json',
					page: book.kind === 'data' ? offset => { check(); return dataPage(book, offset); } : undefined,
					instructions: book.kind === 'data'
						? 'Source rows are read-only, unfiltered literals. Use stable IDs and one-based columns. Dashboard controls and query filters intersect. Preserve other queries and widgets in setDashboard. Comparisons return percentages.'
						: book.sheet.protected ? 'The active worksheet is protected and read-only.'
							: 'Write rectangular blocks or delete consecutive rows or columns in the active worksheet. Use one-based positions and empty strings for blanks. Formulas support A1 references, arithmetic, SUM, AVERAGE, COUNT, MIN and MAX.',
					commit: async edit => {
						check();
						let apply: () => void;
						if (book.kind === 'data') {
							if (edit.type !== 'editBoundData') throw mismatchedEdit();
							if (edit.edits.length === 1 && edit.edits[0].type === 'refresh') {
								const next = await refreshData(book, this.files, this.instantiation.get(IDialogService), true, signal);
								if (!next) throw new Error('Data refresh cancelled.');
								apply = () => book.restore(next);
							} else {
								const next = dataEdits(book, edit.edits);
								apply = () => book.restore(next);
							}
						} else {
							if (edit.type !== 'editBoundSheet') throw mismatchedEdit();
							if (book.sheet.protected) throw new Error(localize({ bundle: 'ash.artifacts', key: 'sheetReadOnly' }, 'This sheet is protected. Unprotect it to edit cells.'));
							const sheet = worksheetEdits(book.sheet, edit.edits, true);
							apply = () => book.replaceSheet(sheet);
						}
						check();
						await history.record(JSON.stringify(book.content), 'before');
						check();
						apply();
						const saved = snapshot();
						const archived = JSON.stringify(book.content);
						await this.store.save(book);
						await recordSaved(archived);
						return saved;
					},
				}, signal);
			}
			default: {
				await this.canvases.loadArtifactDocuments();
				const document = [...this.canvases.artifactDocuments.get().values()].find(document => document.artifactKind === kind && extUri.isEqual(document.resource, resource));
				if (!document) throw artifactUnavailable();
				await document.ready;
				const current = document.model.value;
				const content = serializeCanvasDocument(current);
				return applyArtifactOperation(binding, operation, {
					content, format: 'ash-canvas-json',
					instructions: 'Use object IDs to address edits. For text sizes use font. Add a frame with a null parent for each slide, conventionally 1920 by 1080. To add text to a slide, use its frame ID as parent. For motion, duration is in milliseconds, keyframes include offset, x, y, rotation and opacity, and repeat controls looping.',
					commit: async edit => {
						if (edit.type !== 'editBoundCanvas') throw mismatchedEdit();
						if (document.isDisposed || document.isBusy || document.hasExternalChange || document.model.value !== current) throw revisionConflict();
						const next = canvasEdits(content, edit.edits);
						if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
						await history.record(content, 'before');
						signal.throwIfAborted();
						if (document.isDisposed || document.isBusy || document.hasExternalChange || document.model.value !== current) throw revisionConflict();
						document.model.applyEdit(next.shapes, current.assets, current.resources);
						const saved = serializeCanvasDocument(document.model.value);
						if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
						await recordSaved(saved);
						return { content: saved };
					},
				}, signal);
			}
		}
	}
}

function creationResult(binding: ArtifactSessionBinding, revision?: string, instructions = 'Saved. Open and read this artifact before editing.', saved = true) {
	return { saved, artifactId: binding.creation?.id, title: binding.creation?.title, kind: binding.kind, revision, instructions };
}

async function applyArtifactOperation(binding: ArtifactSessionBinding, operation: ArtifactToolOperation, target: ArtifactContent, signal: AbortSignal): Promise<unknown> {
	const resource = binding.resource.toString();
	const kind = binding.kind;
	const title = binding.creation?.title;
	if (!target.page && new TextEncoder().encode(target.content).length > maxContentBytes) {
		if (operation.type === 'createArtifact') return creationResult(binding, undefined, 'Saved. The artifact exceeds the tool size limit.');
		throw contentTooLarge();
	}
	const revision = await artifactRevision(resource, target);
	signal.throwIfAborted();
	if (operation.type === 'createArtifact') return creationResult(binding, revision, target.instructions, operation.content.type !== 'blank');
	if (operation.type === 'readBoundData') {
		if (!target.page) throw mismatchedEdit();
		const page = target.page(operation.offset);
		if (new TextEncoder().encode(JSON.stringify(page)).length > maxContentBytes) throw contentTooLarge();
		return { kind, title, revision, format: target.format, instructions: target.instructions, ...page };
	}
	if (operation.type === 'readBoundArtifact') return {
		kind, title, revision, format: target.format, instructions: target.instructions, content: target.content,
	};
	if (revision !== operation.revision) throw revisionConflict();
	const saved = await target.commit(operation);
	return { saved: true, kind, title, revision: await artifactRevision(resource, saved) };
}

async function artifactRevision(resource: string, target: { content: string; version?: string; }): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([resource, target.version, target.content])));
	return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function mismatchedEdit(): Error {
	return new Error(localize('sessions.artifacts.mismatchedToolEdit', 'This edit does not match the bound artifact type.'));
}

function revisionConflict(): Error {
	return new Error(localize('sessions.artifacts.toolRevisionConflict', 'The bound artifact changed. Read it again before saving.'));
}

function artifactUnavailable(): Error {
	return new Error(localize('sessions.artifacts.linkUnavailable', 'This artifact is unavailable.'));
}

function contentTooLarge(): Error {
	return new Error(localize('sessions.artifacts.toolContentTooLarge', 'The artifact content exceeds the tool size limit.'));
}
