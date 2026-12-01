import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { AgentRoleDefinition } from '../../../../platform/agentHost/common/agent.js';
import { AppServerRemoteError } from '../../../../platform/agentHost/common/appServerError.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionProviderScopeService } from '../../../browser/agentHost/sessionProviderScopeService.js';
import { userBotConversationKey } from '../../../services/bot/common/agentBot.js';
import { BotRegistry } from './botRegistry.js';
import { IBotsViewState, type BotsViewState, userBotId } from './botsViewState.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { pickBotAgent } from './roleBot.js';
import { registerBotItemAction, type IBotItemActionContext } from './botActions.js';
import { createUserBotLabel, editUserBotLabel, showUserBotDialog } from './userBotDialog.js';

class UserBotManagement {
	constructor(
		@IBotsViewState private readonly bots: BotsViewState,
		@ISessionProviderScopeService private readonly scopes: ISessionProviderScopeService,
		@IDialogService private readonly dialogs: IDialogService,
		@IStorageService private readonly storage: IStorageService,
	) { }

	async remove(role: AgentRoleDefinition, { isCurrent, restoreFocus }: IBotItemActionContext): Promise<void> {
		const confirmation = await this.dialogs.confirm({
			message: localize('sessions.bots.deleteUserBotConfirm', 'Delete Bot "{0}"?', role.name),
			detail: localize('sessions.bots.deleteUserBotDetail', 'This removes the Bot from its projects. Ash takes over wherever this Bot was the default. Existing conversations stay in Code.'),
			primaryButton: localize('sessions.bots.deleteUserBot', 'Delete Bot'), destructive: true,
		});
		if (!isCurrent()) return;
		if (!confirmation.confirmed) {
			restoreFocus();
			return;
		}
		const scope = this.scopes.getProviderScope(LOCAL_AGENT_HOST_PROVIDER_ID);
		const { session } = scope.services.host;
		if (!session.deleteUserRole) throw new Error(localize('sessions.bots.userBotDeleteUnavailable', 'This Agent host cannot delete personal Bots.'));
		scope.assertCurrent();
		try {
			await session.deleteUserRole({
				name: role.name, expectedContentDigest: role.contentDigest,
				coordinatorResponsibility: localize('sessions.projectBots.ashResponsibility', 'Handle new project tasks.')
			});
		} catch (error) {
			if (error instanceof AppServerRemoteError && error.errorName === 'RevisionConflict') {
				throw new Error(localize('sessions.bots.userBotDeleteConflict', 'This Bot changed in another window. Choose Delete Bot again to review the latest version.'), { cause: error });
			}
			throw error;
		}
		this.storage.remove(userBotConversationKey(role.name), StorageScope.PROFILE);
		const restore = isCurrent();
		if (restore) {
			if (this.bots.activeBot.get() === userBotId(role.name)) this.bots.activeBot.set('user', undefined);
			status(localize('sessions.bots.userBotDeleted', '{0} was deleted.', role.name));
		}
		this.bots.removeUserBot(role.name);
		if (restore) restoreFocus();
	}

	async save({ parent, restoreFocus, isCurrent, token }: IBotItemActionContext, role?: AgentRoleDefinition): Promise<void> {
		const scope = this.scopes.getProviderScope(LOCAL_AGENT_HOST_PROVIDER_ID);
		const name = await showUserBotDialog(parent, token, async (definition, avatar) => {
			const { session } = scope.services.host;
			scope.assertCurrent();
			try {
				if (role && session.updateUserRole) {
					await session.updateUserRole({ ...definition, expectedContentDigest: role.contentDigest });
				} else if (!role && session.createUserRole) {
					await session.createUserRole(definition);
				} else {
					throw new Error(localize('sessions.bots.userBotUnavailable', 'This Agent host cannot save personal Bots.'));
				}
				if (avatar !== undefined) this.bots.setAvatar(userBotId(definition.name), avatar);
			} catch (error) {
				if (error instanceof AppServerRemoteError && error.errorName === 'RevisionConflict') {
					throw new Error(localize('sessions.bots.userBotRevisionConflict', 'This Bot changed in another window. Reopen Edit Bot to load the latest version.'), { cause: error });
				}
				if (error instanceof AppServerRemoteError && error.errorName === 'ResourceNotFound') {
					throw new Error(localize('sessions.bots.userBotMissing', 'This Bot is no longer available.'), { cause: error });
				}
				if (error instanceof AppServerRemoteError && error.errorName === 'CommandConflict') {
					throw new Error(localize('sessions.bots.userBotConflict', 'A Bot with this name already exists.'), { cause: error });
				}
				if (error instanceof AppServerRemoteError && error.errorName === 'InvalidParams') {
					throw new Error(localize('sessions.bots.userBotInvalid', 'Check the Bot name and shorten its description or instructions.'), { cause: error });
				}
				throw error;
			}
		}, role, role && this.bots.readAvatar(userBotId(role.name)));
		if (!isCurrent()) return;
		restoreFocus();
		if (!name) return;
		await this.bots.refreshUserBots();
		if (!role && isCurrent()) this.bots.activeBot.set(userBotId(name), undefined);
	}

	async withLatestRole(context: IBotItemActionContext, run: (role: AgentRoleDefinition) => Promise<void>): Promise<void> {
		await this.bots.refreshUserBots();
		if (!context.isCurrent()) return;
		const role = this.bots.userBots.get().find(bot => userBotId(bot.name) === context.bot.id);
		if (!role) throw new Error(localize('sessions.bots.userBotMissing', 'This Bot is no longer available.'));
		await run(role);
	}

}

BotRegistry.register({
	id: 'user', title: localize('sessions.bots.userBots', 'My Bots'), icon: Lxicon.account, collection: true,
	description: localize('sessions.bots.userBotsDescription', 'Choose a recipient when sending the first message, or create a Bot.'),
	pickAgent: async (services, _target, token) => {
		const bots = services.get(IBotsViewState);
		const picker = services.get(IQuickInputService);
		await bots.refreshUserBots();
		const items = bots.entries.get().flatMap(bot => bot.agent?.userDefined ? [{ label: bot.title, detail: bot.description, agent: bot.agent }] : []);
		if (!items.length) throw new Error(localize('sessions.bots.createRecipient', 'Create a Bot before sending this message.'));
		return pickBotAgent(picker, items, localize('sessions.bots.chooseRecipient', 'Choose a Bot for this message'), token);
	},
});

export const createUserBotAction = registerBotItemAction({
	id: 'sessions.bots.create', label: createUserBotLabel, group: '1_bot', order: 1,
	appliesTo: bot => bot.id === 'user' || !!bot.agent?.userDefined,
	run: (services, context) => services.get(IInstantiationService).createInstance(UserBotManagement).save(context),
});
registerBotItemAction({
	id: 'sessions.bots.edit', label: editUserBotLabel, group: '2_appearance', order: 2,
	appliesTo: bot => !!bot.agent?.userDefined,
	run: (services, context) => {
		const management = services.get(IInstantiationService).createInstance(UserBotManagement);
		return management.withLatestRole(context, role => management.save(context, role));
	},
});
registerBotItemAction({
	id: 'sessions.bots.delete', label: localize('sessions.bots.deleteUserBot', 'Delete Bot'), group: '3_remove', order: 1, destructive: true,
	appliesTo: bot => !!bot.agent?.userDefined,
	run: (services, context) => {
		const management = services.get(IInstantiationService).createInstance(UserBotManagement);
		return management.withLatestRole(context, role => management.remove(role, context));
	},
});
