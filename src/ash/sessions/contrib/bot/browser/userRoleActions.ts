import { status } from '../../../../base/browser/ui/aria/aria.js';
import { menuDeleteKey } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import type { AgentRoleDefinition } from '../../../../platform/agentHost/common/agent.js';
import { AppServerRemoteError } from '../../../../platform/agentHost/common/appServerError.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { ISessionProviderScopeService } from '../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { IBotsViewState, type BotsViewState, userBotId } from './botsViewState.js';
import { registerBotItemAction, type IBotItemActionContext } from './botActions.js';
import { IDiscussions, type Discussions } from './discussions.js';
import { createUserBotLabel, editUserBotLabel, showUserBotDialog } from './userBotDialog.js';

export class UserBotManagement {
	constructor(
		@IBotsViewState private readonly bots: BotsViewState,
		@IDiscussions private readonly discussions: Discussions,
		@ISessionProviderScopeService private readonly scopes: ISessionProviderScopeService,
		@IDialogService private readonly dialogs: IDialogService,
		@IHostService private readonly hostService: IHostService,
	) { }

	async remove(role: AgentRoleDefinition, { bot, isCurrent, restoreFocus }: IBotItemActionContext): Promise<void> {
		const confirmation = await this.dialogs.confirm({
			message: localize('sessions.bots.deleteUserBotConfirm', 'Delete Bot "{0}"?', role.name),
			detail: localize('sessions.bots.deleteUserBotDetail', 'This removes the Bot from its projects. Ash takes over wherever this Bot was the default. Existing sessions stay in Code.'),
			primaryButton: localize('sessions.bots.deleteUserBot', 'Delete Bot'), destructive: true,
		});
		if (!isCurrent()) return;
		if (!confirmation.confirmed) {
			restoreFocus();
			return;
		}
		const scope = this.scopes.getProviderScope(bot.target.providerId);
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
		const restore = isCurrent();
		if (restore) {
			status(localize('sessions.bots.userBotDeleted', '{0} was deleted.', role.name));
		}
		await this.discussions.forgetBot(bot.id);
		this.bots.removeUserBot(role.name, scope.providerId);
		if (restore) restoreFocus();
	}

	async save({ parent, restoreFocus, isCurrent, token }: Omit<IBotItemActionContext, 'bot' | 'openBot'>, providerId: string, role?: AgentRoleDefinition): Promise<void> {
		const scope = this.scopes.getProviderScope(providerId);
		const name = await showUserBotDialog(parent, token, this.dialogs, async (definition, avatar) => {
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
				if (avatar !== undefined) this.bots.setAvatar(userBotId(definition.name, scope.providerId), avatar);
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
		}, role, role && this.bots.readAvatar(userBotId(role.name, scope.providerId)), this.hostService);
		if (!isCurrent()) return;
		restoreFocus();
		if (!name) return;
		await this.bots.refreshRoles();
		if (!role && isCurrent()) this.discussions.open(userBotId(name, scope.providerId));
	}

	async withLatestRole(context: IBotItemActionContext, run: (role: AgentRoleDefinition) => Promise<void>): Promise<void> {
		const scope = this.scopes.getProviderScope(context.bot.target.providerId);
		const catalog = await scope.services.host.session.readRoleCatalog();
		scope.assertCurrent();
		if (!context.isCurrent()) return;
		const role = catalog.agents.find(role => role.source.type === 'user' && role.name === context.bot.agent.name);
		if (!role) throw new Error(localize('sessions.bots.userBotMissing', 'This Bot is no longer available.'));
		await run(role);
	}

}

export const createUserBotAction = registerBotItemAction({
	id: 'sessions.bots.create', label: createUserBotLabel, icon: Lxicon.addLarge, group: 'navigation', order: 2,
	appliesTo: bot => !!bot.agent.userDefined,
	run: (services, context) => services.get(IInstantiationService).createInstance(UserBotManagement).save(context, context.bot.target.providerId),
});
registerBotItemAction({
	id: 'sessions.bots.edit', label: editUserBotLabel, icon: Lxicon.edit, group: '4_manage', order: 2, menuShortcut: 'E',
	appliesTo: bot => !!bot.agent.userDefined,
	run: (services, context) => {
		const management = services.get(IInstantiationService).createInstance(UserBotManagement);
		return management.withLatestRole(context, role => management.save(context, context.bot.target.providerId, role));
	},
});
registerBotItemAction({
	id: 'sessions.bots.delete', label: localize2('sessions.bots.deleteUserBot', 'Delete Bot'), icon: Lxicon.trash, group: '4_manage', order: 3, menuShortcut: menuDeleteKey, destructive: true,
	appliesTo: bot => !!bot.agent.userDefined,
	run: (services, context) => {
		const management = services.get(IInstantiationService).createInstance(UserBotManagement);
		return management.withLatestRole(context, role => management.remove(role, context));
	},
});
