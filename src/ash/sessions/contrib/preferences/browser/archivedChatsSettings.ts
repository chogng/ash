import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { TabList, type TabListItem } from '../../../../base/browser/ui/tablist/tabList.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { SessionKind } from '../../../../platform/agentHost/common/agent.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { confirmSessionDeletion } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsActions.js';
import { SettingsPageRenderer } from '../../../../workbench/contrib/preferences/browser/settingsRenderers.js';
import type { SettingsSectionReference, SettingsTreeNode } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChatListCatalog, type ArchivedCatalogConversation, type ChatListSource } from '../../chat/browser/chatListModel.js';

export const archivedChatsSettingsTitle = () => localize({ bundle: 'ash.sessions', key: 'sessions.archive.title' }, 'Archived Chats');

export class ArchivedChatsSettings extends SettingsPageRenderer<SettingsSectionReference> {
	readonly categoryId = 'archived-chats';
	readonly onDidChange = Event.None;
	private readonly domNode: HTMLElement;
	private readonly tabs: TabList<SessionKind>;
	private readonly tabItems: readonly TabListItem<SessionKind>[];
	private readonly panel: HTMLElement;
	private readonly list: HTMLElement;
	private readonly status: HTMLElement;
	private readonly more: Button;
	private readonly moreContainer: HTMLElement;
	private readonly actions = this._register(new DisposableStore());
	private kind: SessionKind = 'chat';
	private visible = false;
	private pending = false;
	private busy = false;
	private external: { readonly source: NonNullable<ChatListSource['archives']>; readonly scope: string; } | undefined;
	private externalRequest: AbortController | undefined;
	private remoteEntries: readonly ArchivedCatalogConversation[] = [];
	private nextOffset: number | undefined;

