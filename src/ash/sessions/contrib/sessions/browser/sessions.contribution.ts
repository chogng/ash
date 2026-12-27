import { SESSIONS_DRAFTS_ENABLED_SETTING } from '../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { BlockedSessionsIndicatorModel } from './blockedSessionsIndicatorModel.js';
import { ISessionArtifactLifecycle } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { SessionArtifactLifecycle } from './sessionArtifactLifecycle.js';
import { ISessionGitActionsService, SessionGitActionsService } from '../../../../workbench/contrib/sessions/browser/sessionGitActionsService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { AutomationsCustomViewContribution } from './views/automationsView.js';
import { SessionsTitleBarWidget } from './sessionsTitleBarWidget.js';
import { IBlockedSessionsIndicatorService } from '../../../../workbench/contrib/sessions/browser/blockedSessions.js';
import '../../../../workbench/contrib/sessions/browser/sessionsActions.contribution.js';
import './sessionDetailsAction.js';
import { MOUSE_BACK_FORWARD_NAVIGATION_SETTING, SessionsMouseNavigationContribution } from './sessionsMouseNavigation.js';
import { SESSION_SWIPE_SETTING } from '../../../../workbench/contrib/sessions/browser/parts/sessionSwipeNavigation.js';
import { AutomationSessionsListingContribution } from './automationSessionsListing.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { localize, localize2 } from '../../../../nls.js';
import { combinedDisposable, Disposable } from '../../../../base/common/lifecycle.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { SHOW_SESSIONS_PICKER_COMMAND_ID } from '../../../../workbench/contrib/sessions/browser/sessionsActions.js';
import { isRecord } from '../../../../base/common/types.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';

CommandsRegistry.register('sessions.copyWorkingDirectory', async (accessor, target: unknown) => {
	const management = accessor.get(ISessionsManagementService);
	if (!isRecord(target) || typeof target.sessionId !== 'string' || typeof target.threadId !== 'string') return;
	const workspace = management.getSession(target.sessionId)?.getChat(target.threadId)?.workspace.get();
	if (!workspace) throw new Error(localize('sessions.copy.directoryUnavailable', 'This session has no working directory.'));
	await accessor.get(IClipboardService).writeText(workspace.root);
	accessor.get(IAccessibilityService).status(localize('sessions.copy.directoryCopied', 'Working directory copied.'));
});

registerSingleton(ISessionArtifactLifecycle, SessionArtifactLifecycle, InstantiationType.Eager);
registerWorkbenchContribution('sessions.artifactLifecycle', WorkbenchPhase.AfterRestored, accessor => {
	accessor.get(ISessionArtifactLifecycle);
	return Disposable.None;
});

registerSingleton(IBlockedSessionsIndicatorService, BlockedSessionsIndicatorModel, InstantiationType.Delayed);

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: SESSIONS_DRAFTS_ENABLED_SETTING,
	scope: ConfigurationScope.APPLICATION,
	tags: ['experimental'],
	defaultValue: false,
	parse: value => {
		if (typeof value !== 'boolean') throw new TypeError(localize({ bundle: 'ash.sessions', key: 'sessions.drafts.invalid' }, 'Draft visibility must be enabled or disabled.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize({ bundle: 'ash.sessions', key: 'sessions.drafts.title' }, 'Show drafts in the sidebar'),
		description: localize({ bundle: 'ash.sessions', key: 'sessions.drafts.enabled' }, 'Show new sessions with unsent messages in Drafts after switching away. Hiding the section keeps saved input available in search and history.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: SESSION_SWIPE_SETTING,
	defaultValue: true,
	parse: value => {
		if (typeof value !== 'boolean') throw new TypeError(localize({ bundle: 'ash.sessions', key: 'sessions.swipeToNavigate.invalid' }, 'Swipe navigation must be enabled or disabled.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize({ bundle: 'ash.sessions', key: 'sessions.swipeToNavigate.title' }, 'Swipe to switch sessions'),
		description: localize({ bundle: 'ash.sessions', key: 'sessions.swipeToNavigate.description' }, 'Swipe horizontally over chat messages to switch sessions in sidebar order.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: MOUSE_BACK_FORWARD_NAVIGATION_SETTING,
	defaultValue: true,
	parse: value => {
		if (typeof value !== 'boolean') throw new TypeError(localize({ bundle: 'ash.sessions', key: 'sessions.mouseNavigation.invalid' }, 'Mouse navigation must be enabled or disabled.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize({ bundle: 'ash.sessions', key: 'sessions.mouseNavigation.title' }, 'Mouse back and forward'),
		description: localize({ bundle: 'ash.sessions', key: 'sessions.mouseNavigation.description' }, 'Use the mouse Back and Forward buttons to navigate between sessions.'),
	},
});

registerWorkbenchContribution(AutomationsCustomViewContribution.ID, WorkbenchPhase.BlockRestore,
	accessor => accessor.get(IInstantiationService).createInstance(AutomationsCustomViewContribution));

registerWorkbenchContribution('sessions.contrib.titleBarWidget', WorkbenchPhase.BlockRestore, accessor => combinedDisposable(
	accessor.get(IActionViewItemService).register(Menus.CommandCenter, SHOW_SESSIONS_PICKER_COMMAND_ID, (action, options, instantiation) =>
		instantiation.createInstance(SessionsTitleBarWidget, action, options)),
	MenusRegistry.appendMenuItem(Menus.CommandCenter, {
		command: {
			id: SHOW_SESSIONS_PICKER_COMMAND_ID,
			title: localize2({ bundle: 'ash.sessions', key: 'command.ShowSessionsChatHistoryAction' }, 'Show Session History'),
		},
		group: 'navigation',
	}),
));

registerWorkbenchContribution(SessionsMouseNavigationContribution.ID, WorkbenchPhase.AfterRestored,
	accessor => accessor.get(IInstantiationService).createInstance(SessionsMouseNavigationContribution));

registerWorkbenchContribution(AutomationSessionsListingContribution.ID, WorkbenchPhase.BlockRestore,
	accessor => accessor.get(IInstantiationService).createInstance(AutomationSessionsListingContribution));

registerSingleton(ISessionGitActionsService, SessionGitActionsService, InstantiationType.Delayed);
