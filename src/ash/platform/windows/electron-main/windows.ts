import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';
import type { IWorkspaceOpenTarget } from '../../environment/common/argv.js';
import type { IWindowFileOpen } from '../../window/common/window.js';
import type { DevelopmentEvent, DevelopmentLaunch, DevelopmentRequest } from '../../debug/common/extensionHostDebug.js';

export interface IOpenConfiguration {
	readonly workspace?: IWorkspaceOpenTarget;
	readonly cwd: string;
	readonly files: readonly IWindowFileOpen[];
	readonly diffMode?: boolean;
	readonly forceNewWindow: boolean;
	readonly forceReuseWindow: boolean;
	readonly waitForFiles: boolean;
}

export interface IWindowsMainService {
	readonly _serviceBrand: undefined;
	openExtensionDevelopmentHostWindow(owner: number, project: DevelopmentLaunch, report: (event: DevelopmentEvent) => void): Promise<void>;
	closeExtensionDevelopmentHostWindow(owner: number, sessionId?: string): Promise<void>;
	requestExtensionHostDebug(owner: number, request: DevelopmentRequest): Promise<unknown>;
	open(configuration: IOpenConfiguration): Promise<{ readonly whenClosed: Promise<void>; readonly whenFilesClosed: Promise<void>; }>;
}

export const IWindowsMainService = createServiceIdentifier<IWindowsMainService>('windowsMainService');
