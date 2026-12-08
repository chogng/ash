import { localize } from '../../../../nls.js';
import { agentHostSessionWorkspaceKey, buildAgentHostSessionWorkspace } from '../../../../workbench/contrib/sessions/common/agentHostSessionWorkspace.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { derived, observableSignalFromEvent, observableValue, type IReader } from '../../../../base/common/observable.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { writeNewChatDraftState } from '../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import type { IActiveSessionThread, ISession } from '../../../../workbench/services/sessions/common/session.js';
import { agentRoleKey, chatAgentForRole, getBotRoleMetadata, type RoleBot, userBotConversationKey } from '../../../../workbench/contrib/sessions/common/agentBot.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { botDraftId, type BotSessionTarget, type IBotEntry } from './bot.js';
import { readBotAvatar } from './botAvatar.js';

const conversationPrefix = 'sessions.bots.conversation.';

const builtInAppearance = new Map<string, Pick<IBotEntry, 'icon' | 'avatar' | 'prompts'> & { description?: string; }>([
	['advisor', { icon: Lxicon.commentDiscussion, avatar: '🦊', description: localize('sessions.bots.advisorDescription', 'Get a second opinion on a plan or decision.') }],
	['issue', { icon: Lxicon.issues, avatar: '🐙', description: localize('sessions.bots.issueDescription', 'Choose a repository and enter a GitHub issue. This agent requires the GitHub skill and a connection to the official GitHub MCP server.') }],
	['code-review', {
		icon: Lxicon.codeReview, avatar: '🦉', description: localize('sessions.bots.reviewDescription', 'Review code changes for risks and missing tests.'), prompts: [
			{ label: localize('sessions.bots.reviewChanges', 'Review current changes'), text: localize('sessions.bots.reviewPrompt', 'Review the current changes for risks.') },
			{ label: localize('sessions.bots.reviewTests', 'Check test coverage'), text: localize('sessions.bots.reviewTestsPrompt', 'Which tests are missing for these changes?') },
		]
	}],
]);

export const userBotId = (name: string, provider: string = LOCAL_AGENT_HOST_PROVIDER_ID): string =>
	provider === LOCAL_AGENT_HOST_PROVIDER_ID ? `user:${name}` : JSON.stringify([provider, 'user', name]);

export const IBotsViewState = createServiceIdentifier<BotsViewState>('botsViewState');

export class BotsViewState extends Disposable {
	private readonly catalog = observableValue<{ target: BotSessionTarget; roles: readonly RoleBot[]; } | undefined>(this, undefined);
	private catalogRevision = 0;
	private readonly avatarChanges;
	readonly defaultBot = 'reviewer';
	readonly activeBot = observableValue<string>(this, this.defaultBot);
	readonly entries = derived<readonly IBotEntry[]>(reader => {
		const catalog = this.catalog.read(reader);
		if (!catalog) return [];
		const { target } = catalog;
		const roles = catalog.roles.map(({ role, description }) => {
			const metadata = getBotRoleMetadata(role);
			const builtIn = role.source.type === 'builtIn';
			const appearance = builtIn ? builtInAppearance.get(role.name) : undefined;
			const id = appearance ? (role.name === 'code-review' ? 'reviewer' : role.name)
				: role.source.type === 'user' ? userBotId(role.name, target.providerId)
					: agentRoleKey(role);
			return {
				id, title: metadata.title ?? role.name, description: appearance?.description ?? description, target,
				icon: appearance?.icon ?? Lxicon.bot, avatar: appearance?.avatar, prompts: appearance?.prompts,
				agent: chatAgentForRole(role, description),
			};
		});
		return [...roles, {
			id: 'workspace', target, collection: true, icon: Lxicon.folder, title: localize('sessions.bots.workspace', 'Workspace Bots'),
			description: localize('sessions.bots.workspaceDescription', 'Choose a workspace agent when sending the first message.'),
		}, {
			id: 'user', target, collection: true, icon: Lxicon.account, title: localize('sessions.bots.userBots', 'My Bots'),
			description: localize('sessions.bots.userBotsDescription', 'Choose a recipient when sending the first message, or create a Bot.'),
		}];
	});

