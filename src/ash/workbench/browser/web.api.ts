import type { IConfigurationModel } from '../../platform/configuration/common/configuration.js';
import type { IURLCallbackProvider } from '../services/url/browser/urlService.js';
import type { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import type { IDisposable } from '../../base/common/lifecycle.js';
import type { IWorkbenchHost } from './rendererApi.js';
import type { ShutdownReason } from '../services/lifecycle/common/lifecycle.js';
import type {
	IAnyWorkspaceIdentifier,
} from '../../platform/workspace/common/workspace.js';
import type { WorkbenchDefaultLayout } from './layout.js';
import type { HTMLFileSystemProvider } from '../../platform/files/browser/htmlFileSystemProvider.js';
import type { IWebWorkspaceClient } from '../services/workspaces/browser/appServerWebWorkspaceClient.js';
import type { IEmbedderTerminalOptions } from '../services/terminal/common/embedderTerminalService.js';
import type { IUpdateProvider } from '../services/update/browser/updateService.js';

/**
 * Capabilities and identity supplied by an embedding Web application.
 *
 * The embedder owns transport authentication and must provide an API that
 * obeys the same renderer contract as the Electron preload bridge.
 */
export interface IWebWorkbenchHost {
	readonly encryptedMobileSession?: boolean;
	readonly api: IWorkbenchHost;
	/** A separately hosted copy of the webview assets; {{uuid}} identifies an isolated origin. */
	readonly webviewEndpoint?: string;
	readonly urlCallbackProvider?: IURLCallbackProvider;
	readonly webWorkspaceClient?: IWebWorkspaceClient;
	readonly workspace?: IAnyWorkspaceIdentifier;
	readonly container?: HTMLElement | null;
	readonly defaultLayout?: WorkbenchDefaultLayout;
	/** The embedding application compares its deployed build with this running page. */
	readonly updateProvider?: IUpdateProvider;
}

/** Inputs used to create one browser-hosted Workbench instance. */
export interface IWebWorkbenchConstructionOptions {
	readonly productName: string;
	readonly webviewEndpoint?: string;
	readonly createTextDocumentHost?: (services: IInstantiationService) => IDisposable;
	readonly api: IWorkbenchHost;
	readonly urlCallbackProvider?: IURLCallbackProvider;
	readonly initialConfiguration?: IConfigurationModel;
	readonly webWorkspaceClient?: IWebWorkspaceClient;
	readonly browserFileSystemProvider?: HTMLFileSystemProvider;
	readonly workspace?: IAnyWorkspaceIdentifier;
	readonly container: HTMLElement;
	readonly defaultLayout?: WorkbenchDefaultLayout;
	readonly updateProvider?: IUpdateProvider;
}

/** Lifecycle facade returned to a Web Workbench embedder. */
export interface IWebWorkbench extends IDisposable {
	readonly window: {
		createTerminal(options: IEmbedderTerminalOptions): Promise<void>;
	};
	/** Saved editors and dirty working copies are restored before startup completes. */
	readonly whenRestored: Promise<void>;
	shutdown(reason: ShutdownReason): Promise<void>;
}

declare global {
	/**
	 * Optional host capabilities installed before the shared Workbench entry is imported.
	 */
	var ashWebWorkbenchHost: IWebWorkbenchHost | undefined;
}
