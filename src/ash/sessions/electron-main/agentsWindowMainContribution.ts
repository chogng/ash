import type { DisposableStore, IDisposable } from '../../base/common/lifecycle.js';
import type { IChannelServer } from '../../base/parts/ipc/common/ipc.js';
import type { DevelopmentAppServerReloader } from '../../platform/app-server-daemon/electron-main/developmentAppServerReloader.js';
import type { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';

export interface AgentsWindowMainContext {
	readonly profileRoot: string;
	readonly rendererRoot: string;
	readonly appServerEnabled: boolean;
	registerDevelopmentConnection(generationFile: string, ...connection: Parameters<DevelopmentAppServerReloader['registerConnection']>): IDisposable;
}

export interface AgentsWindowMainContribution extends IDisposable {
	attachWindow(windowId: number, resources: DisposableStore): void;
}

/** Registers host services at startup and scopes their per-window resources to Agents windows. */
export type AgentsWindowMainContributionFactory = (
	instantiation: IInstantiationService,
	ipc: IChannelServer<string>,
	context: AgentsWindowMainContext,
) => AgentsWindowMainContribution;
