import { Disposable } from '../../../../base/common/lifecycle.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { derived, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import type { AgentRoleDefinition } from '../../../../platform/agentHost/common/agent.js';
import { IInstantiationService, createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { type IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import type { IActiveSessionThread, ISession } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionProviderScopeService } from '../../../browser/agentHost/sessionProviderScopeService.js';
import { userBotConversationKey } from '../../../services/bot/common/agentBot.js';
import { BotRegistry, type IBotNavigation } from './botRegistry.js';

export const advisorName = localize('sessions.bots.advisor', 'Advisor');
const issueName = localize('sessions.bots.issue', 'Issue');
const workspaceBotsName = localize('sessions.bots.workspace', 'Workspace Bots');
export const userBotsName = localize('sessions.bots.userBots', 'My Bots');

const builtInBots: readonly { id: string; title: string; icon: Icon; navigation?: IBotNavigation; }[] = [
	{ id: 'advisor', title: advisorName, icon: Lxicon.commentDiscussion },
	{ id: 'issue', title: issueName, icon: Lxicon.issues },
	{ id: 'workspace', title: workspaceBotsName, icon: Lxicon.folder },
	{ id: 'user', title: userBotsName, icon: Lxicon.account },
];
export const userBotId = (name: string): `user:${string}` => `user:${name}`;

export const IBotsViewState = createServiceIdentifier<BotsViewState>('botsViewState');

export class BotsViewState extends Disposable {
	private readonly personalBots = observableValue<readonly AgentRoleDefinition[]>(this, []);
	private userCatalogRevision = 0;
	readonly contributed;
	readonly groups;
	readonly defaultBot;
	readonly activeBot;
	readonly userBots: IObservable<readonly AgentRoleDefinition[]> = this.personalBots;
	readonly entries = derived<readonly { id: string; title: string; description?: string; }[]>(reader => [
		...this.groups,
		...this.userBots.read(reader).map(role => ({ id: userBotId(role.name), title: role.name, description: role.description })),
	]);

	constructor(
		@ISessionProviderScopeService private readonly scopes: ISessionProviderScopeService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		this.contributed = Array.from(BotRegistry.getBots(), descriptor => ({
			...descriptor, navigation: this._register(instantiation.createInstance(descriptor.navigation)),
		}));
		this.groups = [...this.contributed, ...builtInBots];
		this.defaultBot = this.groups[0]!.id;
		this.activeBot = observableValue(this, this.defaultBot);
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
		this.personalBots.set(this.userBots.get().filter(bot => bot.name !== name), undefined);
	}
}

export function userBotConversation(sessions: readonly ISession[], storage: IStorageService, name: string): IActiveSessionThread | undefined {
	const id = storage.get(userBotConversationKey(name), StorageScope.PROFILE);
	if (!id) return undefined;
	const session = sessions.find(candidate => candidate.sessionId === id && candidate.status === 'active');
	const thread = session?.chats.find(chat => chat.origin.type === 'root' && chat.status === 'active');
	return session && thread ? { session, threadId: thread.threadId } : undefined;
}
