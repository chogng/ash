import type { IAgentWorkbenchLayoutService, IWorkbenchOptions } from '../../../browser/workbench.js';
import { ISessionsListModelService } from '../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { OPEN_EXTENSIONS_COMMAND_ID, OPEN_INSTALLED_EXTENSIONS_COMMAND_ID, validateExtensionsOpenOptions, type ExtensionsOpenOptions } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { registerExtensionManagementActions } from '../../../../workbench/contrib/extensions/browser/extensionsActions.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import type { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { PreferencesService } from '../../../../workbench/services/preferences/browser/preferencesService.js';
import { IPreferencesService } from '../../../../workbench/services/preferences/common/preferences.js';
import { ISessionsPreferences, SessionsPreferences } from './sessionsPreferences.js';
import { registerWorktreeStorageSuggestion } from '../../../../workbench/contrib/sessions/browser/views/sessionStorageCleanupNotice.js';
import { WorktreeCleanupAction } from '../../sessions/browser/worktreeCleanupAction.js';
import { IProfileStorageService } from '../../../../platform/storage/common/profileStorageService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';

export function registerPreferences(services: InstantiationService, lifetime: DisposableStore, layout: IAgentWorkbenchLayoutService, adjustContentWidth: () => void, openIdeExtensions: IWorkbenchOptions['openIdeExtensions']): void {
	const commandService = services.get(ICommandService);
	lifetime.add(registerExtensionManagementActions());
	const workbenchPreferences = lifetime.add(services.createInstance(PreferencesService));
	const preferences = lifetime.add(services.createInstance(SessionsPreferences, workbenchPreferences, async () => {
		if (services.get(IContextKeyService).getValue(AgentWindowModeContext.key) === 'code') await commandService.executeCommand('sessions.open.code');
		// Code may start with only its tab strip. An explicit Preferences handoff needs visible editor content.
		layout.showPart('editor');
	}, adjustContentWidth));
	services.registerInstance(ISessionsPreferences, preferences);
	services.registerInstance(IPreferencesService, preferences);
	const lifecycle = services.get(ILifecycleService);
	if (lifecycle.registerWindowReuseBlocker) {
		lifetime.add(lifecycle.registerWindowReuseBlocker(() => preferences.hasUnsavedChanges));
	}
	lifetime.add(lifecycle.onBeforeShutdown(event => {
		event.veto(Promise.resolve(preferences.confirmClose()).then(confirmed => !confirmed), 'Sessions settings edits');
	}));
	if (services.has(IProfileStorageService)) {
		const contextKeys = services.get(IContextKeyService);
		lifetime.add(registerWorktreeStorageSuggestion(
			services.get(ISessionsManagementService), services.get(IProfileStorageService), services.get(INotificationService),
			services.get(ISessionsListModelService), services.get(IConfigurationService),
			async () => {
				if (contextKeys.getValue(AgentWindowModeContext.key) !== 'code') {
					await commandService.executeCommand('sessions.open.code');
				}
				await commandService.executeCommand(WorktreeCleanupAction.ID);
			},
		));
	}
	const openExtensions = async (options: ExtensionsOpenOptions): Promise<void> => {
		const filter = /^@(plugins|skills|connections|connectors)(?:\s+|$)/iu.exec(options.query ?? '');
		const section = filter?.[1]?.toLowerCase() ?? options.view ?? options.capabilityKind;
		const category = section === 'plugins' ? 'plugins'
			: section === 'skills' || section === 'skill' ? 'skills'
				: section === 'mcp' || section === 'connector' || section === 'connectors' || section === 'connections' ? 'connectors' : undefined;
		if (category && options.mode !== 'builtIn') {
			await commandService.executeCommand('sessions.open.customize', {
				category,
				collection: options.mode === 'browse' ? 'discover' : 'yours',
				query: filter ? options.query!.slice(filter[0].length) : options.query,
			});
		} else {
			await openIdeExtensions(options);
		}
	};
	lifetime.add(CommandsRegistry.register(OPEN_INSTALLED_EXTENSIONS_COMMAND_ID, (_accessor, value: unknown) => {
		const options = validateExtensionsOpenOptions(value ?? {});
		const installed = { ...options, view: options.view ?? 'plugins', mode: 'installed' } as const;
		return options.query && !options.view ? openIdeExtensions(installed) : openExtensions(installed);
	}));
	lifetime.add(CommandsRegistry.register(OPEN_EXTENSIONS_COMMAND_ID, (_accessor, value: unknown) => {
		return openExtensions(validateExtensionsOpenOptions(typeof value === 'string' ? { query: value.trim() } : value ?? {}));
	}));
}
