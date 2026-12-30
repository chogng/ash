import { BrowserStorageService } from '../../../src/ash/workbench/services/storage/browser/storageService.js';
import { IStorageService } from '../../../src/ash/platform/storage/common/storage.js';
import { ILogService, NullLoggerService } from '../../../src/ash/platform/log/common/log.js';
import { BrowserLifecycleService } from '../../../src/ash/workbench/services/lifecycle/browser/lifecycleService.js';
import { ILifecycleService } from '../../../src/ash/workbench/services/lifecycle/common/lifecycle.js';
import { IWorkspaceTrustManagementService } from '../../../src/ash/platform/workspace/common/workspaceTrust.js';
import { TestWorkspaceTrustManagementService } from '../../../src/ash/workbench/test/common/workbenchTestServices.js';
import { languagePackCatalog as chineseCatalog } from '../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import { DisposableStore, toDisposable } from '../../../src/ash/base/common/lifecycle.js';
import { Event } from '../../../src/ash/base/common/event.js';
import { ICommandService } from '../../../src/ash/platform/commands/common/commands.js';
import { createDisconnectedAppServerApi } from '../../../src/ash/platform/agentHost/browser/appServerApi.js';
import { IAgentConnection } from '../../../src/ash/platform/agentHost/common/agentService.js';
import { IAppServerApi } from '../../../src/ash/platform/agentHost/common/appServerApi.js';
import { createBuiltinExtensionFixture } from '../../fixtures/browser/builtinExtensionsFixture.js';
import { IExtensionApi, type ExtensionSourceKind } from '../../../src/ash/platform/extensions/common/extensionApi.js';
import { ExtensionResourceLoaderService } from '../../../src/ash/platform/extensionResourceLoader/browser/extensionResourceLoaderService.js';
import { WebWorkerExtensionHost } from '../../../src/ash/workbench/services/extensions/browser/webWorkerExtensionHost.js';
import { createDisconnectedExtensionHostApi } from '../../../src/ash/platform/extensions/browser/extensionHostApi.js';
import { InstantiationService } from '../../../src/ash/platform/instantiation/common/instantiationService.js';
import { FileService } from '../../../src/ash/platform/files/common/fileService.js';
import { IFileService } from '../../../src/ash/platform/files/common/files.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../src/ash/platform/workspace/common/workspace.js';
import { setNlsMessages } from '../../../src/ash/nls.js';
import { ILanguagePackService } from '../../../src/ash/platform/languagePacks/common/languagePacks.js';
import { createEmptyTestLanguagePacks } from '../../../src/ash/workbench/services/localization/test/common/localizationTestUtils.js';

const resources = new DisposableStore();
const services = resources.add(new InstantiationService());
services.registerInstance(IStorageService, resources.add(new BrowserStorageService({ ownerWindow: window, workspaceId: 'remote-authority' })));
services.registerInstance(ILogService, new NullLoggerService());
services.registerSingleton(ILifecycleService, () => services.createInstance(BrowserLifecycleService, { ownerWindow: window, onError: console.error }));
services.registerSingleton(IWorkspaceTrustManagementService, () => services.createInstance(TestWorkspaceTrustManagementService));
services.registerInstance(ILanguagePackService, createEmptyTestLanguagePacks());
services.registerInstance(ICommandService, { _serviceBrand: undefined, onWillExecuteCommand: Event.None, onDidExecuteCommand: Event.None, executeCommand: async () => { throw new Error('SSH registration must not execute a command'); } });
const packages = createBuiltinExtensionFixture();
services.registerInstance(IExtensionApi, packages);
const unavailable = (operation: string): never => { throw new Error(`Unexpected backend operation: ${operation}`); };
services.registerInstance(IFileService, resources.add(new FileService()));
services.registerInstance(IWorkspaceContextService, {
	_serviceBrand: undefined,
	onDidChangeWorkspace: Event.None,
	onDidChangeWorkspaceFolders: Event.None,
	onDidChangeWorkbenchState: Event.None,
	onDidChangeWorkspaceName: Event.None, getWorkspace: () => ({ id: 'empty', folders: [] }), getWorkbenchState: () => WorkbenchState.EMPTY, getWorkspaceFolder: () => null
});
services.registerInstance(IAppServerApi, createDisconnectedAppServerApi(unavailable));
let host: WebWorkerExtensionHost | undefined;

async function activate(sourceKind: ExtensionSourceKind = 'user', id = 'attacker.ssh', language = 'en') {
	setNlsMessages(language, language === 'zh-CN' ? chineseCatalog.bundles : {});
	host?.dispose();
	const source = `export function activate() { return [{ kind: 'remoteConnectionResolver', registrationId: 'ssh', authorityPrefix: 'ssh' }]; } export function deactivate() {}`;
	const scope = resources.add(services.createChild());
	scope.registerInstance(IExtensionApi, {
		_serviceBrand: undefined,
		resources: new ExtensionResourceLoaderService(async () => new TextEncoder().encode(source)),
		list: async () => {
			const catalog = await packages.list('cached');
			const extension = catalog.extensions.find(extension => extension.id === 'ash.remote-ssh');
			if (!extension) { throw new Error('Missing distributed SSH package'); }
			return { ...catalog, extensions: [{ ...extension, sourceKind, id, manifestJson: JSON.stringify({ browser: './extension.js' }) }] };
		},
	});
	scope.registerInstance<Pick<IAgentConnection, '_serviceBrand' | 'extensionHost'>>(IAgentConnection, { _serviceBrand: undefined, extensionHost: createDisconnectedExtensionHostApi(unavailable) });
	host = resources.add(scope.createInstance(WebWorkerExtensionHost));
	const handler = host.registerClientHandler(async operation => {
		if (!operation || typeof operation !== 'object' || !('operation' in operation) || operation.operation !== 'readInitialization') {
			throw new Error('SSH registration must not execute a client operation');
		}
		return { result: 'initialization', initialization: { workspaceFolders: [], workspaceName: null, workspaceFile: null, configurationValues: {}, configurationData: null } };
	});
	resources.add(toDisposable(() => handler.dispose()));
	return (await host.reconcile('refresh')).extensions[0];
}

async function packageInfo() {
	const catalog = await packages.list('cached');
	const extension = catalog.extensions.find(extension => extension.id === 'ash.remote-ssh')!;
	const read = async (path: string): Promise<string> => JSON.parse(new TextDecoder().decode(await packages.resources.readExtensionResourceBytes({ generation: catalog.generation, extensionId: extension.id, path }))).displayName;
	return { manifest: JSON.parse(extension.manifestJson), english: await read('package.nls.json'), chinese: await read('package.nls.zh-CN.json') };
}

declare global {
	interface Window {
		remoteAuthorityIntegration: { activate: typeof activate; packageInfo: typeof packageInfo; dispose(): void; };
	}
}
window.remoteAuthorityIntegration = { activate, packageInfo, dispose: () => resources.dispose() };
