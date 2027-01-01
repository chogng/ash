import { artifactDigest } from '../common/artifactStorage.js';
import { artifactFilesRoot } from '../../../../platform/artifactCatalog/common/artifactFiles.js';
import { IArtifactAssetContextService } from '../../assets/browser/artifactAssetContextService.js';
import { searchArtifactAssets } from '../../assets/browser/artifactAssetSearch.js';
import type { ArtifactCaller, ArtifactHostOperation, ArtifactHostResult, DesignSystemOperation } from '../../../../platform/agentHost/common/appServerApi.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { createChatArtifact } from './newArtifactAction.js';
import { artifactDraftProvider, artifactUnavailable, mismatchedEdit, revisionConflict, type ArtifactContent, type ArtifactSnapshot } from '../common/artifactDraftService.js';
import { LRUCache } from '../../../../base/common/map.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { localize } from '../../../../nls.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { getThreadArtifactBindings, type ArtifactSessionBinding } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { IDesignSystemTools, type IArtifactHost } from '../../../services/artifact/common/artifactHost.js';
import { ArtifactVersionHistory } from './artifactVersionHistory.js';

const maxContentBytes = 512 * 1024;

/** Agent operations use the same model and save path as manual editing. */
export class ArtifactHost implements IArtifactHost {
	declare readonly _serviceBrand: undefined;
	private readonly createdDocs = new LRUCache<string, string>(128);

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IFileService private readonly files: IFileService,
		@INotificationService private readonly notifications: INotificationService,
		@IStorageService private readonly storage: IStorageService,
		@IUserDataProfileService private readonly profiles: IUserDataProfileService,
	) { }

	public designSystems(caller: ArtifactCaller, operation: DesignSystemOperation, signal: AbortSignal): Promise<unknown> {
		return this.instantiation.get(IDesignSystemTools).execute(caller, operation, signal);
	}

	public async searchArtifactAssets(caller: ArtifactCaller, query: string, offset: number, signal: AbortSignal): Promise<unknown> {
		const { artifact, sessionId, threadId } = caller;
		if (artifact.type === 'bound' && !getThreadArtifactBindings(this.storage, sessionId, threadId).some(item => item.bindingId === artifact.bindingId && item.kind === artifact.kind)) throw artifactUnavailable();
		return searchArtifactAssets(this.instantiation.get(IArtifactAssetContextService), caller, query, offset, signal);
	}

	public async execute(caller: ArtifactCaller, operation: ArtifactHostOperation, signal: AbortSignal, recordFileRevision?: (revision: string) => void): Promise<ArtifactHostResult> {
		const { sessionId, threadId, turnId, artifact } = caller;
		const key = JSON.stringify([sessionId, threadId, turnId]);
		const bindings = getThreadArtifactBindings(this.storage, sessionId, threadId);
		// A queued or delayed first call must resolve the submitted target, even after a tab switch.
		const matches = bindings.filter(item => artifact.type === 'bound'
			? item.bindingId === artifact.bindingId
			: item.creation?.turnId === turnId);
		if (matches.length > 1) throw artifactUnavailable();
		let binding: ArtifactSessionBinding | undefined = matches[0];
		if (operation.type === 'createArtifact') {
			if (binding || artifact.type !== 'create' || artifact.kind !== operation.kind) throw artifactUnavailable();
			binding = await this.instantiation.invokeFunction(createChatArtifact, operation, sessionId, threadId, turnId, signal, caller);
			if (binding.kind === 'docs') this.createdDocs.set(key, binding.resource.toString());
		}
		if (!binding) throw new Error(localize('sessions.artifacts.noBoundArtifact', 'This Session has no bound artifact.'));
		if (binding.kind !== artifact.kind) throw mismatchedEdit();
		const { resource, kind } = binding;
		if (operation.type === 'readBoundData' && kind !== 'data' || operation.type === 'readBoundArtifact' && kind === 'data') throw mismatchedEdit();
		const history = new ArtifactVersionHistory(this.files, artifactFilesRoot(this.profiles.currentProfile.location), resource);
		const recordSaved = async (content: string) => {
			// A history failure after saving must not cause the caller to retry an applied edit.
			try { await history.record(content, 'chat'); }
			catch { this.notifications.warn(localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.archiveFailed' }, 'Changes were saved, but this version could not be added to history.')); }
		};
		const target = binding;
		return this.instantiation.invokeFunction(artifactDraftProvider(kind).withContent, {
			resource, caller, signal, recordFileRevision, createdThisTurn: this.createdDocs.get(key) === resource.toString(),
			recordBefore: content => history.record(content, 'before'), recordSaved,
		}, async content => {
			if (content) return applyArtifactOperation(target, operation, content, signal);
			if (operation.type !== 'createArtifact') throw artifactUnavailable();
			return creationResult(target, operation.content.type !== 'blank');
		});
	}
}

type CreationState = Pick<Extract<ArtifactHostResult, { artifactId: string; }>, 'revision' | 'readOnly' | 'tooLarge'>;

function creationResult(binding: ArtifactSessionBinding, saved: boolean, state?: CreationState): ArtifactHostResult {
	if (!binding.creation) throw artifactUnavailable();
	return { saved, artifactId: binding.creation.id, title: binding.creation.title, kind: binding.kind, ...state };
}

async function applyArtifactOperation(binding: ArtifactSessionBinding, operation: ArtifactHostOperation, target: ArtifactContent, signal: AbortSignal): Promise<ArtifactHostResult> {
	const resource = binding.resource.toString();
	const kind = binding.kind;
	const title = binding.creation?.title;
	const objectId = operation.type === 'readBoundArtifact' ? operation.objectId : undefined;
	if (objectId !== undefined && !target.inspect) throw mismatchedEdit();
	if (operation.type === 'readBoundArtifact' && operation.sheet && !target.sheetPage) throw mismatchedEdit();
	const view = target.inspect?.(objectId) ?? target.content;
	if (view !== undefined && !target.page && new TextEncoder().encode(view).length > maxContentBytes) {
		if (operation.type === 'createArtifact') return creationResult(binding, true, { tooLarge: true });
		throw contentTooLarge();
	}
	const revision = await artifactRevision(resource, target);
	signal.throwIfAborted();
	if (operation.type === 'createArtifact') return creationResult(binding, operation.content.type !== 'blank', { revision, readOnly: target.readOnly });
	if (operation.type === 'readBoundData') {
		if (!target.page) throw mismatchedEdit();
		const page = checkedPage(target.page(operation.offset));
		return { kind, title, revision, format: target.format, ...page };
	}
	if (operation.type === 'readBoundArtifact') {
		const result = { kind, title, revision, format: target.format, readOnly: target.readOnly };
		if (target.sheetPage) {
			if (operation.sheet?.revision !== undefined && operation.sheet.revision !== revision) throw revisionConflict();
			return { ...result, ...checkedPage(target.sheetPage(operation.sheet ?? {}, revision)) };
		}
		return { ...result, content: view };
	}
	if (revision !== operation.revision) throw revisionConflict();
	const saved = await target.commit(operation);
	return { saved: true, kind, title, revision: await artifactRevision(resource, saved) };
}

function checkedPage<T extends object>(page: T): T {
	if (new TextEncoder().encode(JSON.stringify(page)).length > maxContentBytes) throw contentTooLarge();
	return page;
}

function artifactRevision(resource: string, target: ArtifactSnapshot): Promise<string> {
	return artifactDigest(JSON.stringify([resource, target.version, target.content]));
}

function contentTooLarge(): Error {
	return new Error(localize('sessions.artifacts.toolContentTooLarge', 'The artifact content exceeds the tool size limit.'));
}
