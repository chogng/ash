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
import { getActiveArtifactBinding, getThreadArtifactBindings } from '../../../common/artifactSessionBinding.js';
import type { ArtifactToolOperation, IArtifactTools } from '../../../services/appTools/common/artifactTools.js';
import { IArtifactTableService } from '../../table/common/artifactTableService.js';
import { serializeCanvasDocument } from '../../canvasEditor/common/model/canvasDocument.js';
import { ICanvasEditorService } from '../../canvasEditor/browser/canvasEditorService.js';
import { getArtifactDraftHome } from '../../artifact/browser/artifactStorage.js';
import { ArtifactVersionHistory } from '../../artifact/browser/artifactVersionHistory.js';
import { canvasEdits } from '../../canvasEditor/browser/tools/canvasEdits.js';
import { tableEdits } from '../../table/browser/tools/tableEdits.js';

const maxContentBytes = 512 * 1024;

interface ArtifactContent {
	readonly content: string;
	readonly format: string;
	readonly instructions: string;
	readonly version?: string;
	commit(operation: Exclude<ArtifactToolOperation, { type: 'readBoundArtifact'; }>): Promise<void>;
}

/** Agent operations use the same model and save path as manual editing. */
export class ArtifactTools implements IArtifactTools {
	// A tab switch must not redirect subsequent calls in a turn that already read a resource.
	private readonly turnResources = new LRUCache<string, string>(128);

	constructor(
		@IFileService private readonly files: IFileService,
		@INotificationService private readonly notifications: INotificationService,
		@IStorageService private readonly storage: IStorageService,
		@IArtifactTableService private readonly tables: IArtifactTableService,
		@ICanvasEditorService private readonly canvases: ICanvasEditorService,
		@IUserDataProfileService private readonly profiles: IUserDataProfileService,
		@IWorkingCopyService private readonly copies: IWorkingCopyService,
	) { }

	public async execute(caller: Parameters<IArtifactTools['execute']>[0], operation: ArtifactToolOperation, signal: AbortSignal): Promise<unknown> {
		const { sessionId, threadId, turnId } = caller;
		const key = turnId && JSON.stringify([sessionId, threadId, turnId]);
		const pinned = key && this.turnResources.get(key);
		const binding = pinned ? getThreadArtifactBindings(this.storage, sessionId, threadId).find(item => item.resource.toString() === pinned)
			: getActiveArtifactBinding(this.storage, sessionId, threadId);
		if (!binding) throw new Error(localize('sessions.artifacts.noBoundArtifact', 'This Session has no bound artifact.'));
		const { resource, kind } = binding;
		if (key && !pinned) this.turnResources.set(key, resource.toString());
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
				// A persisted path alone cannot grant file access. Only a currently connected copy participates.
				const copy = this.copies.get({ resource, typeId: DOCS_EDITOR_ID });
				if (!(copy instanceof DocsWorkingCopy) || copy.hasExternalChange) throw artifactUnavailable();
				const version = copy.editVersion;
				const source = copy.model.getValue();
				return applyArtifactOperation(resource.toString(), kind, operation, {
					content: source, version, format: 'docx',
					instructions: 'Paragraphs are separated by newlines. Replace a unique exact plain-text passage inside one paragraph or append new plain-text paragraphs. Do not use Markdown. Fields, drawings and revisions are protected.',
					commit: async edit => {
						if (edit.type !== 'editBoundDocument') throw mismatchedEdit();
						if (copy.supportsVersions) await history.record(source, 'before');
						const saved = await copy.editFromChat(version, edit.edits, signal);
						if (copy.supportsVersions) await recordSaved(saved);
					},
				}, signal);
			}
			case 'sheet':
			case 'data': {
				await this.tables.ready;
				const table = [...this.tables.drafts.get().values()].find(table => table.kind === kind && extUri.isEqual(this.tables.resource(table), resource));
				if (!table) throw artifactUnavailable();
				const version = table.version.get();
				return applyArtifactOperation(resource.toString(), kind, operation, {
					content: JSON.stringify(table.rows), format: 'table-rows-json',
					instructions: 'Rows and columns are one-based. Write rectangular blocks or delete consecutive rows or columns. Use an empty string for a blank cell. Formulas start with = where supported.',
					commit: async edit => {
						if (edit.type !== 'editBoundTable') throw mismatchedEdit();
						if (table.version.get() !== version) throw revisionConflict();
						const rows = tableEdits(table.rows, edit.edits);
						await history.record(JSON.stringify(table.rows), 'before');
						signal.throwIfAborted();
						if (this.tables.drafts.get().get(table.id) !== table || table.version.get() !== version) throw revisionConflict();
						table.replaceRows(rows);
						await this.tables.save(table);
						await recordSaved(JSON.stringify(rows));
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
				return applyArtifactOperation(resource.toString(), kind, operation, {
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
					},
				}, signal);
			}
		}
	}
}

async function applyArtifactOperation(resource: string, kind: string, operation: ArtifactToolOperation, target: ArtifactContent, signal: AbortSignal): Promise<unknown> {
	const content = new TextEncoder().encode(target.content);
	if (content.length > maxContentBytes) throw contentTooLarge();
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([resource, target.version, target.content])));
	const revision = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
	signal.throwIfAborted();
	if (operation.type === 'readBoundArtifact') return {
		kind, revision, format: target.format, instructions: target.instructions, content: target.content,
	};
	if (revision !== operation.revision) throw revisionConflict();
	await target.commit(operation);
	return { saved: true };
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
