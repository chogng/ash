import { timeout } from '../../../../base/common/async.js';
import { safeIntl } from '../../../../base/common/date.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import type { SessionCatalogCursor, SessionListResult } from '../../../../platform/agentHost/common/agent.js';
import { IAgentSessionService } from '../../../../platform/agentHost/common/agentService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { chatDebugSettingsId, chatDebugTitle, OpenChatDebugForSessionCommandId } from '../../../../workbench/contrib/chat/common/chatDebug.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { ManagementSnapshot } from '../../../../workbench/services/management/browser/managementSections.js';
import type { ManagementFormField, ManagementFormListRow, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';
import { IAppServerRemoteAgentService } from '../../../../workbench/services/remote/common/appServerRemoteAgentService.js';

const maxSearchLength = 256;

interface ChatDebugCatalog {
	readonly search: string;
	readonly rows: readonly ManagementFormListRow[];
	readonly nextCursor?: SessionCatalogCursor;
	readonly moreFailed?: boolean;
}

/** Agent Debug Logs reads the connected App Server, so use its catalog and unqualified session IDs. */
export class ChatDebugSessionsSettingsModel extends ManagementSnapshot<ChatDebugCatalog> implements ManagementFormModel {
	readonly categoryId = chatDebugSettingsId;
	readonly itemId = 'chatDebug.conversations';
	readonly groupId = null;
	readonly hideInnerTitle = true;
	readonly description = '';
	private query = '';

	constructor(
		private readonly openChatDebug: (sessionId: string) => Promise<void>,
		@IAgentSessionService private readonly sessions: IAgentSessionService,
		@IAppServerRemoteAgentService remote: IAppServerRemoteAgentService,
	) {
		super(() => this.readPage(), remote);
	}

	get title(): string { return chatDebugTitle.value; }
	get help(): string { return localize({ bundle: 'ash.settings', key: 'chatDebug.conversationsHelp' }, 'Search conversations, then press Tab to reach a result. Enter or Space opens Agent Debug Logs for that conversation. Escape clears the search.'); }
	get ariaBusy(): boolean { return this.snapshot.kind === 'loading'; }
	private get searchTooLong(): boolean { return [...this.query.trim()].length > maxSearchLength; }

	get fields(): readonly ManagementFormField[] {
		const catalog = this.snapshot.value;
		const rows = catalog?.search === this.query.trim() ? catalog.rows : [];
		const search = localize({ bundle: 'ash.settings', key: 'chatDebug.search' }, 'Search conversations');
		return [
			{
				id: 'search', kind: 'text', inputType: 'search', label: search, placeholder: search,
				value: this.query, enabled: this.snapshot.kind !== 'disconnected', setValue: value => this.search(value),
				headingSearch: { clear: () => this.search('') },
			},
			{
				id: 'refresh', kind: 'action', presentation: 'heading', tone: 'quiet', icon: Lxicon.refresh, iconOnly: true,
				label: localize({ bundle: 'ash.settings', key: 'chatDebug.refreshConversations' }, 'Refresh conversations'),
				enabled: !this.ariaBusy && this.snapshot.kind !== 'disconnected', run: () => this.refresh(),
			},
			{ id: 'conversations', kind: 'list', label: this.title, projectRows: true, rows },
			{
				id: 'more', kind: 'action', nodeId: 'chatDebug.loadMore', label: localize({ bundle: 'ash.settings', key: 'chatDebug.more' }, 'Load more'),
				hidden: !catalog?.nextCursor || !rows.length, enabled: !this.ariaBusy,
				run: () => this.refresh(() => this.readPage(catalog)),
			},
			{ id: 'status', kind: 'status', text: this.status(), error: this.snapshot.kind === 'error' || this.snapshot.kind === 'ready' && catalog?.moreFailed },
		];
	}

	private status(): string {
		switch (this.snapshot.kind) {
			case 'idle': return '';
			case 'disconnected': return localize({ bundle: 'ash.settings', key: 'chatDebug.disconnected' }, 'Connect to App Server to view conversations.');
			case 'loading': return localize({ bundle: 'ash.settings', key: 'chatDebug.loading' }, 'Loading conversations…');
			case 'error': return localize({ bundle: 'ash.settings', key: 'chatDebug.loadFailed' }, 'Could not load conversations. Refresh to try again.');
			case 'ready':
				if (this.snapshot.value.moreFailed) return localize({ bundle: 'ash.settings', key: 'chatDebug.moreFailed' }, 'Could not load more conversations.');
				if (this.snapshot.value.rows.length) return '';
				if (this.searchTooLong) return localize({ bundle: 'ash.settings', key: 'chatDebug.searchTooLong' }, 'Search is limited to {0} characters.', maxSearchLength);
				return this.query.trim()
					? localize({ bundle: 'ash.settings', key: 'chatDebug.noMatches' }, 'No matching conversations')
					: localize({ bundle: 'ash.settings', key: 'chatDebug.empty' }, 'No conversations yet');
		}
	}

	private search(value: string): void {
		this.query = value;
		void this.refresh(async token => {
			if (value.trim()) {
				const delay = timeout(150);
				using listener = token.onCancellationRequested(() => delay.cancel());
				await delay;
			}
			return this.readPage();
		});
	}

	private async readPage(previous?: ChatDebugCatalog): Promise<ChatDebugCatalog> {
		const search = this.query.trim();
		if (this.searchTooLong) return { search, rows: [] };
		let page: SessionListResult;
		try {
			page = await this.sessions.list({ limit: 50, search: search || undefined, after: previous?.nextCursor });
		} catch (error) {
			if (!previous) throw error;
			return { ...previous, moreFailed: true };
		}
		const date = safeIntl.DateTimeFormat(getNLSLanguage(), { dateStyle: 'medium', timeStyle: 'short' });
		const rows = new Map(previous?.rows.map(row => [row.nodeId, row]));
		for (const { sessionId, title, status, manager } of page.sessions) {
			const nodeId = `chatDebug.session.${encodeURIComponent(sessionId)}`;
			const label = title.trim() || sessionId;
			const time = date.value.format(manager.statusChangedAtUnixMs);
			rows.set(nodeId, {
				nodeId, label, description: status === 'archived' ? localize({ bundle: 'ash.settings', key: 'chatDebug.archived' }, 'Archived · {0}', time) : time,
				open: {
					ariaLabel: localize({ bundle: 'ash.settings', key: 'chatDebug.openConversation' }, 'Show Agent Debug Logs for {0}', label),
					run: () => this.openChatDebug(sessionId),
				},
				actions: [],
			});
		}
		return { search, rows: [...rows.values()], nextCursor: page.nextCursor };
	}
}

registerSettingsSection({
	id: 'chatDebug.conversations',
	categoryId: chatDebugSettingsId, host: 'sessions', loadOnMount: true,
	accessibleViewProviderId: AccessibleViewProviderId.ChatDebugSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.ChatDebugSettings,
	createForm: (instantiation, { runAfterClose }, owner) => {
		const commands = instantiation.invokeFunction(accessor => accessor.get(ICommandService));
		return owner.add(instantiation.createInstance(ChatDebugSessionsSettingsModel, async (sessionId: string) => {
			await runAfterClose?.(() => commands.executeCommand<void>(OpenChatDebugForSessionCommandId, { sessionId }), false);
		}));
	},
});
