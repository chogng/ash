import { extUri } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IFileTextModelService } from '../../../../workbench/services/textmodelResolver/common/textModelResourceService.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { getArtifactSessionBinding } from '../../../common/artifactSessionBinding.js';
import type { ArtifactToolOperation, IArtifactTools } from '../../../services/appTools/common/artifactTools.js';
import { IArtifactTableService } from '../common/artifactTableService.js';
import { serializeArtifactCanvasDocument } from '../common/model/artifactCanvasDocument.js';
import { IArtifactCanvasEditorService } from './artifactCanvasEditorService.js';
import { isBoundDocsDraft } from './artifactStorage.js';
import { canvasEdits } from './tools/canvasEdits.js';
import { documentEdits } from './tools/documentEdits.js';
import { tableEdits } from './tools/tableEdits.js';

const maxContentBytes = 512 * 1024;

interface ArtifactContent {
	readonly content: string;
	readonly format: string;
	readonly instructions: string;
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
	) { }

	public async execute(caller: { readonly sessionId: string; readonly threadId: string; }, operation: ArtifactToolOperation, signal: AbortSignal): Promise<unknown> {
		const binding = getArtifactSessionBinding(this.storage, caller.sessionId, caller.threadId);
		if (!binding) throw new Error(localize('sessions.artifacts.noBoundArtifact', 'This Session has no bound artifact.'));
		const { resource, kind } = binding;
		switch (kind) {
			case 'docs': {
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
	const digest = await crypto.subtle.digest('SHA-256', content);
	const revision = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
	signal.throwIfAborted();
	if (operation.type === 'readBoundArtifact') return { kind, revision, format: target.format, instructions: target.instructions, content: target.content };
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