	constructor(container: HTMLElement,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ICommandService private readonly commands: ICommandService,
		@IDialogService private readonly dialogs: IDialogService,
		@IChatListCatalog catalog: IChatListCatalog,
	) {
		super();
		const document = container.ownerDocument;
		this.domNode = h(document, 'div', { className: 'ash-sessions-management-page' });
		const navigation = h(document, 'div');
		const id = generateUuid();
		this.panel = h(document, 'div', { attributes: { id, role: 'tabpanel' } });
		this.list = h(document, 'ul', { className: 'ash-sessions-management-list' });
		this.status = h(document, 'p', { className: 'ash-sessions-storage-details', attributes: { role: 'status' } });
		this.moreContainer = h(document, 'div');
		this.panel.append(this.status, this.list, this.moreContainer);
		this.more = this._register(new Button(this.moreContainer, {
			...defaultButtonStyles, size: 'small', presentation: 'secondary',
			label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.more' }, 'Load more'),
			onClick: () => { if (this.nextOffset !== undefined) void this.loadExternal(this.nextOffset); },
		}));
		this.domNode.append(navigation, this.panel);
		this.tabs = this._register(new TabList(navigation, {
			ariaLabel: archivedChatsSettingsTitle(), presentation: 'navigation',
			onActivate: kind => {
				this.kind = kind;
				this.status.textContent = '';
				this.resetExternal();
			},
		}));
		this.tabItems = [
			{ id: 'chat', value: 'chat', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.chat' }, 'Chat'), tabId: `${id}-chat`, panelId: id },
			{ id: 'code', value: 'code', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.code' }, 'Code'), tabId: `${id}-code`, panelId: id },
		];
		this._register(sessions.onDidChange(() => { if (this.visible) this.render(); }));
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
		this.render();
	}

	protected override buildNodes(): readonly SettingsTreeNode<SettingsSectionReference>[] {
		return [this.retainSection({ id: 'archived-chats', title: archivedChatsSettingsTitle(), description: '' }, this.domNode)];
	}

	override setVisible(visible: boolean): void {
		const mounted = visible && this.domNode.isConnected;
		if (mounted === this.visible) return;
		this.visible = mounted;
		if (mounted) void this.load();
		this.resetExternal();
	}

	private async load(): Promise<void> {
		if (this.pending) return;
		this.pending = true;
		this.render();
		try {
			await this.sessions.initialize();
		} catch {
			this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.archive.loadFailed' }, 'Could not load archived chats.');
		} finally {
			this.pending = false;
			if (this.visible && !this.isDisposed) this.render();
		}
	}

	private resetExternal(): void {
		this.externalRequest?.abort();
		this.externalRequest = undefined;
		this.remoteEntries = [];
		this.nextOffset = undefined;
		if (this.visible && this.kind === 'chat' && this.external) void this.loadExternal(0);
		else this.render();
	}

	private async loadExternal(offset: number): Promise<void> {
		const external = this.external;
		if (!external || this.externalRequest) return;
		const request = this.externalRequest = new AbortController();
		this.render();
		try {
			const page = await external.source.read(external.scope, offset, request.signal);
			if (request.signal.aborted) return;
			this.remoteEntries = [...new Map([...this.remoteEntries, ...page.entries].map(row => [row.id, row])).values()];
			this.nextOffset = page.nextOffset;
		} catch {
			if (!request.signal.aborted) {
				this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.archive.externalLoadFailed' }, 'Could not load ChatGPT archived chats.');
			}
		} finally {
			if (this.externalRequest === request) {
				this.externalRequest = undefined;
				this.render();
			}
		}
	}

	private render(): void {
		this.tabs.setTabs(this.tabItems, this.kind);
		this.panel.setAttribute('aria-labelledby', this.tabItems[this.kind === 'chat' ? 0 : 1].tabId!);
		const loading = this.pending || !!this.externalRequest;
		this.panel.setAttribute('aria-busy', String(loading));
		this.moreContainer.hidden = this.nextOffset === undefined;
		this.more.enabled = !loading;
		const document = this.domNode.ownerDocument;
		const focused = this.list.contains(document.activeElement);
		this.actions.clear();
		const archived = this.sessions.sessions.filter(session => session.status === 'archived' && session.kind === this.kind).map(session => ({
			title: session.title,
			restore: () => this.sessions.restoreSession(session.sessionId),
			remove: () => this.commands.executeCommand('agentSession.delete', session.sessionId),
		}));
		for (const entry of this.remoteEntries) {
			archived.push({
				title: entry.title,
				restore: async () => { await entry.restore(); this.resetExternal(); },
				remove: async () => {
					await confirmSessionDeletion(this.dialogs, entry.title,
						localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteDetail' }, 'This chat and its history will be permanently deleted.'),
						async () => { await entry.remove(); this.resetExternal(); });
				},
			});
		}
		const rows = archived.map(session => {
			const title = h(document, 'span', {}, session.title);
			const row = h(document, 'li', { className: 'ash-sessions-management-row' }, title);
			const controls = h(document, 'div', { className: 'ash-sessions-management-actions' });
			row.append(controls);
			this.actions.add(new Button(controls, {
				...defaultButtonStyles, presentation: 'secondary', size: 'small', enabled: !this.busy,
				label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.restore' }, 'Restore'),
				ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.archive.restoreChat' }, 'Restore {0}', session.title),
				onClick: () => { void this.act(session.restore); },
			}));
			this.actions.add(new Button(controls, {
				...defaultButtonStyles, presentation: 'secondary', size: 'small', enabled: !this.busy,
				label: localize('sessions.list.delete', 'Delete'),
				ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteChat' }, 'Delete {0}', session.title),
				onClick: () => { void this.act(session.remove); },
			}));
			return row;
		});
		if (!rows.length && !loading) {
			rows.push(h(document, 'li', { className: 'ash-sessions-storage-details' },
				localize({ bundle: 'ash.sessions', key: 'sessions.archive.empty' }, 'No archived chats')));
		}
		this.list.replaceChildren(...rows);
		if (focused) document.getElementById(this.tabItems[this.kind === 'chat' ? 0 : 1].tabId!)?.focus();
	}

	private async act(operation: () => Promise<unknown>): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		this.status.textContent = '';
		try {
			await operation();
		} catch {
			if (!this.isDisposed && this.visible) this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.archive.actionFailed' }, 'Could not update the archived chat.');
		} finally {
			this.busy = false;
			if (this.visible && !this.isDisposed) this.render();
		}
	}
}
