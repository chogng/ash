import type { Event } from '../../../base/common/event.js';
import type { JsonValue } from '../../../base/common/jsonValue.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export interface LanguageServerConfiguration {
	readonly mode: 'enabled' | 'disabled';
	readonly executable?: string;
	readonly languageIds?: readonly string[];
	readonly args?: readonly string[];
	readonly environment?: Readonly<Record<string, string>>;
	readonly initializationOptions?: JsonValue;
	readonly settings?: Readonly<Record<string, JsonValue>>;
}

/** Connection-local process state; discovery alone never starts a server. */
export type LanguageServerState =
	| { readonly type: 'starting' | 'ready' | 'stopped' | 'idle'; }
	| { readonly type: 'backingOff'; readonly attempt: number; readonly retryAfterMillis: number; }
	| { readonly type: 'crashLoop'; readonly restartAttempts: number; readonly message: string; }
	| { readonly type: 'failed'; readonly message: string; };

export interface LanguageServerControl {
	readonly action: 'restart' | 'stop' | 'suspend' | 'resume';
	readonly dirId?: string;
	/** Omit to control only the servers already started in this directory. */
	readonly serverId?: string;
}

export interface LanguageServerInventory {
	readonly projectId?: string;
	readonly allowed: boolean;
	readonly projectEnabled: boolean;
	readonly entries: readonly {
		readonly id: string;
		readonly languageIds: readonly string[];
		readonly marketplacePackage?: string;
		readonly source: 'bundled' | 'managed' | 'extension' | 'local' | 'onDemand';
		readonly enabled: boolean;
		readonly projectEnabled: boolean;
	}[];
}

export interface LanguageServerSnapshot {
	readonly inventory?: LanguageServerInventory;
	readonly revision: number;
	readonly configurations: Readonly<Record<string, LanguageServerConfiguration>>;
	readonly servers: readonly { readonly id: string; readonly languageIds: readonly string[]; readonly state?: LanguageServerState; }[];
}

export interface LanguageServerEnablement {
	readonly revision: number;
	readonly enabled: boolean;
	readonly worktreesEnabled?: boolean;
}

export type LanguageServerEnablementScope = 'all' | 'worktrees' | { readonly projectId: string; readonly dirId?: string; readonly serverId?: string; };

export interface ILanguageServerService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeConfig: Event<void>;
	readonly onDidChangeInventory?: Event<void>;
	readEnablement(): Promise<LanguageServerEnablement | undefined>;
	setEnabled(enabled: boolean, expectedRevision: number, scope?: LanguageServerEnablementScope): Promise<void>;
	read(dirId?: string, inventory?: 'profile' | 'project'): Promise<LanguageServerSnapshot>;
	control(request: LanguageServerControl): Promise<void>;
	configure(serverId: string, configuration: LanguageServerConfiguration, expectedRevision: number): Promise<void>;
	removeConfiguration(serverId: string, expectedRevision: number): Promise<void>;
}

export const ILanguageServerService = createServiceIdentifier<ILanguageServerService>('languageServerService');
export const OPEN_LANGUAGE_SERVERS_COMMAND_ID = 'ash.languageServers.open';
