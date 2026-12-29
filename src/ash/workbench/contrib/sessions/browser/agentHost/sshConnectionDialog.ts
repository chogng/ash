import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { localize } from '../../../../../nls.js';
import type { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { canonicalRemoteConnectionDefinition, type RemoteConnectionDefinition } from '../../../../../platform/remote/common/remoteConnectionService.js';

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
