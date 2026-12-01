import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { derived, observableSignalFromEvent, observableValue, type IObservable, type IReader } from '../../../../base/common/observable.js';
import type { AgentRoleDefinition } from '../../../../platform/agentHost/common/agent.js';
import { IInstantiationService, createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { writeNewChatDraftState } from '../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import type { IActiveSessionThread, ISession } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionProviderScopeService } from '../../../browser/agentHost/sessionProviderScopeService.js';
import { chatAgentForRole, userBotConversationKey } from '../../../services/bot/common/agentBot.js';
import type { ISessionsManagementService } from '../../../services/sessions/common/sessionsManagement.js';
import { botDraftId, BotRegistry, type IBotEntry } from './botRegistry.js';
import { readBotAvatar } from './botAvatar.js';

export const userBotId = (name: string): `user:${string}` => `user:${name}`;

export const IBotsViewState = createServiceIdentifier<BotsViewState>('botsViewState');

export class BotsViewState extends Disposable {
	private readonly personalBots = observableValue<readonly AgentRoleDefinition[]>(this, []);
	private userCatalogRevision = 0;
	private readonly avatarChanges;
	readonly groups;
	readonly defaultBot;
	readonly activeBot;
	readonly userBots: IObservable<readonly AgentRoleDefinition[]> = this.personalBots;
	readonly entries = derived<readonly IBotEntry[]>(reader => [
		...this.groups,
		...this.userBots.read(reader).map(role => ({
			id: userBotId(role.name), title: role.name, description: role.description, icon: Lxicon.bot,
			agent: chatAgentForRole({ type: 'exact', name: role.name, source: role.source }, role.description),
		})),
	]);

	constructor(
		@ISessionProviderScopeService private readonly scopes: ISessionProviderScopeService,
		@IStorageService private readonly storage: IStorageService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		this.avatarChanges = observableSignalFromEvent(this, listener => storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && event.key.startsWith('sessions.bots.avatar.')) listener(event);
		}));
		this.groups = Array.from(BotRegistry.getBots(), descriptor => ({
			...descriptor, navigation: descriptor.navigation && this._register(instantiation.createInstance(descriptor.navigation)),
		}));
		this.defaultBot = this.groups[0]!.id;
		this.activeBot = observableValue(this, this.defaultBot);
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

	async refreshUserBots(): Promise<void> {
		const revision = ++this.userCatalogRevision;
		const scope = this.scopes.getProviderScope(LOCAL_AGENT_HOST_PROVIDER_ID);
		const catalog = await scope.services.host.session.readRoleCatalog();
		if (revision !== this.userCatalogRevision || this.isDisposed) return;
		scope.assertCurrent();
		this.personalBots.set(catalog.agents.filter(role => role.source.type === 'user'), undefined);
	}

	removeUserBot(name: string): void {
		this.userCatalogRevision++;
		this.setAvatar(userBotId(name), null);
		writeNewChatDraftState(this.storage, undefined, 'untitled:' + botDraftId(userBotId(name)));
		this.personalBots.set(this.userBots.get().filter(bot => bot.name !== name), undefined);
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
	return bot.agent?.userDefined ? userBotConversationKey(bot.agent.name) : 'sessions.bots.roleConversation.' + bot.id;
}

export function roleConversation(sessions: readonly ISession[], storage: IStorageService, bot: IBotEntry): IActiveSessionThread | undefined {
	const id = storage.get(roleConversationKey(bot), StorageScope.PROFILE);
	if (!id) return undefined;
	const session = sessions.find(candidate => candidate.sessionId === id && candidate.status === 'active');
	const thread = session?.chats.find(chat => chat.origin.type === 'root' && chat.status === 'active');
	return session && thread ? { session, threadId: thread.threadId } : undefined;
}
