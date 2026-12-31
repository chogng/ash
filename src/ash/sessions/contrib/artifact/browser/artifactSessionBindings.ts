import { Disposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { extUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { artifactFilesRoot } from '../../../../platform/artifactCatalog/common/artifactFiles.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { IWorkingCopyBackupService } from '../../../../workbench/services/workingCopy/common/workingCopyBackupService.js';
import { IWorkingCopyService } from '../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { discardUntitledArtifact, isPristineUntitledArtifact, isUntitledArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { archivedArtifactSessions, archivedArtifactsPrefix, managedArtifactId } from '../common/artifactStorage.js';
import { IArtifactPinService } from './artifactPinService.js';
import { ArtifactVersionHistory } from './artifactVersionHistory.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { migrateArtifactSessionBindings, readArtifactSessionBindings, removeArtifactSessionBindings, type ArtifactSessionBinding } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { localize } from '../../../../nls.js';
import type { ArtifactIdentity } from '../../../../platform/artifactIntegrations/common/artifactLink.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import type { ISessionArtifactActions, ISessionArtifactChoice } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { IArtifactCatalogService } from '../../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { IShareLinkService } from '../../share/browser/share.js';
import { ArtifactCardActions } from './artifactCardActions.js';
import { resolveArtifactCards, type ArtifactCard } from './artifactCatalog.js';

function managedIdentity({ kind, resource }: ArtifactSessionBinding, profile: URI): ArtifactIdentity | undefined {
	const id = managedArtifactId(kind, resource, profile);
	const type = kind === 'docs' || kind === 'sheet' || kind === 'data' ? kind : 'canvas';
	return id ? { type, id } : undefined;
}

interface LinkedArtifact {
	readonly resource: URI;
	readonly card: ArtifactCard;
	readonly unchanged: () => Promise<boolean>;
}

export class ArtifactSessionBindings extends Disposable implements ISessionArtifactActions {
	declare readonly _serviceBrand: undefined;
	static readonly ID = 'sessions.artifactBindings';

	constructor(
		@IInstantiationService private readonly services: IInstantiationService,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@IStorageService private readonly storage: IStorageService,
		@ILogService private readonly log: ILogService,
		@IShareLinkService private readonly shares: IShareLinkService,
	) {
		super();
		migrateArtifactSessionBindings(storage);
		this._register(sessions.onDidDeleteSession(id => this.detach(id)));
		this._register(sessions.onDidChangeSessions(({ added, changed }) => {
			for (const session of [...added, ...changed]) {
				if (!session.isArchived.get()) this.restore(session.sessionId);
			}
		}));
		let ready = false;
		const reconcile = () => {
			if (ready === sessions.primaryCatalogReady) return;
			ready = sessions.primaryCatalogReady;
			if (ready) void this.reconcile();
		};
		this._register(sessions.onDidChange(reconcile));
		reconcile();
	}

	async prepare(ids: readonly string[], operation: 'archive' | 'delete'): Promise<ISessionArtifactChoice | undefined> {
		if (!ids.length) return;
		const selected = new Set(ids);
		const linked = new Map<string, LinkedArtifact[]>();
		try {
			const catalog = this.services.get(IArtifactCatalogService);
			if (catalog.loading || catalog.error || !catalog.files.length) {
				await catalog.refresh().catch(error => this.log.warn('Could not refresh published documents', error));
			}
			const profile = this.services.get(IUserDataProfileService).currentProfile.location;
			const candidates = new Map<string, { sessionId: string; identity: ArtifactIdentity; }>();
			for (const binding of readArtifactSessionBindings(this.storage)) {
				const { sessionId, resource } = binding;
				if (!selected.has(sessionId) || isUntitledArtifact(this.storage, resource)) continue;
				const identity = managedIdentity(binding, profile);
				if (identity) candidates.set(resource.toString(), { sessionId, identity });
			}
			for (const { source, resource, id } of catalog.files) {
				// Only a native, profile-owned document can be removed by its provider.
				if (!catalog.error && selected.has(source.sessionId) && source.providerId === LOCAL_AGENT_HOST_PROVIDER_ID && source.accountId === null
					&& /^[a-f0-9]{64}$/u.test(id) && extUri.isEqual(resource, URI.joinPath(profile, 'documents', id + '.docx'))) {
					candidates.set(resource.toString(), { sessionId: source.sessionId, identity: { type: 'docs', id } });
				}
			}
			if (!candidates.size) return;
			const cards = await resolveArtifactCards(this.services, [...candidates.values()].map(item => item.identity));
			for (const card of cards) {
				const resource = card.editorResource ?? card.resource;
				if (!resource || !card.delete) continue;
				const candidate = candidates.get(resource.toString());
				if (!candidate || card.workspaceKey !== candidate.identity.type + ':' + candidate.identity.id) continue;
				const { sessionId } = candidate;
				const item = await this.capture(card, resource, sessionId, operation === 'delete').catch(error => {
					this.log.warn('Could not check a linked artifact', error);
					return undefined;
				});
				if (!item) continue;
				const items = linked.get(sessionId) ?? [];
				items.push(item);
				linked.set(sessionId, items);
			}
		} catch (error) {
			this.log.warn('Could not resolve linked artifacts', error);
			return;
		}
		if (!linked.size) return;
		return {
			checkbox: {
				checked: false, label: operation === 'archive'
					? localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.archiveLinked' }, 'Archive linked artifacts')
					: localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.deleteLinked' }, 'Permanently delete linked artifacts'),
			},
			apply: id => this.apply(id, linked.get(id) ?? [], operation),
		};
	}

	private async capture(card: ArtifactCard, resource: URI, id: string, deleting: boolean): Promise<LinkedArtifact | undefined> {
		const files = this.services.get(IFileService);
		const catalog = this.services.get(IArtifactCatalogService);
		const version = card.previewVersion?.get();
		const file = card.resource;
		if (!file) return;
		const stat = await files.stat(file);
		const eligible = async () => {
			if (card.shareSource && await this.shares.getShareLink(card.shareSource.resource)) return false;
			if (deleting && (stat.readonly || await this.services.get(IWorkingCopyBackupService).resolve(resource)
				|| this.services.get(IWorkingCopyService).get(resource).some(copy => copy.isDirty || copy.hasExternalChange))) return false;
			return !this.isDisposed && !readArtifactSessionBindings(this.storage).some(binding => binding.sessionId !== id && extUri.isEqual(binding.resource, resource))
				&& !catalog.files.some(entry => entry.source.sessionId !== id && extUri.isEqual(entry.resource, resource));
		};
		if (!await eligible()) return;
		return {
			resource, card, unchanged: async () => {
				if (deleting) {
					const current = await files.stat(file);
					if (current.readonly || stat.modifiedAtMillis !== current.modifiedAtMillis || stat.sizeBytes !== current.sizeBytes || version !== card.previewVersion?.get()) return false;
				}
				return eligible();
			},
		};
	}

	private async apply(id: string, items: readonly LinkedArtifact[], operation: 'archive' | 'delete'): Promise<void> {
		const archived: string[] = [];
		let failed = false;
		let actions: ArtifactCardActions | undefined;
		for (const { resource, card, unchanged } of items) {
			try {
				if (!await unchanged()) { failed = true; continue; }
				if (operation === 'archive') archived.push(resource.toString());
				else {
					actions ??= this.services.createInstance(ArtifactCardActions);
					await actions.deleteCard(card, unchanged);
				}
			} catch (error) {
				this.log.warn('Could not update a linked artifact', error);
				failed = true;
			}
		}
		if (archived.length && this.sessions.getSession(id)?.isArchived.get()) {
			this.storage.store(archivedArtifactsPrefix + id, JSON.stringify(archived), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
		if (failed) this.services.get(INotificationService).warn(localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.actionFailed' }, 'Some linked artifacts could not be updated. Check the library.'));
	}

	private async reconcile(): Promise<void> {
		const ids = new Set(readArtifactSessionBindings(this.storage).map(binding => binding.sessionId));
		for (const id of archivedArtifactSessions(this.storage)) ids.add(id);
		for (const id of ids) {
			if (this.isDisposed || !this.sessions.primaryCatalogReady) return;
			try {
				// A page can omit older or archived sessions. Only an exact read can prove absence.
				const session = this.sessions.getSession(id) ?? await this.sessions.readCatalog(id);
				if (this.isDisposed || !this.sessions.primaryCatalogReady) return;
				if (!session && !this.sessions.getSession(id)) this.detach(id);
				else if (session && !session.isArchived.get()) this.restore(id);
			} catch (error) {
				this.log.warn('Could not verify an artifact session', error);
			}
		}
	}

	private restore(id: string): void {
		const key = archivedArtifactsPrefix + id;
		if (this.storage.get(key, StorageScope.WORKSPACE)) this.storage.remove(key, StorageScope.WORKSPACE);
	}

	private detach(id: string): void {
		this.restore(id);
		const drafts = new Map<string, ArtifactSessionBinding>();
		for (const binding of readArtifactSessionBindings(this.storage, id)) {
			if (isPristineUntitledArtifact(this.storage, binding.resource)) drafts.set(binding.resource.toString(), binding);
		}
		removeArtifactSessionBindings(this.storage, id);
		for (const draft of drafts.values()) {
			void this.discardDraft(draft).catch(error => this.log.warn('Could not discard an empty artifact draft', error));
		}
	}

	private async discardDraft(draft: ArtifactSessionBinding): Promise<void> {
		const profile = this.services.get(IUserDataProfileService).currentProfile.location;
		const identity = managedIdentity(draft, profile);
		if (!identity) return;
		const { resource } = draft;
		const history = new ArtifactVersionHistory(this.services.get(IFileService), artifactFilesRoot(profile), resource);
		if ((await history.list()).length || this.isDisposed || await this.services.get(IWorkingCopyBackupService).resolve(resource)) return;
		if (this.isDisposed) return;

		// A save, edit or new binding can arrive while checking history or closing a tab.
		const canDiscard = () => !this.isDisposed && isPristineUntitledArtifact(this.storage, resource)
			&& !this.services.get(IArtifactPinService).has(identity)
			&& !this.services.get(IWorkingCopyService).get(resource).some(copy => copy.isDirty || copy.hasExternalChange)
			&& !readArtifactSessionBindings(this.storage).some(binding => extUri.isEqual(binding.resource, resource));
		for (const group of this.services.get(IEditorPart).groups) {
			for (const { editor } of [...group.editors]) {
				if (extUri.isEqual(editor.resource, resource) && (!canDiscard() || !await group.closeEditor(editor))) return;
			}
		}
		if (canDiscard()) discardUntitledArtifact(this.storage, resource);
	}
}
