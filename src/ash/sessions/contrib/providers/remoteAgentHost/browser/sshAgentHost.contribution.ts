import { Dialog } from '../../../../../base/browser/ui/dialog/dialog.js';
import { IHostService } from '../../../../../workbench/services/host/browser/host.js';
import { createWorkbenchDialogOptions } from '../../../../../workbench/browser/parts/dialogs/dialog.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../../nls.js';
import { MenuId, MenusRegistry } from '../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IsSessionsWindowContext } from '../../../../../workbench/common/contextkeys.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { OpenSettingsCommandId } from '../../../../../workbench/contrib/preferences/common/preferences.js';
import { canonicalRemoteConnectionDefinition, IRemoteConnectionService } from '../../../../../platform/remote/common/remoteConnectionService.js';
import { IRemoteAgentHostService } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';

const manageHostsCommand = 'sessions.action.manageAgentHosts';

/** Opens the Connections settings and handles remote setup from the environment picker. */
export class SSHAgentHostContribution extends Disposable {
	private readonly newEnvironment = this._register(new MutableDisposable<Dialog>());

	constructor(
		@IRemoteAgentHostService remoteHosts: IRemoteAgentHostService,
		@IRemoteConnectionService private readonly connections: IRemoteConnectionService,
		@ILayoutService private readonly layout: ILayoutService,
		@ICommandService private readonly commands: ICommandService,
		@IHostService private readonly hostService: IHostService,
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
		if (this.newEnvironment.value || (transport === 'ssh' && !this.connections.available)) return false;
		const cancel = localize('sessions.environment.cancel', 'Cancel');
		const transports = this.connections.available ? [
			localize('sessions.environment.ssh', 'SSH'),
			localize('sessions.environment.tunnel', 'Ash Tunnel'),
		] : [localize('sessions.environment.tunnel', 'Ash Tunnel')];
		try {
			if (transport === undefined) {
				const choose = new Dialog(this.layout.activeContainer, localize('sessions.environment.newEnvironment', 'New Environment'), [...transports, cancel], createWorkbenchDialogOptions({
					cancelId: transports.length,
					detail: localize('sessions.environment.transportHelp', 'Save an SSH connection or connect using an authenticated Ash Tunnel URL.'),
				}, this.hostService));
				this.newEnvironment.value = choose;
				const choice = await choose.show();
				if (this.isDisposed || choice.button === transports.length) return false;
				this.newEnvironment.clear();
				transport = transports.length === 1 || choice.button === 1 ? 'tunnel' : 'ssh';
			}
			if (transport === 'tunnel') {
				return !!await this.commands.executeCommand<string>('sessions.action.connectTunnelAgentHost');
			}
			if (!this.connections.available) return false;
			const ssh = new Dialog(this.layout.activeContainer, localize('sessions.environment.newSSH', 'New SSH Connection'), [localize('sessions.environment.save', 'Save'), cancel], createWorkbenchDialogOptions({
				cancelId: 1,
				inputs: [
					{ placeholder: localize('sessions.environment.connectionName', 'Connection name') },
					{ placeholder: localize('sessions.environment.sshHost', 'OpenSSH host alias') },
					{ placeholder: localize('sessions.environment.workspacePath', 'Absolute workspace path') },
				],
			}, this.hostService));
			this.newEnvironment.value = ssh;
			const result = await ssh.show();
			if (this.isDisposed || result.button !== 0 || !result.values) return false;
			const [name, host, workspace] = result.values;
			await this.connections.save(canonicalRemoteConnectionDefinition({ name: name!, host: host!, workspace: workspace! }));
			return !this.isDisposed;
		} finally {
			this.newEnvironment.clear();
		}
	}

}
