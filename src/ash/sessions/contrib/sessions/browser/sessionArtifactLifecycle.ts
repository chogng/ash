import { Disposable } from '../../../../base/common/lifecycle.js';
import { basename, dirname, extUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { isUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { FileNotFoundError, IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import type { ISessionArtifactLifecycle, ISessionArtifactPlan } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IArtifactCatalogService } from '../../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { IWorkingCopyBackupService } from '../../../../workbench/services/workingCopy/common/workingCopyBackupService.js';
import { IWorkingCopyService } from '../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { isCodeArtifactThread, migrateArtifactSessionBindings, readArtifactSessionBindings, removeArtifactSessionBindings, type ArtifactSessionBinding } from '../../../common/artifactSessionBinding.js';
import { ICanvasEditorService } from '../../canvasEditor/browser/canvasEditorService.js';
import { DOCX_CONTENT_TYPE, DOCX_MAX_BYTES, isBoundDocsDraft } from '../../docs/common/docs.js';
import { createDocsPackage } from '../../docs/browser/docsWriter.js';
import { ISheetsService } from '../../sheets/common/sheetsService.js';
import { IArtifactPinService } from '../../artifact/browser/artifactPinService.js';
import { activeCanvasKey, activeDocsKey, activeWorkbookKey, getArtifactDraftHome } from '../../artifact/browser/artifactStorage.js';
import { ArtifactVersionHistory } from '../../artifact/browser/artifactVersionHistory.js';

type Output = {
	readonly resource: URI;
	readonly kind: ArtifactSessionBinding['kind'] | 'published';
	readonly id: string;
	readonly code: boolean;
};

async function missing(files: IFileService, resource: URI): Promise<boolean> {
	try { await files.stat(resource); return false; }
	catch (error) {
		if (error instanceof FileNotFoundError) return true;
		throw error;
	}
}

function managedDraft(profile: URI, binding: ArtifactSessionBinding): boolean {
	const { kind, resource } = binding;
	if (kind === 'docs') return isBoundDocsDraft(profile, resource);
	if (kind === 'sheet' || kind === 'data') {
		const file = basename(resource);
		return file.endsWith('.json') && isUuid(file.slice(0, -5))
			&& extUri.isEqual(resource, URI.joinPath(getArtifactDraftHome(profile), 'tables', file));
	}
	const id = basename(resource);
	return isUuid(id) && extUri.isEqual(resource, URI.from({ scheme: 'ash-artifacts', path: `/${kind}/${id}` }));
}

/** Capture ownership before the provider removes the session. A mode switch never transfers ownership. */
export class SessionArtifactLifecycle extends Disposable implements ISessionArtifactLifecycle {
	private readonly mutations = new Set<string>();
	private readonly profile: URI;
	private readonly home: URI;
	private catalogLoaded = false;

	constructor(
		@IInstantiationService private readonly services: IInstantiationService,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@IStorageService private readonly storage: IStorageService,
		@IUserDataProfileService profiles: IUserDataProfileService,
		@ILogService private readonly log: ILogService,
	) {
		super();
		this.profile = profiles.currentProfile.location;
		this.home = getArtifactDraftHome(this.profile);
		migrateArtifactSessionBindings(storage);
		this._register(sessions.onDidDeleteSession(id => {
			// The provider can broadcast before the initiating command returns.
			if (!this.mutations.has(id)) void this.cleanup(id, this.outputs([id]).get(id), 'delete', false);
		}));
		let ready = false;
		const reconcile = () => {
			const connected = sessions.primaryCatalogReady;
			if (connected === ready) return;
			ready = connected;
			if (ready) void this.reconcile();
		};
		this._register(sessions.onDidChange(reconcile));
		reconcile();
	}

	private async readyCatalog(): Promise<IArtifactCatalogService> {
		const catalog = this.services.get(IArtifactCatalogService);
		// Join an in-flight refresh. An empty catalog is a valid result, too.
		if (catalog.loading || catalog.error || !this.catalogLoaded && !catalog.files.length) {
			await catalog.refresh().catch(error => this.log.warn('Artifact catalog unavailable', error));
		}
		this.catalogLoaded = !catalog.error;
		return catalog;
	}

	private async reconcile(): Promise<void> {
		const catalog = await this.readyCatalog();
		if (this.isDisposed) return;
		const ids = new Set(readArtifactSessionBindings(this.storage).map(binding => binding.sessionId));
		for (const { source } of catalog.files) {
			if (source.providerId === LOCAL_AGENT_HOST_PROVIDER_ID && source.accountId === null && isCodeArtifactThread(this.storage, source.sessionId, source.threadId)) ids.add(source.sessionId);
		}
		for (const id of ids) {
			if (this.isDisposed || !this.sessions.primaryCatalogReady) return;
			if (this.sessions.getSession?.(id) || this.mutations.has(id)) continue;
			try {
				// The loaded page excludes older and archived sessions. Only an exact read can prove absence.
				if (await this.sessions.readCatalog(id) || this.isDisposed || !this.sessions.primaryCatalogReady || this.mutations.has(id)) continue;
				await this.cleanup(id, this.outputs([id]).get(id), 'delete', false);
			} catch (error) {
				this.log.warn('Could not verify the owner of an artifact', error);
			}
		}
	}

	private outputs(ids: readonly string[]): Map<string, Output[]> {
		const selected = new Set(ids);
		const outputs = new Map<string, Output[]>();
		const bindings = readArtifactSessionBindings(this.storage);
		const owners = new Map<string, Set<string>>();
		for (const binding of bindings) {
			const key = binding.resource.toString();
			const sessions = owners.get(key) ?? new Set();
			sessions.add(binding.sessionId);
			owners.set(key, sessions);
		}
		const add = (sessionId: string, output: Output) => {
			const list = outputs.get(sessionId) ?? [];
			if (!list.some(item => extUri.isEqual(item.resource, output.resource))) list.push(output);
			outputs.set(sessionId, list);
		};
		for (const binding of bindings) {
			const { sessionId, kind, resource } = binding;
			if (!selected.has(sessionId) || !managedDraft(this.profile, binding) || owners.get(resource.toString())!.size > 1) continue;
			const code = binding.owner ? binding.owner === 'code' : isCodeArtifactThread(this.storage, sessionId, binding.threadId);
			add(sessionId, { resource, kind, code, id: basename(resource).replace(/\.json$/u, '') });
		}
		for (const { source, id, resource, contentType } of this.services.get(IArtifactCatalogService).files) {
			if (!selected.has(source.sessionId) || source.providerId !== LOCAL_AGENT_HOST_PROVIDER_ID || source.accountId !== null
				|| source.partId !== 'markdown' || contentType !== DOCX_CONTENT_TYPE || !/^[a-f0-9]{64}$/u.test(id)
				|| !extUri.isEqual(resource, URI.joinPath(this.profile, 'documents', id + '.docx'))) continue;
			add(source.sessionId, { resource, kind: 'published', id, code: isCodeArtifactThread(this.storage, source.sessionId, source.threadId) });
		}
		return outputs;
	}

	async prepare(ids: readonly string[], operation: 'archive' | 'delete'): Promise<ISessionArtifactPlan | undefined> {
		if (!ids.length) return undefined;
		await this.readyCatalog();
		const captured = this.outputs(ids);
		if (!captured.size) return undefined;
		const items = [...captured.values()].flat();
		const chat = items.some(item => !item.code);
		const code = items.some(item => item.code);
		const detail: string[] = [];
		if (chat && operation === 'delete') detail.push(localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.deleteBlank' }, 'Empty drafts will be deleted. Other Chat artifacts will be kept unless selected below.'));
		if (code && operation === 'delete') detail.push(localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.deleteCode' }, 'Session-only Code artifacts will be deleted. Project files will be kept.'));
		return {
			detail: detail.join(' '),
			checkbox: chat ? {
				checked: false, label: operation === 'archive'
					? localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.archiveRemove' }, 'Permanently delete linked Chat artifacts, even if the chat is restored')
					: localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.deleteRemove' }, 'Also permanently delete linked Chat artifacts')
			} : undefined,
			run: async (id, checked, action) => {
				this.mutations.add(id);
				try {
					const result = await action();
					if (operation === 'delete' || checked && chat) await this.cleanup(id, captured.get(id), operation, checked && chat);
					return result;
				} finally {
					this.mutations.delete(id);
				}
			},
		};
	}

	private async cleanup(id: string, outputs: readonly Output[] | undefined, operation: 'archive' | 'delete', checked: boolean): Promise<void> {
		const removed = new Set<string>();
		let failed = false;
		for (const item of outputs ?? []) {
			if (this.isDisposed) return;
			if (item.code && operation === 'archive') continue;
			try {
				if (await this.remove(id, item, item.code || checked)) {
					removed.add(item.resource.toString());
					const key = item.kind === 'docs' || item.kind === 'published' ? activeDocsKey
						: item.kind === 'sheet' || item.kind === 'data' ? activeWorkbookKey : activeCanvasKey;
					const active = key === activeCanvasKey ? item.id : item.resource.toString();
					if (this.storage.get(key, StorageScope.WORKSPACE) === active) this.storage.remove(key, StorageScope.WORKSPACE);
				}
			} catch (error) {
				failed = true;
				this.log.warn('Could not remove session artifact', error);
			}
		}
		try {
			removeArtifactSessionBindings(this.storage, id, operation === 'archive' ? removed : undefined);
			await this.storage.flush();
		} catch (error) {
			failed = true;
			this.log.warn('Could not clear artifact bindings', error);
		}
		if (failed) this.services.get(INotificationService).warn(localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.cleanupFailed' }, 'Some linked artifacts could not be removed. Check Artifacts.'));
	}

	private async remove(sessionId: string, output: Output, includeContent: boolean): Promise<boolean> {
		const { resource, kind, id } = output;
		if (kind === 'published' && !includeContent) return false;
		const files = this.services.get(IFileService);
		const history = new ArtifactVersionHistory(files, this.home, resource);
		const copies = this.services.get(IWorkingCopyService);
		const editors = this.services.get(IEditorPart);
		const shared = () => readArtifactSessionBindings(this.storage).some(binding => binding.sessionId !== sessionId && extUri.isEqual(binding.resource, resource));
		if (shared() || !includeContent && (await history.list()).length) return false;
		const changed = () => copies.get(resource).some(copy => copy.isDirty || copy.hasExternalChange);
		if (changed() || await this.services.get(IWorkingCopyBackupService).resolve(resource)) {
			if (includeContent) throw new Error('Artifact has unsaved changes');
			return false;
		}
		const pins = this.services.get(IArtifactPinService);
		let remove: () => Promise<void>;
		let unchanged: () => boolean;
		let stored: { resource: URI; revision: string; } | undefined;
		if (kind === 'docs' || kind === 'published') {
			if (kind === 'docs' && !includeContent) {
				const blank = createDocsPackage('', editors.domNode.ownerDocument);
				const content = await files.readFileBytes(resource, { size: DOCX_MAX_BYTES }).catch(error => {
					if (error instanceof FileNotFoundError) return undefined;
					throw error;
				});
				if (!content) return true;
				if (content.bytes.length !== blank.length || !content.bytes.every((byte, i) => byte === blank[i])) return false;
				stored = content;
			}
			unchanged = () => true;
			remove = async () => {
				if (kind === 'published') {
					if (!await this.services.get(IArtifactCatalogService).removeDocument(sessionId, id)) throw new Error('Document unavailable or shared');
				} else {
					await files.delete(resource, 'ignore', 'fileOrEmptyDirectory');
					if (!(await files.readDirectory(dirname(resource))).length) await files.delete(dirname(resource), 'ignore', 'fileOrEmptyDirectory');
				}
				await history.remove();
			};
		} else if (kind === 'sheet' || kind === 'data') {
			const sheets = this.services.get(ISheetsService);
			await sheets.ready;
			const book = sheets.drafts.get().get(id);
			if (!book) return missing(files, resource);
			if (book.kind !== kind || !extUri.isEqual(sheets.resource(book), resource)) return false;
			const identity = { type: 'table' as const, id };
			const version = book.version.get();
			if (!includeContent && (pins.has(identity) || version || book.title.get() || !Array.isArray(book.content) || book.rows.length !== 1 || book.columnCount !== 1 || book.rows[0][0] !== '')) return false;
			if (book.revision) stored = { resource, revision: book.revision };
			unchanged = () => book.version.get() === version;
			remove = async () => {
				await sheets.delete(book);
				pins.setPinned(identity, false);
			};
		} else {
			const canvases = this.services.get(ICanvasEditorService);
			await canvases.loadArtifactDocuments();
			const document = canvases.artifactDocuments.get().get(id);
			if (!document) return missing(files, URI.joinPath(this.home, kind, id + '.ash-design'));
			if (document.artifactKind !== kind || !extUri.isEqual(document.resource, resource)) return false;
			const identity = { type: 'canvas' as const, id };
			const { model } = document;
			const { title, background, shapes, assets, resources } = model.value;
			if (!includeContent && (pins.has(identity) || model.canUndo || model.canRedo || title || background || shapes.length || assets.length || resources)) return false;
			if (document.savedResource && document.savedRevision) stored = { resource: document.savedResource, revision: document.savedRevision };
			const version = model.version;
			unchanged = () => model.version === version && !document.hasExternalChange && !document.needsSaveRetry && !document.isBusy;
			remove = async () => {
				await canvases.deleteArtifactDocument(document);
				pins.setPinned(identity, false);
			};
		}
		if (shared() || !unchanged() || changed()) return false;
		for (const group of editors.groups) {
			for (const { input } of [...group.editors]) {
				if (extUri.isEqual(input.resource, resource) && !await group.closeEditor(input)) throw new Error('Artifact editor is still open');
			}
		}
		if (stored && (await files.readFileBytes(stored.resource)).revision !== stored.revision) throw new Error('Artifact changed on disk');
		if (this.isDisposed || shared() || !unchanged() || changed()) return false;
		await remove();
		return true;
	}
}
