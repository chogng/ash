import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, observableFromEvent } from '../../../../base/common/observable.js';
import { localize, localize2 } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IProjectService, type ProjectScope, type ProjectSummary } from '../../../../platform/projects/common/projectService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IProfileStorageService } from '../../../../platform/storage/common/profileStorageService.js';
import { ISessionArtifactLifecycle } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { confirmSessionDeletion, reviewSessionDeletion, runSessionAction, sessionArtifactConfirmation } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsActions.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { getSessionWindowMode } from '../../../../workbench/services/sessions/common/session.js';
import { AgentWindowModeContext, getAgentWindowMode } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ManagementSnapshot } from '../../../../workbench/services/management/browser/managementSections.js';
import type { ManagementFormField, ManagementFormListRow, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';
import { IAppServerRemoteAgentService } from '../../../../workbench/services/remote/common/appServerRemoteAgentService.js';
import { IChatListCatalog, type ArchivedCatalogConversation, type ChatListSource } from '../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';

export const archivedChatsSettingsTitle = localize2({ bundle: 'ash.sessions', key: 'sessions.archive.title' }, 'Archived');

class ArchiveProjects extends ManagementSnapshot<{ scope: ProjectScope; items: readonly ProjectSummary[]; }> {
	constructor(projects: IProjectService, remote: IAppServerRemoteAgentService, private readonly context: IContextKeyService) {
		super(async () => {
			const scope = getAgentWindowMode(context);
			const summaries = await projects.list(scope);
			const items = await Promise.all(summaries.map(project => project.sessionIds || !project.sessionCount ? project : projects.read(project.id, scope)));
			return { scope, items };
		}, remote);
		this._register(projects.onDidChange(() => { void this.refresh(); }));
		this._register(context.onDidChangeContext(event => {
			if (event.keys.has(AgentWindowModeContext.key)) void this.refresh();
		}));
	}

	get projects(): readonly ProjectSummary[] { return this.snapshot.value?.scope === getAgentWindowMode(this.context) ? this.snapshot.value.items : []; }
	get loading(): boolean { return this.snapshot.kind === 'loading'; }
	get failed(): boolean { return this.snapshot.kind === 'error'; }
}

class ArchivedChatsSettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'archived-chats';
	readonly loadForSearch = true;
	readonly groupId = null;
	readonly title = archivedChatsSettingsTitle.value;
	readonly hideInnerTitle = true;
	readonly description = '';
	readonly help = localize({ bundle: 'ash.sessions', key: 'sessions.archive.help' }, 'Use the Left and Right Arrow keys to move between Sessions and Projects. Press Enter or Space to activate a tab. In Sessions, press Tab to reach Unarchive or Delete. More actions lets you delete all archived sessions after confirmation. Choose Load more when available to see more sessions. In Projects, choose Restore to return a project to the sidebar.');

	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private mode: ProjectScope;
	private collection: 'sessions' | 'projects' = 'sessions';
	private visible = false;
	private pending = false;
	private busy = false;
	private readonly projects: ArchiveProjects;
	private external: { readonly source: NonNullable<ChatListSource['archives']>; readonly scope: string; } | undefined;
	private externalRequest: AbortController | undefined;
	private bulkRequest: AbortController | undefined;
	private remoteEntries: readonly ArchivedCatalogConversation[] = [];
	private nextOffset: number | undefined;
	private rows: readonly ManagementFormListRow[] = [];
	private localError = '';
	private externalError = '';
	private actionError = '';
	constructor(
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ICommandService private readonly commands: ICommandService,
		@IDialogService private readonly dialogs: IDialogService,
		@IProjectService private readonly projectService: IProjectService,
		@IAppServerRemoteAgentService remote: IAppServerRemoteAgentService,
		@IChatListCatalog catalog: IChatListCatalog,
		@IInstantiationService private readonly services: IInstantiationService,
	) {
		super();
		const context = services.get(IContextKeyService);
		const windowMode = observableFromEvent(this, context.onDidChangeContext, () => getAgentWindowMode(context));
		this.mode = windowMode.get();
		this.projects = this._register(new ArchiveProjects(projectService, remote, context));
		this._register(this.projects.onDidChange(() => { if (this.visible) this.updateRows(); }));
		this._register(sessions.onDidChange(() => { if (this.visible && this.collection === 'sessions') this.updateRows(); }));
		this._register(toDisposable(() => {
			this.externalRequest?.abort();
			this.bulkRequest?.abort();
		}));
		this._register(autorun(reader => {
			const mode = windowMode.read(reader);
			let current: typeof this.external;
			for (const { archives } of mode === 'chat' ? catalog.sources : []) {
				const scope = archives?.scope.read(reader);
				if (archives && scope) current ??= { source: archives, scope };
			}
			if (this.mode === mode && current?.source === this.external?.source && current?.scope === this.external?.scope) return;
			this.mode = mode;
			this.external = current;
			this.bulkRequest?.abort();
			this.resetExternal();
		}));
	}

	get fields(): readonly ManagementFormField[] {
		const loading = this.pending || !!this.externalRequest;
		const collections = [
			{
				id: 'sessions',
				label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.sessions' }, 'Sessions'),
			},
			{ id: 'projects', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.projects' }, 'Projects') },
		] as const;
		const external = this.external;
		const moreLocal = this.sessions.hasMoreSessions?.(true) ?? false;
		const showProjects = this.collection === 'projects';
		const rows = showProjects ? this.projectRows() : this.rows;
		return [
			{
				kind: 'tabs', id: 'collection', placement: 'content',
				label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.collection' }, 'Archived content'),
				value: this.collection, options: collections,
				setValue: value => {
					if (value !== 'sessions' && value !== 'projects' || value === this.collection) return;
					this.bulkRequest?.abort();
					this.collection = value;
					this.actionError = '';
					this.updateSources();
				},
			},
			{
				kind: 'headingMenu', id: 'archiveActions', icon: Lxicon.ellipsisLarge,
				label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.actions' }, 'More actions'),
				hidden: showProjects,
				actions: [{
					id: 'archivedChats.deleteAll',
					label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteAllSessions' }, 'Delete all sessions'),
					tooltip: '', destructive: true,
					enabled: !this.busy && !loading && (this.rows.length > 0 || this.nextOffset !== undefined || !!this.externalError),
					run: () => this.deleteAll(external),
				}],
			},
			{
				kind: 'status', id: 'status',
				text: showProjects ? this.projectStatus(rows) : this.actionError || this.localError || this.externalError
					|| this.archiveStatus(loading),
			},
			{ kind: 'list', id: 'conversations', projectRows: true, label: collections.find(tab => tab.id === this.collection)!.label, rows, actionsEnabled: !this.busy },
			{
				kind: 'action', id: 'more', nodeId: 'archivedChats.loadMore', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.more' }, 'Load more'),
				hidden: showProjects || !moreLocal && this.nextOffset === undefined,
				enabled: (moreLocal || this.nextOffset !== undefined) && !loading && !this.busy,
				run: async () => {
					if (moreLocal) await this.load();
					else if (this.nextOffset !== undefined) await this.loadExternal(this.nextOffset);
				},
			},
		];
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (!visible) this.bulkRequest?.abort();
		this.updateSources();
	}

	private updateSources(): void {
		this.projects.setVisible(this.visible);
		if (this.visible && this.collection === 'sessions') void this.load();
		this.resetExternal();
	}

	private projectRows(): readonly ManagementFormListRow[] {
		const restore = (title: string, run: () => Promise<unknown>) => ({
			label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.restoreProject' }, 'Restore'),
			ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.archive.restoreNamedProject' }, 'Restore project {0}', title),
			run: () => this.act(run),
		});
		const rows: ManagementFormListRow[] = this.projects.projects.filter(project => project.archived).map(project => ({
			nodeId: `archivedProjects.${encodeURIComponent(project.id)}`, label: project.name,
			actions: [restore(project.name, () => this.projectService.restore(project))],
		}));
		return rows;
	}

	private projectStatus(rows: readonly ManagementFormListRow[]): string {
		if (this.actionError) return this.actionError;
		const projects = this.projects;
		if (projects.failed) return localize({ bundle: 'ash.sessions', key: 'sessions.archive.projectsLoadFailed' }, 'Could not load archived projects.');
		if (projects.loading) return localize({ bundle: 'ash.sessions', key: 'sessions.archive.projectsLoading' }, 'Loading archived projects…');
		return rows.length ? '' : localize({ bundle: 'ash.sessions', key: 'sessions.archive.projectsEmpty' }, 'No archived projects');
	}

	private archiveStatus(loading: boolean): string {
		if (this.bulkRequest) {
			return localize({ bundle: 'ash.sessions', key: 'sessions.archive.updatingSessions' }, 'Updating archived sessions…');
		}
		if (loading) {
			return localize({ bundle: 'ash.sessions', key: 'sessions.archive.loadingSessions' }, 'Loading archived sessions…');
		}
		if (this.rows.length) { return ''; }
		return localize({ bundle: 'ash.sessions', key: 'sessions.archive.emptySessions' }, 'No archived sessions');
	}

	private async load(): Promise<void> {
		if (this.pending) return;
		this.pending = true;
		this.localError = '';
		this.changed.fire();
		try {
			await this.sessions.initialize();
			if (this.sessions.hasMoreSessions?.(true)) await this.sessions.loadMoreSessions?.(true);
		}
		catch { this.localError = localize({ bundle: 'ash.sessions', key: 'sessions.archive.loadFailed' }, 'Could not load the archive.'); }
		finally {
			this.pending = false;
			if (this.visible && !this.isDisposed) this.updateRows();
		}
	}

	private resetExternal(): void {
		this.externalRequest?.abort();
		this.externalRequest = undefined;
		this.remoteEntries = [];
		this.nextOffset = undefined;
		this.externalError = '';
		if (!this.visible) {
			this.rows = [];
			return;
		}
		this.updateRows();
		if (this.collection === 'sessions' && this.external) void this.loadExternal(0);
	}

	private async loadExternal(offset: number): Promise<void> {
		const external = this.external;
		if (!this.visible || !external || this.externalRequest) return;
		const request = this.externalRequest = new AbortController();
		this.externalError = '';
		this.changed.fire();
		try {
			const page = await external.source.read(external.scope, offset, request.signal);
			if (request.signal.aborted) return;
			this.remoteEntries = [...new Map([...this.remoteEntries, ...page.entries].map(row => [row.id, row])).values()];
			this.nextOffset = page.nextOffset;
		} catch {
			if (!request.signal.aborted) this.externalError = localize({ bundle: 'ash.sessions', key: 'sessions.archive.externalLoadFailed' }, 'Could not load archived chats from the connected service.');
		} finally {
			if (this.externalRequest === request) {
				this.externalRequest = undefined;
				this.updateRows();
			}
		}
	}

	private updateRows(): void {
		if (this.collection === 'projects') {
			this.changed.fire();
			return;
		}
		const memberships = new Map<string, NonNullable<ManagementFormListRow['group']>>();
		for (const project of this.projects.projects) {
			const group = { id: `archivedChats.project.ash.${encodeURIComponent(project.id)}`, label: project.name };
			for (const id of project.sessionIds ?? []) {
				const key = `local:${id}`;
				if (!memberships.has(key)) memberships.set(key, group);
			}
			for (const id of project.externalConversationIds ?? []) {
				const key = `external:${id}`;
				if (!memberships.has(key)) memberships.set(key, group);
			}
		}
		const unassigned = { id: 'archivedChats.unassigned', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.noProject' }, 'No project') };
		const rows = this.archivedSessions()
			.map(session => this.row('local', session.sessionId, session.title.get(), memberships.get(`local:${session.sessionId}`) ?? unassigned,
				() => this.sessions.unarchiveSession(session.sessionId),
				() => this.commands.executeCommand('agentSession.delete', session.sessionId)));
		const external = this.external;
		for (const entry of this.remoteEntries) {
			const group = memberships.get(`external:${entry.id}`) ?? (entry.project ? {
				id: `archivedChats.project.external.${encodeURIComponent(entry.project.id)}`,
				label: entry.project.title ?? localize({ bundle: 'ash.sessions', key: 'sessions.archive.unknownProject' }, 'Unavailable project'),
			} : unassigned);
			rows.push(this.row('external', entry.id, entry.title, group,
				async () => {
					if (this.external !== external) return;
					await entry.restore();
					if (!this.isDisposed && this.external === external) this.resetExternal();
				},
				async () => {
					if (this.external !== external) return;
					await confirmSessionDeletion(this.dialogs, entry.title,
						localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteDetail' }, 'This chat and its history will be permanently deleted.'),
						async () => {
							if (this.isDisposed || this.external !== external) return;
							await entry.remove();
							if (!this.isDisposed && this.external === external) this.resetExternal();
						});
				}));
		}
		this.rows = rows.sort((a, b) => Number(a.group === unassigned) - Number(b.group === unassigned));
		this.changed.fire();
	}

	private archivedSessions() {
		return this.sessions.sessions.filter(session => getSessionWindowMode(session) === this.mode && session.isArchived.get() === true);
	}

	private row(source: 'local' | 'external', id: string, title: string, group: ManagementFormListRow['group'], restore: () => Promise<unknown>, remove: () => Promise<unknown>): ManagementFormListRow {
		return {
			nodeId: `archivedChats.${source}.${encodeURIComponent(id)}`, label: title, group, actions: [
				{
					label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.unarchive' }, 'Unarchive'),
					ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.archive.unarchiveChat' }, 'Unarchive {0}', title),
					run: () => this.act(restore),
				},
				{
					label: localize('sessions.list.delete', 'Delete'),
					ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteChat' }, 'Delete {0}', title),
					tone: 'danger',
					run: () => this.act(remove),
				},
			]
		};
	}

	private async deleteAll(external: ArchivedChatsSettingsModel['external']): Promise<void> {
		if (this.collection !== 'sessions' || this.external !== external) return;
		await this.act(async () => {
			const request = this.bulkRequest = new AbortController();
			this.changed.fire();
			let refreshExternal = false;
			try {
				await this.sessions.refresh();
				while (!request.signal.aborted && this.sessions.hasMoreSessions?.(true)) await this.sessions.loadMoreSessions!(true);
				if (request.signal.aborted) return;
				if (!this.sessions.primaryCatalogReady) throw new Error('Archived session catalog unavailable');
				const sessions = this.archivedSessions();
				// Read every page before removing anything. Deleting shifts the provider's offset pagination.
				const entries = external ? await this.readAllExternal(external, request.signal) : [];
				if (request.signal.aborted || !sessions.length && !entries.length) return;
				const plan = await this.services.getOptional(ISessionArtifactLifecycle)?.prepare(sessions.map(session => session.sessionId), 'delete');
				if (request.signal.aborted) return;
				const confirmation = await reviewSessionDeletion(this.dialogs, {
					message: localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteAllUnifiedConfirm' }, 'Delete all archived sessions?'),
					...sessionArtifactConfirmation(plan, localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteAllDetail' }, 'This permanently deletes the selected items and their history.')),
					primaryButton: localize({ bundle: 'ash.sessions', key: 'sessions.archive.deletePermanently' }, 'Delete permanently'),
					destructive: true,
				}, this.services.getOptional(IProfileStorageService), sessions.map(session => session.sessionId), request.signal);
				if (!confirmation.confirmed) return;
				let failures = 0;
				for (const session of sessions) {
					if (request.signal.aborted) return;
					if (!this.sessions.sessions.some(current => current.sessionId === session.sessionId && current.isArchived.get() === true)) continue;
					try { await runSessionAction(plan, session.sessionId, confirmation.checkboxChecked, () => this.sessions.deleteSession(session.sessionId)); }
					catch { failures++; }
				}
				for (const entry of entries) {
					if (request.signal.aborted) return;
					refreshExternal = true;
					try { await entry.remove(); }
					catch { failures++; }
				}
				if (failures && !request.signal.aborted) {
					this.actionError = localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteAllPartial' }, 'Some archived items could not be deleted.');
				}
			} catch {
				if (!request.signal.aborted) {
					this.actionError = localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteAllFailed' }, 'Could not prepare the archive for deletion.');
				}
			} finally {
				this.bulkRequest = undefined;
				if (refreshExternal && !this.isDisposed && this.visible && this.external === external) this.resetExternal();
			}
		});
	}

	private async readAllExternal({ source, scope }: NonNullable<ArchivedChatsSettingsModel['external']>, signal: AbortSignal): Promise<readonly ArchivedCatalogConversation[]> {
		const entries = new Map<string, ArchivedCatalogConversation>();
		let offset: number | undefined = 0;
		while (offset !== undefined) {
			signal.throwIfAborted();
			const page = await source.read(scope, offset, signal);
			if (page.nextOffset !== undefined && page.nextOffset <= offset) throw new Error('Archive pagination did not advance');
			for (const entry of page.entries) entries.set(entry.id, entry);
			offset = page.nextOffset;
		}
		return [...entries.values()];
	}

	private async act(operation: () => Promise<unknown>): Promise<void> {
		if (this.busy || !this.visible) return;
		const collection = this.collection;
		this.busy = true;
		this.actionError = '';
		this.changed.fire();
		try { await operation(); }
		catch {
			if (this.collection === collection) {
				this.actionError = collection === 'projects'
					? localize({ bundle: 'ash.sessions', key: 'sessions.archive.projectRestoreFailed' }, 'Could not restore the archived project.')
					: localize({ bundle: 'ash.sessions', key: 'sessions.archive.actionFailed' }, 'Could not update the archived chat.');
			}
		}
		finally {
			this.busy = false;
			if (!this.isDisposed && this.visible) this.updateRows();
		}
	}
}

registerSettingsSection({
	id: 'archived-chats',
	categoryId: 'archived-chats',
	host: 'sessions',
	loadOnMount: true,
	editorToolbar: true,
	model: new SyncDescriptor(ArchivedChatsSettingsModel),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});
