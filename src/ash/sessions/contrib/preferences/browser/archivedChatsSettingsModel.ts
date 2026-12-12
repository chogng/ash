import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import type { SessionKind } from '../../../../platform/agentHost/common/agent.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IProjectService, type ProjectSummary } from '../../../../platform/projects/common/projectService.js';
import { confirmSessionDeletion } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsActions.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ManagementSnapshot } from '../../../../workbench/services/management/browser/managementSections.js';
import type { ManagementFormField, ManagementFormListRow, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';
import { IAppServerRemoteAgentService } from '../../../../workbench/services/remote/common/appServerRemoteAgentService.js';
import { IChatListCatalog, type ArchivedCatalogConversation, type ChatListSource } from '../../chat/browser/chatListModel.js';
import { ISymphonyService } from '../../symphony/browser/symphonyService.js';

export const archivedChatsSettingsTitle = () => localize({ bundle: 'ash.sessions', key: 'sessions.archive.title' }, 'Archived');

class ArchiveProjects extends ManagementSnapshot<readonly ProjectSummary[]> {
	constructor(projects: IProjectService, kind: SessionKind, remote: IAppServerRemoteAgentService) {
		super(async () => {
			const summaries = await projects.list(kind);
			return Promise.all(summaries.map(project => project.sessionIds || !project.sessionCount ? project : projects.read(project.id, kind)));
		}, remote);
		this._register(projects.onDidChange(() => { void this.refresh(); }));
	}

	get projects(): readonly ProjectSummary[] { return this.snapshot.value ?? []; }
	get loading(): boolean { return this.snapshot.kind === 'loading'; }
	get failed(): boolean { return this.snapshot.kind === 'error'; }
}

class ArchivedChatsSettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'archived-chats';
	readonly loadForSearch = true;
	readonly groupId = null;
	readonly title = archivedChatsSettingsTitle();
	readonly hideInnerTitle = true;
	readonly description = '';
	readonly help = localize({ bundle: 'ash.sessions', key: 'sessions.archive.help' }, 'Choose Chat or Code, then select Chats, Sessions or Projects. Use the Left and Right Arrow keys to move between tabs and Enter or Space to activate. In Chats or Sessions, use Tab to reach Unarchive or Delete. More actions can delete all archived chats or sessions in the current view after confirmation. In Chat, choose Load more when available to show more archived chats. In Projects, use Restore to return a project to its sidebar.');

	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private kind: SessionKind = 'chat';
	private collection: 'sessions' | 'projects' = 'sessions';
	private readonly watchingSymphony = this._register(new MutableDisposable());
	private visible = false;
	private pending = false;
	private busy = false;
	private readonly projects: Record<SessionKind, ArchiveProjects>;
	private external: { readonly source: NonNullable<ChatListSource['archives']>; readonly scope: string; } | undefined;
	private externalRequest: AbortController | undefined;
	private bulkRequest: AbortController | undefined;
	private remoteEntries: readonly ArchivedCatalogConversation[] = [];
	private nextOffset: number | undefined;
	private rows: readonly ManagementFormListRow[] = [];
	private localError = '';
	private externalError = '';
	private actionError = '';
	private readonly kinds = [
		{ id: 'chat', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.chat' }, 'Chat') },
		{ id: 'code', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.code' }, 'Code') },
	] as const;

	constructor(
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ICommandService private readonly commands: ICommandService,
		@IDialogService private readonly dialogs: IDialogService,
		@IProjectService private readonly projectService: IProjectService,
		@IAppServerRemoteAgentService remote: IAppServerRemoteAgentService,
		@IChatListCatalog catalog: IChatListCatalog,
		@ISymphonyService private readonly symphony: ISymphonyService,
	) {
		super();
		this.projects = { chat: this._register(new ArchiveProjects(projectService, 'chat', remote)), code: this._register(new ArchiveProjects(projectService, 'code', remote)) };
		for (const projects of Object.values(this.projects)) {
			this._register(projects.onDidChange(() => { if (this.visible) this.updateRows(); }));
		}
		this._register(sessions.onDidChange(() => { if (this.visible && this.collection === 'sessions') this.updateRows(); }));
		this._register(autorun(reader => {
			symphony.state.read(reader);
			if (this.watchingSymphony.value) this.changed.fire();
		}));
		this._register(toDisposable(() => {
			this.externalRequest?.abort();
			this.bulkRequest?.abort();
		}));
		this._register(autorun(reader => {
			let current: typeof this.external;
			for (const { archives } of catalog.sources) {
				const scope = archives?.scope.read(reader);
				if (archives && scope) current ??= { source: archives, scope };
			}
			if (current?.source === this.external?.source && current?.scope === this.external?.scope) return;
			this.external = current;
			if (this.kind === 'chat') this.bulkRequest?.abort();
			this.resetExternal();
		}));
	}

	get fields(): readonly ManagementFormField[] {
		const loading = this.pending || !!this.externalRequest;
		const kind = this.kind;
		const collections = [
			{
				id: 'sessions',
				label: kind === 'chat'
					? localize({ bundle: 'ash.sessions', key: 'sessions.archive.chats' }, 'Chats')
					: localize({ bundle: 'ash.sessions', key: 'sessions.archive.sessions' }, 'Sessions'),
			},
			{ id: 'projects', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.projects' }, 'Projects') },
		] as const;
		const external = kind === 'chat' ? this.external : undefined;
		const moreLocal = this.sessions.hasMoreSessions?.(true) ?? false;
		const showProjects = this.collection === 'projects';
		const rows = showProjects ? this.projectRows() : this.rows;
		return [
			{
				kind: 'tabs', id: 'kind', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.kind' }, 'Archive scope'),
				value: this.kind, options: this.kinds,
				setValue: value => {
					if (value !== 'chat' && value !== 'code' || value === this.kind) return;
					this.bulkRequest?.abort();
					this.projects[this.kind].setVisible(false);
					this.kind = value;
					this.actionError = '';
					this.updateSources();
				},
			},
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
				kind: 'headingMenu', id: 'archiveActions', icon: Lxicon.ellipsis,
				label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.actions' }, 'More actions'),
				hidden: showProjects,
				actions: [{
					id: 'archivedChats.deleteAll',
					label: kind === 'chat'
						? localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteAll' }, 'Delete all chats')
						: localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteAllSessions' }, 'Delete all sessions'),
					tooltip: '', destructive: true,
					enabled: !this.busy && !loading && (this.rows.length > 0 || this.nextOffset !== undefined || !!this.externalError),
					run: () => this.deleteAll(kind, external),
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
		this.projects[this.kind].setVisible(this.visible);
		if (this.visible && this.collection === 'projects' && this.kind === 'code' && this.symphony.available) {
			this.watchingSymphony.value ??= this.symphony.watch();
		} else {
			this.watchingSymphony.clear();
		}
		if (this.visible && this.collection === 'sessions') void this.load();
		this.resetExternal();
	}

	private projectRows(): readonly ManagementFormListRow[] {
		const kind = this.kind;
		const restore = (title: string, run: () => Promise<unknown>) => ({
			label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.restoreProject' }, 'Restore'),
			ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.archive.restoreNamedProject' }, 'Restore project {0}', title),
			run: () => this.act(run),
		});
		const rows: ManagementFormListRow[] = this.projects[kind].projects.filter(project => project.archived).map(project => ({
			nodeId: `archivedProjects.${kind}.${encodeURIComponent(project.id)}`, label: project.name,
			actions: [restore(project.name, () => this.projectService.restore(project))],
		}));
		if (kind === 'code') {
			const group = { id: 'archivedProjects.symphony', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.symphonyProjects' }, 'Symphony projects') };
			for (const project of this.symphony.state.get().archivedProjects) {
				rows.push({
					nodeId: `archivedProjects.symphony.${encodeURIComponent(project.id)}`, label: project.name, group,
					actions: [restore(project.name, async () => {
						if (!await this.symphony.restoreProject(project)) throw new Error('Symphony project could not be restored');
					})],
				});
			}
		}
		return rows;
	}

	private projectStatus(rows: readonly ManagementFormListRow[]): string {
		if (this.actionError) return this.actionError;
		const symphony = this.kind === 'code' && this.symphony.available ? this.symphony.state.get() : undefined;
		const projects = this.projects[this.kind];
		if (projects.failed || symphony?.error) return localize({ bundle: 'ash.sessions', key: 'sessions.archive.projectsLoadFailed' }, 'Could not load archived projects.');
		if (projects.loading || symphony && !symphony.loaded) return localize({ bundle: 'ash.sessions', key: 'sessions.archive.projectsLoading' }, 'Loading archived projects…');
		return rows.length ? '' : localize({ bundle: 'ash.sessions', key: 'sessions.archive.projectsEmpty' }, 'No archived projects');
	}

	private archiveStatus(loading: boolean): string {
		if (this.bulkRequest) {
			return this.kind === 'chat'
				? localize({ bundle: 'ash.sessions', key: 'sessions.archive.updating' }, 'Updating archived chats…')
				: localize({ bundle: 'ash.sessions', key: 'sessions.archive.updatingSessions' }, 'Updating archived sessions…');
		}
		if (loading) {
			return this.kind === 'chat'
				? localize({ bundle: 'ash.sessions', key: 'sessions.archive.loading' }, 'Loading archived chats…')
				: localize({ bundle: 'ash.sessions', key: 'sessions.archive.loadingSessions' }, 'Loading archived sessions…');
		}
		if (this.rows.length) { return ''; }
		return this.kind === 'chat'
			? localize({ bundle: 'ash.sessions', key: 'sessions.archive.empty' }, 'No archived chats')
			: localize({ bundle: 'ash.sessions', key: 'sessions.archive.emptySessions' }, 'No archived sessions');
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
		if (this.collection === 'sessions' && this.kind === 'chat' && this.external) void this.loadExternal(0);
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
		for (const project of this.projects[this.kind].projects) {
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
		const rows = this.archivedSessions(this.kind)
			.map(session => this.row('local', session.sessionId, session.title, memberships.get(`local:${session.sessionId}`) ?? unassigned,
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

	private archivedSessions(kind: SessionKind) {
		return this.sessions.sessions.filter(session => session.status === 'archived' && session.kind === kind);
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

	private async deleteAll(kind: SessionKind, external: ArchivedChatsSettingsModel['external']): Promise<void> {
		if (this.collection !== 'sessions' || this.kind !== kind || kind === 'chat' && this.external !== external) return;
		await this.act(async () => {
			const request = this.bulkRequest = new AbortController();
			this.changed.fire();
			let refreshExternal = false;
			try {
				await this.sessions.refresh();
				while (!request.signal.aborted && this.sessions.hasMoreSessions?.(true)) await this.sessions.loadMoreSessions!(true);
				if (request.signal.aborted) return;
				if (!this.sessions.primaryCatalogReady) throw new Error('Archived session catalog unavailable');
				const sessions = this.archivedSessions(kind);
				// Read every page before removing anything. Deleting shifts the provider's offset pagination.
				const entries = external ? await this.readAllExternal(external, request.signal) : [];
				if (request.signal.aborted || !sessions.length && !entries.length) return;
				const tab = this.kinds.find(tab => tab.id === kind)!.label;
				const confirmation = await this.dialogs.confirm({
					message: kind === 'chat'
						? localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteAllConfirm' }, 'Delete all archived chats in {0}?', tab)
						: localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteAllSessionsConfirm' }, 'Delete all archived sessions in {0}?', tab),
					detail: localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteAllDetail' }, 'This permanently deletes the selected items and their history.'),
					primaryButton: localize({ bundle: 'ash.sessions', key: 'sessions.archive.deletePermanently' }, 'Delete permanently'),
					destructive: true,
				});
				if (!confirmation.confirmed) return;
				let failures = 0;
				for (const session of sessions) {
					if (request.signal.aborted) return;
					if (!this.sessions.sessions.some(current => current.sessionId === session.sessionId && current.status === 'archived' && current.kind === kind)) continue;
					try { await this.sessions.deleteSession(session.sessionId); }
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
				if (refreshExternal && !this.isDisposed && this.visible && this.kind === kind && this.external === external) this.resetExternal();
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
