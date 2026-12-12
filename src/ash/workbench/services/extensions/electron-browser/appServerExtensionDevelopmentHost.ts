import { throwIfCancelled } from '../../../../base/common/cancellation.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { extUri } from '../../../../base/common/resources.js';
import { isRecord } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import type { AppServerProtocolClient } from '../../../../platform/agentHost/browser/appServerProtocolClient.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { APP_SERVER_SERVER_REQUESTS } from '../../../../../../.build/protocol/typescript/index.js';
import { IExtensionService } from '../common/extensionService.js';
import { createDevelopmentProject } from './extensionDevelopmentProject.js';

/** Only the IDE that started this turn can consume its reviewed project operations. */
export class AppServerExtensionDevelopmentHost extends Disposable {
	constructor(
		client: AppServerProtocolClient,
		@IInstantiationService instantiation: IInstantiationService,
		@ICommandService commands: ICommandService,
		@IExtensionService extensions: IExtensionService,
		@IWorkspaceContextService workspace: IWorkspaceContextService,
		@IWorkspaceTrustManagementService trust: IWorkspaceTrustManagementService,
	) {
		super();
		const lifetime = new AbortController();
		this._register(toDisposable(() => lifetime.abort()));
		this._register(client.registerRequestHandler(APP_SERVER_SERVER_REQUESTS['app/request'], async ({ operation }, context) => {
			const signal = AbortSignal.any([lifetime.signal, context.signal]);
			throwIfCancelled(signal);
			if (operation.type !== 'ashExtensionCreate' && operation.type !== 'ashExtensionCheck' && operation.type !== 'ashExtensionRun') {
				throw new Error('Unsupported IDE operation');
			}
			const extension = await extensions.getExtension('ash.extension-development');
			if (extension?.sourceKind !== 'builtIn') {
				throw new Error(localize('extensionDevelopment.unavailable', 'Enable Ash Extension Development in this IDE window.'));
			}
			const directory = URI.file(operation.directory);
			const folder = workspace.getWorkspaceFolder(directory);
			if (!folder || folder.uri.scheme !== 'file' || folder.uri.authority || !trust.isWorkspaceTrusted()
				|| operation.type !== 'ashExtensionCheck' && !extUri.isEqual(directory, folder.uri)) {
				throw new Error(localize('extensionDevelopment.root', 'Open the project as a trusted local IDE workspace folder. Only checks can target a subfolder.'));
			}
			throwIfCancelled(signal);
			const uri = directory.toString();
			let result: unknown;
			switch (operation.type) {
				case 'ashExtensionCreate': {
					const template = await commands.executeCommand('ash.extensionDevelopment.create', { template: operation.template });
					throwIfCancelled(signal);
					if (!isRecord(template)) throw new Error('Invalid Ash extension template');
					result = await instantiation.invokeFunction(createDevelopmentProject, uri, template.files, template.toolchain, { name: operation.name, signal });
					break;
				}
				case 'ashExtensionCheck':
					result = await commands.executeCommand('ash.extensionDevelopment.validate', { uri });
					break;
				case 'ashExtensionRun':
					result = await commands.executeCommand('ash.extensionDevelopment.run', { uri, target: operation.target });
					break;
			}
			throwIfCancelled(signal);
			if (!isRecord(result)) throw new Error(localize('extensionDevelopment.notStarted', 'Check the extension manifest and the requested window target.'));
			return { json: JSON.stringify(result) };
		}));
	}
}
