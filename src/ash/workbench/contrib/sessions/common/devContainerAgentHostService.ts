import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { Event } from '../../../../base/common/event.js';
import type { IObservable } from '../../../../base/common/observable.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import type { SessionExecutionTarget } from '../../../services/sessions/common/workspaceSelection.js';
import type { IAgentHostSessionsProvider } from './agentHostSessionsProvider.js';

/** Provisioning belongs to the shared backend's optional Docker Provider. */
export interface IDevContainerAgentHostService {
	readonly _serviceBrand: undefined;
	getTargets(token: CancellationToken): Promise<readonly SessionExecutionTarget[]>;
	isAvailable(workspace: string, token: CancellationToken): Promise<boolean>;
	waitForAvailability(workspace: string, available: boolean, token: CancellationToken): Promise<boolean | undefined>;
	observeEngineAvailability(connection: IAgentHostSessionsProvider['connectionStatus'], onDidChangeProvider: Event<void>): IObservable<boolean | undefined> | undefined;
	checkWorkspaceConfiguration(workspace: string, token: CancellationToken): Promise<boolean | undefined>;
	/** Shares preparation within this host scope; cancelling one caller never cancels another. */
	connect(workspace: string, token: CancellationToken): Promise<SessionExecutionTarget>;
	stopContainer(workspace: string, token: CancellationToken): Promise<void>;
	removeContainer(workspace: string, token: CancellationToken): Promise<void>;
}
export const IDevContainerAgentHostService = createDecorator<IDevContainerAgentHostService>('devContainerAgentHostService');
