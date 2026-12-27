import { toErrorMessage } from '../../../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../../../nls.js';
import { MenuId, MenusRegistry } from '../../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IsSessionsWindowContext } from '../../../../../common/contextkeys.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { OpenSettingsCommandId } from '../../../../preferences/common/preferences.js';
import { canonicalRemoteConnectionDefinition, IRemoteConnectionService, type RemoteConnectionDefinition } from '../../../../../../platform/remote/common/remoteConnectionService.js';
import { IRemoteAgentHostService } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';

const manageHostsCommand = 'sessions.action.manageAgentHosts';

export async function editSSHConnection(
	dialogs: IDialogService,
	original: RemoteConnectionDefinition | undefined,
	save: (connection: RemoteConnectionDefinition) => Promise<RemoteConnectionDefinition | undefined>,
): Promise<RemoteConnectionDefinition | undefined> {
	let draft = original;
	let detail: string | undefined;
	while (true) {
		const result = await dialogs.input({
			message: original ? localize('sessions.settings.connections.editSSH', 'Edit SSH Connection')
				: localize('sessions.environment.newSSH', 'New SSH Connection'),
			detail,
			inputs: [
				{ placeholder: localize('sessions.environment.connectionName', 'Connection name'), value: draft?.name },
				{ placeholder: localize('sessions.environment.sshHost', 'OpenSSH host alias'), value: draft?.host },
				{ placeholder: localize('sessions.environment.workspacePath', 'Absolute workspace path'), value: draft?.workspace },
			],
			primaryButton: localize('sessions.environment.save', 'Save'),
		});
		if (!result.confirmed || !result.values) return;
		const [name, host, workspace] = result.values;
		draft = { name, host, workspace };
		try {
			const connection = canonicalRemoteConnectionDefinition(draft);
			if (original && original.name === connection.name && original.host === connection.host && original.workspace === connection.workspace) return;
			return await save(connection);
		} catch (error) {
			if (isCancellationError(error)) return;
			detail = localize('sessions.settings.connections.saveFailed', 'Could not save the SSH connection: {0}', toErrorMessage(error));
		}
	}
}

/** Opens the Connections settings and handles remote setup from the environment picker. */
export class SSHAgentHostContribution extends Disposable {
	private addingEnvironment = false;

	constructor(
		@IRemoteAgentHostService remoteHosts: IRemoteAgentHostService,
		@IRemoteConnectionService private readonly connections: IRemoteConnectionService,
		@IDialogService private readonly dialogs: IDialogService,
		@ICommandService private readonly commands: ICommandService,
	) {
		super();
		if (!remoteHosts.isAvailable) { return; }
		this._register(CommandsRegistry.register(manageHostsCommand, accessor => {
			if (accessor.get(IContextKeyService).getValue(IsSessionsWindowContext.key)) {
				return this.commands.executeCommand(OpenSettingsCommandId, { section: 'connections' });
			}
		}));
		this._register(CommandsRegistry.register('sessions.action.newRemoteEnvironment', (_accessor, transport) => {
			if (transport !== undefined && transport !== 'ssh' && transport !== 'tunnel') return false;
			return this.addEnvironment(transport);
		}));
		const command = { id: manageHostsCommand, title: localize2({ bundle: 'ash.workbench', key: 'agentHosts.manage' }, 'Agents: Manage Connected Hosts') };
		this._register(MenusRegistry.appendMenuItem(MenuId.CommandPalette, { command, when: IsSessionsWindowContext.isEqualTo(true) }));
	}

	private async addEnvironment(transport?: 'ssh' | 'tunnel'): Promise<boolean> {
		if (this.addingEnvironment || (transport === 'ssh' && !this.connections.available)) return false;
		this.addingEnvironment = true;
		try {
			if (transport === undefined) {
				const ssh = { label: localize('sessions.environment.ssh', 'SSH'), run: () => 'ssh' as const };
				const tunnel = { label: localize('sessions.environment.tunnel', 'Ash Tunnel'), run: () => 'tunnel' as const };
				const { result } = await this.dialogs.prompt<'ssh' | 'tunnel'>({
					title: localize('sessions.environment.newEnvironment', 'New Environment'),
					message: localize('sessions.environment.transportHelp', 'Save an SSH connection or connect using an authenticated Ash Tunnel URL.'),
					buttons: this.connections.available ? [ssh, tunnel] : [tunnel],
				});
				if (this.isDisposed || !result) return false;
				transport = result;
			}
			if (transport === 'tunnel') {
				return !!await this.commands.executeCommand<string>('sessions.action.connectTunnelAgentHost');
			}
			if (!this.connections.available) return false;
			const saved = await editSSHConnection(this.dialogs, undefined, async value => this.isDisposed ? undefined : this.connections.save(value));
			return !!saved && !this.isDisposed;
		} finally {
			this.addingEnvironment = false;
		}
	}
}
