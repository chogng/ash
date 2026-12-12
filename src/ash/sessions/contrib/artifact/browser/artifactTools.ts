import { extUri } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IFileTextModelService } from '../../../../workbench/services/textmodelResolver/common/textModelResourceService.js';
import { IWorkingCopyService } from '../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { DOCX_EDITOR_ID, isLocalDocx } from '../../docs/common/docs.js';
import { IWordConnection } from '../../docs/browser/wordConnection.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { DocxWorkingCopy } from '../../docs/browser/docxWorkingCopy.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { getArtifactSessionBinding, WORD_APPLICATION_SCHEME } from '../../../common/artifactSessionBinding.js';
import type { ArtifactToolOperation, IArtifactTools } from '../../../services/appTools/common/artifactTools.js';
import { IArtifactTableService } from '../common/artifactTableService.js';
import { serializeArtifactCanvasDocument } from '../common/model/artifactCanvasDocument.js';
import { IArtifactCanvasEditorService } from './artifactCanvasEditorService.js';
import { isBoundDocsDraft } from './artifactStorage.js';
import { canvasEdits } from './tools/canvasEdits.js';
import { documentEditRanges, documentEdits } from './tools/documentEdits.js';
import { tableEdits } from './tools/tableEdits.js';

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
	constructor(
		@IStorageService private readonly storage: IStorageService,
		@IFileTextModelService private readonly text: IFileTextModelService,
		@IArtifactTableService private readonly tables: IArtifactTableService,
		@IArtifactCanvasEditorService private readonly canvases: IArtifactCanvasEditorService,
		@IUserDataProfileService private readonly profiles: IUserDataProfileService,
		@IWorkingCopyService private readonly copies: IWorkingCopyService,
		@IInstantiationService private readonly services: IInstantiationService,
	) { }

	public async execute(caller: { readonly sessionId: string; readonly threadId: string; }, operation: ArtifactToolOperation, signal: AbortSignal): Promise<unknown> {
		const binding = getArtifactSessionBinding(this.storage, caller.sessionId, caller.threadId);
		if (!binding) throw new Error(localize('sessions.artifacts.noBoundArtifact', 'This Session has no bound artifact.'));
		const { resource, kind } = binding;
		switch (kind) {
			case 'docs': {
				if (resource.scheme === WORD_APPLICATION_SCHEME) {
					return this.services.get(IWordConnection).withDocument(resource, async (request, id) => {
						signal.throwIfAborted();
						const snapshot = await request({ action: 'read', id });
						if (snapshot.kind === 'tooLarge') { throw contentTooLarge(); }
						if (snapshot.kind !== 'text') { throw artifactUnavailable(); }
						const content = snapshot.content;
						return applyArtifactOperation(kind, operation, {
							content, version: id, format: 'word-app',
							instructions: 'Live Microsoft Word body, including unsaved text. Replace one unique plain-text phrase within a paragraph or append plain paragraphs. Word controls saving and undo.',
							commit: async edit => {
								if (edit.type !== 'editBoundDocument') { throw mismatchedEdit(); }
								const changes = documentEditRanges(content, edit.edits);
								const result = await request({ action: 'edit', id, expected: content, changes });
								if (result.kind === 'conflict') { throw revisionConflict(); }
								if (result.kind === 'inactive') {
									throw new Error(localize({ bundle: 'ash.docs', key: 'wordInactive' }, 'Switch back to the connected document in Word before editing.'));
								}
								if (result.kind !== 'applied') {
									throw new Error(localize({ bundle: 'ash.docs', key: 'wordEditFailed' }, 'Word could not complete the edit. Check the document in Word and read it again before retrying.'));
								}
							},
						}, signal);
					});
				}
				if (isLocalDocx(resource)) {
					// A persisted path alone cannot grant file access. Only a currently connected copy participates.
					const copy = this.copies.get({ resource, typeId: DOCX_EDITOR_ID });
					if (!(copy instanceof DocxWorkingCopy) || copy.hasExternalChange) throw artifactUnavailable();
					const version = copy.editVersion;
					return applyArtifactOperation(kind, operation, {
						content: copy.document.text, version, format: 'docx',
						instructions: 'Paragraphs are separated by newlines. Replace a unique exact plain-text passage inside one paragraph or append new plain-text paragraphs. Do not use Markdown. Fields, drawings and revisions are protected.',
						commit: async edit => {
							if (edit.type !== 'editBoundDocument') throw mismatchedEdit();
							await copy.editFromChat(version, edit.edits, signal);
						},
					}, signal);
				}
				if (!isBoundDocsDraft(this.profiles.currentProfile.location, resource)) throw artifactUnavailable();
				using reference = await this.text.acquire({ resource, languageId: 'markdown', contentType: 'text/markdown' }, signal, { activateLanguageFeatures: false, waitForSyntax: false });
				const model = reference.model;
				const version = model.getVersionId();
				const content = model.getValue();
				return await applyArtifactOperation(kind, operation, {
					content, format: 'markdown', instructions: 'Append Markdown or replace an exact passage from this snapshot. Include any needed line breaks in the edit text.',
					commit: async edit => {
						if (edit.type !== 'editBoundDocument') throw mismatchedEdit();
						if (reference.hasExternalChange || model.getVersionId() !== version) throw revisionConflict();
						const edits = documentEdits(model, content, edit.edits);
						model.pushStackElement();
						model.pushEditOperations(null, edits, null);
						model.pushStackElement();
						await reference.save(signal);
					},
				}, signal);
			}
			case 'sheet':
			case 'data': {
				await this.tables.ready;
				const table = [...this.tables.drafts.get().values()].find(table => table.kind === kind && extUri.isEqual(this.tables.resource(table), resource));
				if (!table) throw artifactUnavailable();
				const version = table.version.get();
				return applyArtifactOperation(kind, operation, {
					content: JSON.stringify(table.rows), format: 'table-rows-json',
					instructions: 'Rows and columns are one-based. Write rectangular blocks or delete consecutive rows or columns. Use an empty string for a blank cell. Formulas start with = where supported.',
					commit: async edit => {
						if (edit.type !== 'editBoundTable') throw mismatchedEdit();
						if (this.tables.drafts.get().get(table.id) !== table || table.version.get() !== version) throw revisionConflict();
						table.replaceRows(tableEdits(table.rows, edit.edits));
						await this.tables.save(table);
					},
				}, signal);
			}
			default: {
				await this.canvases.loadArtifactDocuments();
				const document = [...this.canvases.artifactDocuments.get().values()].find(document => document.artifactKind === kind && extUri.isEqual(document.resource, resource));
				if (!document) throw artifactUnavailable();
				await document.ready;
				const current = document.model.value;
				const content = serializeArtifactCanvasDocument(current);
				return applyArtifactOperation(kind, operation, {
					content, format: 'ash-canvas-json',
					instructions: 'Use object IDs to address edits. For text sizes use font. Add a frame with a null parent for each slide, conventionally 1920 by 1080. To add text to a slide, use its frame ID as parent. For motion, duration is in milliseconds, keyframes include offset, x, y, rotation and opacity, and repeat controls looping.',
					commit: async edit => {
						if (edit.type !== 'editBoundCanvas') throw mismatchedEdit();
						if (document.isDisposed || document.isBusy || document.model.value !== current) throw revisionConflict();
						const next = canvasEdits(content, edit.edits);
						document.model.applyEdit(next.shapes, current.assets, current.resources);
						if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
					},
				}, signal);
			}
		}
	}
}

async function applyArtifactOperation(kind: string, operation: ArtifactToolOperation, target: ArtifactContent, signal: AbortSignal): Promise<unknown> {
	const content = new TextEncoder().encode(target.content);
	if (content.length > maxContentBytes) throw contentTooLarge();
	const digest = await crypto.subtle.digest('SHA-256', target.version ? new TextEncoder().encode(target.version + '\0' + target.content) : content);
	const revision = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
	signal.throwIfAborted();
	if (operation.type === 'readBoundArtifact') return { kind, revision, format: target.format, instructions: target.instructions, content: target.content };
	if (revision !== operation.revision) throw revisionConflict();
	await target.commit(operation);
	if (target.format === 'word-app') { return { applied: true, saved: false }; }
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