	constructor(
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		this.avatarChanges = observableSignalFromEvent(this, listener => storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && event.key.startsWith('sessions.bots.avatar.')) listener(event);
		}));
	}

	readAvatar(id: string, reader?: IReader): string | undefined {
		this.avatarChanges.read(reader);
		return readBotAvatar(this.storage.get('sessions.bots.avatar.' + id, StorageScope.PROFILE));
	}

	setAvatar(id: string, avatar: string | null): void {
		const key = 'sessions.bots.avatar.' + id;
		if (avatar === null) this.storage.remove(key, StorageScope.PROFILE);
		else this.storage.store(key, avatar, StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	async refreshRoles(): Promise<void> {
		const revision = ++this.catalogRevision;
		const target = await this.sessions.resolveNewSessionTarget();
		if (revision !== this.catalogRevision || this.isDisposed) return;
		const bots = await this.sessions.listAgentBots?.({ providerId: target.providerId }) ?? [];
		if (revision !== this.catalogRevision || this.isDisposed) return;
		this.catalog.set({ target, roles: bots.filter(bot => bot.kind === 'role') }, undefined);
		if (!this.entries.get().some(entry => entry.id === this.activeBot.get())) this.activeBot.set('user', undefined);
	}

	removeUserBot(name: string, providerId: string): void {
		const id = userBotId(name, providerId);
		this.setAvatar(id, null);
		writeNewChatDraftState(this.storage, undefined, 'untitled:' + botDraftId(id));
		if (providerId === LOCAL_AGENT_HOST_PROVIDER_ID) this.storage.remove(userBotConversationKey(name), StorageScope.PROFILE);
		const prefix = conversationPrefix + '[' + JSON.stringify(providerId) + ',';
		const suffix = ',' + JSON.stringify(id) + ']';
		for (const key of this.storage.keys(StorageScope.PROFILE, StorageTarget.MACHINE)) {
			if (key.startsWith(prefix) && key.endsWith(suffix)) this.storage.remove(key, StorageScope.PROFILE);
		}
		const catalog = this.catalog.get();
		if (!catalog || catalog.target.providerId !== providerId) return;
		this.catalogRevision++;
		this.catalog.set({ ...catalog, roles: catalog.roles.filter(bot => bot.role.source.type !== 'user' || bot.role.name !== name) }, undefined);
	}
}

export function activeCodeThread(sessions: ISessionsManagementService): IActiveSessionThread | undefined {
	if (sessions.activeUntitledSession) {
		return undefined;
	}
	const active = sessions.active;
	if (active?.session.kind !== 'code' || active.session.status !== 'active') {
		return undefined;
	}
	return active.session.chats.some(chat => chat.threadId === active.threadId && chat.status === 'active') ? active : undefined;
}

export function roleConversationKey(bot: IBotEntry): string {
	const target = bot.target;
	return conversationPrefix + JSON.stringify([target.providerId, target.workspace, !!target.devContainer, bot.id]);
}

export function roleConversation(sessions: readonly ISession[], storage: IStorageService, bot: IBotEntry): IActiveSessionThread | undefined {
	const target = bot.target;
	let id = storage.get(roleConversationKey(bot), StorageScope.PROFILE);
	if (id === undefined) {
		// Earlier clients remembered one conversation per row. Restore it only in its original workspace.
		const oldKey = bot.agent?.userDefined ? userBotConversationKey(bot.agent.name) : 'sessions.bots.roleConversation.' + bot.id;
		const old = storage.get(oldKey, StorageScope.PROFILE);
		const session = old && sessions.find(session => session.sessionId === old);
		const folder = target.workspace;
		if (!session || folder.type === 'multiple' || target.devContainer ||
			agentHostSessionWorkspaceKey(session.workspace) !== agentHostSessionWorkspaceKey(buildAgentHostSessionWorkspace(folder.type === 'current' ? undefined : folder))) return undefined;
		id = old;
	}
	const session = id && sessions.find(candidate => candidate.sessionId === id && candidate.status === 'active'
		&& (candidate.providerId ?? LOCAL_AGENT_HOST_PROVIDER_ID) === target.providerId);
	const thread = session && session.chats.find(chat => chat.origin.type === 'root' && chat.status === 'active');
	return session && thread ? { session, threadId: thread.threadId } : undefined;
}
