import './media/workspaceTrustDialog.css';
import type { WorkbenchDialogHost } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { BrowserDialogHandler } from '../../../../workbench/browser/parts/dialogs/dialogHandler.js';
import { DialogResult, type DialogRequest, type IDialogHandler, type IDialogOutcome } from '../../../../platform/dialogs/common/dialogs.js';
import { Disposable, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { createUuid } from '../../../../base/common/uuid.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { h, isHTMLElement } from '../../../../base/browser/dom.js';
import { localize, localize2 } from '../../../../nls.js';
import {
	IAppServerApi,
	type IAppServerConnectionRecovery,
} from '../../../../platform/agentHost/common/appServerApi.js';
import { MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import {
	AccessibleContentProvider,
	AccessibleViewProviderId,
	AccessibleViewType,
	AccessibilityVerbositySettingId,
} from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import type { IDirectoryPermissionRequestService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import {
	AppServerRecoveryAvailableContext,
	ReconnectAppServerCommandId,
} from '../../../../workbench/contrib/remote/browser/remoteActions.js';
import { Menus } from '../../../browser/menus.js';
import { ISessionFolderTrustRetryService, SessionFolderTrustRetryService } from '../../../services/workspace/browser/sessionFolderTrustRetryService.js';
import { WorkspaceFolderManagementContribution } from './workspaceFolderManagement.js';

const retryFolderTrustCommandId = 'sessions.workspace.retryFolderTrust';
const folderTrustRetryScope = new RawContextKey<string>('sessions.folderTrustRetryScope', '');
const noFolderTrustRetry = ContextKeyExpr.not(folderTrustRetryScope.key);

registerSingleton(ISessionFolderTrustRetryService, SessionFolderTrustRetryService, InstantiationType.Delayed);
CommandsRegistry.register(retryFolderTrustCommandId, accessor => accessor.get(ISessionFolderTrustRetryService).pending.get()?.run());

registerWorkbenchContribution(WorkspaceFolderManagementContribution.ID, WorkbenchPhase.BlockRestore, accessor =>
	accessor.get(IInstantiationService).createInstance(WorkspaceFolderManagementContribution),
);

interface SessionFolderTrustRequest {
	readonly paths: readonly string[];
	readonly remoteHostLabel?: string;
}

export function createSessionFolderTrustRequestService(
	container: HTMLElement,
	showPrompt: (load: () => Promise<DialogRequest>, handler: IDialogHandler, signal?: AbortSignal) => Promise<IDialogOutcome>,
	hostService?: WorkbenchDialogHost,
): IDirectoryPermissionRequestService & {
	confirmFoldersTrust(request: SessionFolderTrustRequest, signal?: AbortSignal): Promise<boolean>;
} {
	const confirmFoldersTrust = async (request: SessionFolderTrustRequest, signal?: AbortSignal): Promise<boolean> => {
		const document = container.ownerDocument;
		const multiple = request.paths.length > 1;
		const detail = h(document, 'div', { className: 'ash-sessions-directory-permission-detail' });
		const explanation = h(document, 'div');
		explanation.textContent = multiple ? localize(
			'sessions.workspace.trustFoldersDetail',
			'Trust allows Agents to read and edit files, run commands, and load project instructions and integrations in these folders. Continue only if you trust every folder listed.',
		) : localize(
			'sessions.workspace.trustDetail',
			'Trust allows Agents to read and edit files, run commands, and load project instructions and integrations in this folder.',
		);
		detail.append(explanation);
		if (request.remoteHostLabel) {
			const host = h(document, 'div');
			host.textContent = localize('sessions.workspace.remoteTrustHost', 'Remote environment: {0}', request.remoteHostLabel);
			detail.append(host);
		}
		const paths = request.paths.map(path => h(document, 'div', {
			className: 'ash-dialog-resource',
			attributes: multiple ? { role: 'listitem' } : undefined,
		}, path));
		if (multiple) {
			detail.append(h(document, 'div', {
				className: 'ash-sessions-directory-permission-detail',
				attributes: { role: 'list' },
			}, ...paths));
		} else {
			detail.append(...paths);
		}
		const handler = new BrowserDialogHandler(container, {
			messageAsTitle: true,
			layout: 'form',
			extraClasses: ['ash-sessions-directory-permission-dialog'],
			detailElement: detail,
			disableCloseButton: true,
			disableDefaultAction: true,
			focusCancelButton: true,
		}, hostService);
		const outcome = await showPrompt(async () => ({
			kind: 'confirmation',
			message: multiple ? localize('sessions.workspace.trustFoldersQuestion', 'Trust these folders?')
				: localize('sessions.workspace.trustQuestion', 'Trust this workspace?'),
			primaryButton: multiple ? localize('sessions.workspace.trustFolders', 'Trust Folders')
				: localize('sessions.workspace.trustAndOpen', 'Trust and Open'),
		}), handler, signal);
		return outcome.button === DialogResult.Primary;
	};
	return {
		requiresDevelopmentTrust: true,
		confirmFoldersTrust,
		async requestDirectoryPermissions(request, signal) {
			return await confirmFoldersTrust({ paths: [request.path], remoteHostLabel: request.remoteHostLabel }, signal) ? 'development' : 'cancel';
		},
	};
}

type WorkspaceRecoveryState = IAppServerConnectionRecovery['status'] | 'workspaceTrust' | 'workspaceFailed' | 'workspacePreparing';

const connectionRecoveryState = new RawContextKey<WorkspaceRecoveryState>(
	'sessions.connectionRecoveryState',
	'idle',
);

/** Window chrome shows connection recovery and explicit folder authorization retries. */
class WorkspaceStatusContribution extends Disposable {
	private readonly folderTrustEntry = this._register(new MutableDisposable<IDisposable>());
	private readonly recoveryNotification = this._register(new MutableDisposable<IDisposable>());
	private recoveryStatus: WorkspaceRecoveryState | undefined;

	constructor(
		@IAppServerApi api: IAppServerApi,
		@IContextKeyService contextKeys: IContextKeyService,
		@ICommandService commands: ICommandService,
		@INotificationService notifications: INotificationService,
		@ISessionFolderTrustRetryService folderTrustRetry: ISessionFolderTrustRetryService,
	) {
		super();
		const scope = createUuid();
		const retryScope = folderTrustRetryScope.bindTo(contextKeys);
		this._register(toDisposable(() => retryScope.reset()));
		this._register(autorun(reader => {
			const retry = folderTrustRetry.pending.read(reader);
			this.folderTrustEntry.clear();
			if (!retry) {
				retryScope.reset();
				return;
			}
			const title = localize2('sessions.workspaceStatus.retryFolderTrust', 'Retry trust for {0}', retry.path);
			this.folderTrustEntry.value = MenusRegistry.appendMenuItem(Menus.TitleBarRightLayout, {
				group: 'navigation',
				order: 0,
				when: folderTrustRetryScope.isEqualTo(scope),
				command: { id: retryFolderTrustCommandId, title, tooltip: title, icon: Lxicon.lock },
			});
			retryScope.set(scope);
			status(title.value);
		}));
		const available = AppServerRecoveryAvailableContext.bindTo(contextKeys);
		const connectionState = connectionRecoveryState.bindTo(contextKeys);
		this._register(
			toDisposable(() => {
				available.reset();
				connectionState.reset();
			}),
		);
		const recovery = api.recovery;
		if (!recovery) return;
		const reloadLabel = localize2('sessions.workspaceStatus.reload', 'Reload Agent Window');
		const reload: IAction = {
			id: 'workbench.action.reloadWindow',
			get label() { return reloadLabel.value; },
			get tooltip() { return reloadLabel.value; },
			enabled: true,
			run: () => commands.executeCommand('workbench.action.reloadWindow'),
		};
		const recoveryActions = [
			[
				'recovering',
				ReconnectAppServerCommandId,
				localize2('appServer.recovering', 'Reconnecting to the Agent Host…'),
				localize2('appServer.recovering', 'Reconnecting to the Agent Host…'),
				Lxicon.refresh,
			],
			[
				'failed',
				ReconnectAppServerCommandId,
				localize2('sessions.workspaceStatus.reconnect', 'Reconnect Agent Host'),
				localize2('sessions.workspaceStatus.connectionFailed', 'Could not reconnect to the Agent Host. Try again.'),
				Lxicon.warning,
			],
			[
				'workspaceTrust',
				ReconnectAppServerCommandId,
				localize2('sessions.workspaceStatus.trust', 'Trust this workspace'),
				localize2('sessions.workspaceStatus.trust', 'Trust this workspace'),
				Lxicon.lock,
			],
			[
				'workspacePreparing',
				ReconnectAppServerCommandId,
				localize2('appServer.preparingWorkspace', 'Preparing the workspace…'),
				localize2('appServer.preparingWorkspace', 'Preparing the workspace…'),
				Lxicon.refresh,
			],
			[
				'workspaceFailed',
				ReconnectAppServerCommandId,
				localize2('sessions.workspaceStatus.retryWorkspace', 'Retry workspace restore'),
				localize2('sessions.workspaceStatus.workspaceFailed', 'Could not restore the workspace. Try again.'),
				Lxicon.warning,
			],
			['unavailable', 'workbench.action.reloadWindow', reloadLabel, reloadLabel, Lxicon.warning],
		] as const;
		for (const [state, command, title, tooltip, icon] of recoveryActions) {
			this._register(
				MenusRegistry.appendMenuItem(Menus.TitleBarRightLayout, {
					group: 'navigation',
					order: 0,
					when: state === 'workspaceTrust'
						? ContextKeyExpr.and(connectionRecoveryState.isEqualTo(state), noFolderTrustRetry)
						: connectionRecoveryState.isEqualTo(state),
					command: { id: command, title, tooltip, icon },
				}),
			);
		}
		const updateConnection = (): void => {
			const recoveryStatus = recovery.status;
			const canRetry = recoveryStatus === 'failed' || recoveryStatus === 'recovering';
			let next: WorkspaceRecoveryState = recoveryStatus;
			if (canRetry && recovery.phase === 'workspaceTrust') {
				next = 'workspaceTrust';
			} else if (canRetry && recovery.phase === 'workspace') {
				next = recoveryStatus === 'failed' ? 'workspaceFailed' : 'workspacePreparing';
			}
			const previous = this.recoveryStatus;
			if (next === previous) return;
			contextKeys.bufferChangeEvents(() => {
				available.set(canRetry);
				connectionState.set(next);
			});
			this.recoveryStatus = next;
			if (next === 'idle' || next === 'suspended') {
				this.recoveryNotification.clear();
				if (next === 'idle' && previous && previous !== 'idle' && previous !== 'suspended') {
					const restoredWorkspace = previous === 'workspaceTrust' || previous === 'workspacePreparing' || previous === 'workspaceFailed';
					status(restoredWorkspace
						? localize('sessions.workspaceStatus.workspaceRestored', 'Workspace restored.')
						: localize('sessions.workspaceStatus.connected', 'Agent Host connection restored.'));
				}
				return;
			}
			if (next === 'unavailable') {
				const message = localize(
					'appServer.recoveryUnavailable',
					'The Agent Host connection cannot be restored. {0}',
					recovery.error ?? '',
				);
				status(message);
				// A terminal connection failure needs a global recovery action; ordinary reconnects do not.
				const notification = notifications.notify({
					severity: Severity.Error,
					message,
					sticky: true,
					actions: { primary: [reload] },
				});
				this.recoveryNotification.value = toDisposable(() => notification.close());
			} else {
				const action = recoveryActions.find(([state]) => state === next);
				if (action) status(action[3].value);
				this.recoveryNotification.clear();
			}
		};
		this._register(recovery.onDidChange(updateConnection));
		updateConnection();
	}
}

registerWorkbenchContribution('sessions.contrib.workspaceStatus', WorkbenchPhase.BlockRestore, accessor =>
	accessor.get(IInstantiationService).createInstance(WorkspaceStatusContribution),
);

AccessibleViewRegistry.register({
	type: AccessibleViewType.Help,
	priority: 110,
	name: 'sessionsWorkspaceStatus',
	getProvider: accessor => {
		const layout = accessor.get(ILayoutService);
		const focused = layout.mainContainer.ownerDocument.activeElement;
		if (!isHTMLElement(focused)) return undefined;
		const action = focused.closest<HTMLElement>('.ash-sessions-titlebar [data-action-id]');
		if (
			!action ||
			![retryFolderTrustCommandId, ReconnectAppServerCommandId, 'workbench.action.reloadWindow'].includes(
				action.dataset.actionId ?? '',
			)
		)
			return undefined;
		// These controls belong to the existing Agents window help and verbosity scope.
		return new AccessibleContentProvider(
			AccessibleViewProviderId.AgentSessions,
			{ type: AccessibleViewType.Help },
			() =>
				localize(
					'sessions.workspaceStatus.help',
					"Agent window status\nThe title bar shows connection and workspace recovery. Use Tab and Shift+Tab to reach the status actions, and Enter or Space to activate them. Retry trust for a folder reopens the authorization prompt for the folder you chose. Trust this workspace retries authorization for the window workspace. Retry workspace restore tries to reopen the workspace. Reconnect Agent Host retries the connection without resending unfinished messages. Agent Host: Reconnect is also available in the Command Palette. Reload Agent Window is offered when the connection cannot be restored. Escape closes this help and returns focus.",
				),
			() => {
				if (focused.isConnected) focused.focus();
				else layout.focus();
			},
			AccessibilityVerbositySettingId.AgentSessions,
		);
	},
});
