import { createServiceIdentifier } from '../../platform/instantiation/common/instantiation.js';
import type { InstantiationService } from '../../platform/instantiation/common/instantiationService.js';
import type { DisposableStore } from '../../base/common/lifecycle.js';
import type { ISystemFileTransferService } from '../../platform/files/common/systemFileTransferService.js';
import type { IWorkbenchOptions } from './workbench.js';

export interface IPrimarySessionHost {
	readonly primaryHostServices: InstantiationService;
	readonly providerId: string;
	registerFiles(): ISystemFileTransferService;
	registerRouting(): void;
}

export interface ISessionHost {
	readonly _serviceBrand: undefined;
	registerPrimary(services: InstantiationService, options: IWorkbenchOptions, lifetime: DisposableStore): IPrimarySessionHost;
}

export const ISessionHost = createServiceIdentifier<ISessionHost>('sessions.sessionHost');
