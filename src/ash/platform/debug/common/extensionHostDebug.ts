import type { Event } from '../../../base/common/event.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export interface DevelopmentLaunch {
	readonly id: string;
	readonly root: string;
	readonly path: string;
	readonly target: 'agents' | 'ide' | 'both';
}

export interface DevelopmentEvent {
	readonly id: string;
	readonly kind: 'output' | 'error' | 'exit' | 'stopped' | 'continued' | 'attached' | 'detached';
	readonly message: string;
}

/** The development adapter can inspect a paused frame but cannot run arbitrary inspector commands. */
export type DevelopmentRequest = { readonly id: string; } & (
	| { readonly command: 'setBreakpoints'; readonly path: string; readonly lines: readonly number[]; }
	| { readonly command: 'scopes' | 'variables'; readonly reference: number; }
	| { readonly command: 'pause' | 'continue' | 'next' | 'stepIn' | 'stepOut' | 'stackTrace'; }
);

export const IExtensionHostDebugService = createServiceIdentifier<IExtensionHostDebugService>('extensionHostDebugService');

/** The IDE controls sessions. Only their designated development window can
 * receive a project and send diagnostics back to the launching session. */
export interface IExtensionHostDebugService {
	readonly _serviceBrand: undefined;
	readonly onDidReceiveEvent: Event<DevelopmentEvent>;
	readonly onReload: Event<string>;
	openExtensionDevelopmentHostWindow(project: DevelopmentLaunch): Promise<void>;
	request(request: DevelopmentRequest): Promise<unknown>;
	close(sessionId: string): Promise<void>;
	getDevelopmentProject(): Promise<DevelopmentLaunch | undefined>;
	report(event: DevelopmentEvent): Promise<void>;
}
