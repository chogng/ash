import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import type { SessionKind } from '../../../../platform/agentHost/common/agent.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { confirmSessionDeletion } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsActions.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ManagementFormField, ManagementFormListRow, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';
import { IChatListCatalog, type ArchivedCatalogConversation, type ChatListSource } from '../../chat/browser/chatListModel.js';

export const archivedChatsSettingsTitle = () => localize({ bundle: 'ash.sessions', key: 'sessions.archive.title' }, 'Archived Chats');

class ArchivedChatsSettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'archived-chats';
	readonly loadForSearch = true;
	readonly groupId = null;
	readonly title = localize({ bundle: 'ash.sessions', key: 'sessions.storage.manageArchivedChats' }, 'Manage archived chats');
	readonly description = '';
	readonly help = localize({ bundle: 'ash.sessions', key: 'sessions.archive.help' }, 'Choose Chat or Code in Conversation type. Use Tab to reach Restore or Delete for a conversation. Delete asks for confirmation. Use Load more to show more archived ChatGPT conversations.');

	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private kind: SessionKind = 'chat';
	private visible = false;
	private pending = false;
	private busy = false;
	private external: { readonly source: NonNullable<ChatListSource['archives']>; readonly scope: string; } | undefined;
	private externalRequest: AbortController | undefined;
	private remoteEntries: readonly ArchivedCatalogConversation[] = [];
	private nextOffset: number | undefined;
	private rows: readonly ManagementFormListRow[] = [];
	private localError = '';
	private externalError = '';
	private actionError = '';
	private readonly kinds = [
		{ value: 'chat', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.chat' }, 'Chat') },
		{ value: 'code', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.code' }, 'Code') },
	] as const;

	constructor(
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ICommandService private readonly commands: ICommandService,
		@IDialogService private readonly dialogs: IDialogService,
		@IChatListCatalog catalog: IChatListCatalog,
	) {
		super();
		this._register(sessions.onDidChange(() => { if (this.visible) this.updateRows(); }));
		this._register(toDisposable(() => this.externalRequest?.abort()));
		this._register(autorun(reader => {
			let current: typeof this.external;
			for (const { archives } of catalog.sources) {
				const scope = archives?.scope.read(reader);
				if (archives && scope) current ??= { source: archives, scope };
			}
			if (current?.source === this.external?.source && current?.scope === this.external?.scope) return;
			this.external = current;
			this.resetExternal();
		}));
	}

	get fields(): readonly ManagementFormField[] {
		const loading = this.pending || !!this.externalRequest;
		return [
			{
				kind: 'select', id: 'kind', nodeId: 'archivedChats.kind', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.kind' }, 'Conversation type'),
				value: this.kind, options: this.kinds, enabled: true,
				setValue: value => {
					if (value !== 'chat' && value !== 'code' || value === this.kind) return;
					this.kind = value;
					this.actionError = '';
					this.resetExternal();
				},
			},
			{
				kind: 'status', id: 'status',
				text: this.actionError || this.localError || this.externalError
					|| (loading ? localize({ bundle: 'ash.sessions', key: 'sessions.archive.loading' }, 'Loading archived chats…')
						: this.rows.length ? '' : localize({ bundle: 'ash.sessions', key: 'sessions.archive.empty' }, 'No archived chats')),
			},
			{ kind: 'list', id: 'conversations', projectRows: true, label: archivedChatsSettingsTitle(), rows: this.rows, actionsEnabled: !this.busy },
			{
				kind: 'action', id: 'more', nodeId: 'archivedChats.loadMore', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.more' }, 'Load more'),
				hidden: this.nextOffset === undefined,
				enabled: this.nextOffset !== undefined && !loading && !this.busy,
				run: async () => { if (this.nextOffset !== undefined) await this.loadExternal(this.nextOffset); },
			},
		];
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (visible) void this.load();
		this.resetExternal();
	}

	private async load(): Promise<void> {
		if (this.pending) return;
		this.pending = true;
		this.localError = '';
		this.changed.fire();
		try { await this.sessions.initialize(); }
		catch { this.localError = localize({ bundle: 'ash.sessions', key: 'sessions.archive.loadFailed' }, 'Could not load archived chats.'); }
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
		if (this.kind === 'chat' && this.external) void this.loadExternal(0);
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
			if (!request.signal.aborted) this.externalError = localize({ bundle: 'ash.sessions', key: 'sessions.archive.externalLoadFailed' }, 'Could not load ChatGPT archived chats.');
		} finally {
			if (this.externalRequest === request) {
				this.externalRequest = undefined;
				this.updateRows();
			}
		}
	}

	private updateRows(): void {
		const rows = this.sessions.sessions.filter(session => session.status === 'archived' && session.kind === this.kind)
			.map(session => this.row('local', session.sessionId, session.title,
				() => this.sessions.unarchiveSession(session.sessionId),
				() => this.commands.executeCommand('agentSession.delete', session.sessionId)));
		const external = this.external;
		for (const entry of this.remoteEntries) {
			rows.push(this.row('external', entry.id, entry.title,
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
		this.rows = rows;
		this.changed.fire();
	}

	private row(source: 'local' | 'external', id: string, title: string, restore: () => Promise<unknown>, remove: () => Promise<unknown>): ManagementFormListRow {
		return {
			nodeId: `archivedChats.${source}.${encodeURIComponent(id)}`, label: title, actions: [
				{
					label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.restore' }, 'Restore'),
					ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.archive.restoreChat' }, 'Restore {0}', title),
					run: () => this.act(restore),
				},
				{
					label: localize('sessions.list.delete', 'Delete'),
					ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteChat' }, 'Delete {0}', title),
					run: () => this.act(remove),
				},
			]
		};
	}

	private async act(operation: () => Promise<unknown>): Promise<void> {
		if (this.busy || !this.visible) return;
		this.busy = true;
		this.actionError = '';
		this.changed.fire();
		try { await operation(); }
		catch { this.actionError = localize({ bundle: 'ash.sessions', key: 'sessions.archive.actionFailed' }, 'Could not update the archived chat.'); }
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
	model: new SyncDescriptor(ArchivedChatsSettingsModel),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});
