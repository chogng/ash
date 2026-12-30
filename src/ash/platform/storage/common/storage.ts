import { Emitter, type Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export const enum StorageScope {
	APPLICATION = 'application',
	PROFILE = 'profile',
	WORKSPACE = 'workspace',
}

export const enum StorageTarget {
	USER = 'user',
	MACHINE = 'machine',
}

export const enum WillSaveStateReason {
	PERIODIC = 'periodic',
	WORKSPACE_CHANGE = 'workspaceChange',
	SHUTDOWN = 'shutdown',
}

export type StorageValue = string | number | boolean | null | undefined;

export interface IStorageValueChangeEvent {
	readonly key: string;
	readonly scope: StorageScope;
	readonly target: StorageTarget | undefined;
	readonly external: boolean;
}

export interface IWillSaveStateEvent {
	readonly reason: WillSaveStateReason;
}

/**
 * Window-facing storage for small durable application state.
 *
 * Callers own key schemas and validation. Scope controls identity boundaries;
 * target records whether a value is machine-local or eligible for user sync.
 */
export interface IStorageService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeValue: Event<IStorageValueChangeEvent>;
	readonly onWillSaveState: Event<IWillSaveStateEvent>;
	get(key: string, scope: StorageScope, fallbackValue: string): string;
	get(key: string, scope: StorageScope): string | undefined;
	getBoolean(key: string, scope: StorageScope, fallbackValue: boolean): boolean;
	getBoolean(key: string, scope: StorageScope): boolean | undefined;
	getNumber(key: string, scope: StorageScope, fallbackValue: number): number;
	getNumber(key: string, scope: StorageScope): number | undefined;
	store(key: string, value: StorageValue, scope: StorageScope, target: StorageTarget): void;
	remove(key: string, scope: StorageScope): void;
	keys(scope: StorageScope, target: StorageTarget): readonly string[];
	/** Whether the current scope did not exist before this service session. */
	isNew(scope: StorageScope): boolean;
	flush(reason?: WillSaveStateReason): Promise<void>;
	/** Desktop's single writer can atomically claim application-wide onboarding. Other runtimes omit this capability. */
	compareAndSwapApplicationSharedValue?(key: string, expectedValue: string | undefined, newValue: string | undefined): Promise<boolean>;
}

export const IStorageService = createServiceIdentifier<IStorageService>('storageService');

/** Shared scoped reads and notifications for window storage backends. */
export abstract class AbstractStorageService extends Disposable implements IStorageService {
	declare readonly _serviceBrand: undefined;
	protected readonly _onDidChangeValue = this._register(new Emitter<IStorageValueChangeEvent>());
	protected readonly _onWillSaveState = this._register(new Emitter<IWillSaveStateEvent>());
	readonly onDidChangeValue = this._onDidChangeValue.event;
	readonly onWillSaveState = this._onWillSaveState.event;

	protected abstract getValue(key: string, scope: StorageScope): string | undefined;

	get(key: string, scope: StorageScope, fallbackValue: string): string;
	get(key: string, scope: StorageScope): string | undefined;
	get(key: string, scope: StorageScope, fallbackValue?: string): string | undefined {
		return this.getValue(key, scope) ?? fallbackValue;
	}

	getBoolean(key: string, scope: StorageScope, fallbackValue: boolean): boolean;
	getBoolean(key: string, scope: StorageScope): boolean | undefined;
	getBoolean(key: string, scope: StorageScope, fallbackValue?: boolean): boolean | undefined {
		const value = this.getValue(key, scope);
		if (value === 'true') return true;
		if (value === 'false') return false;
		return fallbackValue;
	}

	getNumber(key: string, scope: StorageScope, fallbackValue: number): number;
	getNumber(key: string, scope: StorageScope): number | undefined;
	getNumber(key: string, scope: StorageScope, fallbackValue?: number): number | undefined {
		const value = this.getValue(key, scope);
		if (value === undefined || !value.trim()) return fallbackValue;
		const number = Number(value);
		return Number.isFinite(number) ? number : fallbackValue;
	}

	abstract store(key: string, value: StorageValue, scope: StorageScope, target: StorageTarget): void;
	abstract remove(key: string, scope: StorageScope): void;
	abstract keys(scope: StorageScope, target: StorageTarget): readonly string[];
	abstract isNew(scope: StorageScope): boolean;
	abstract flush(reason?: WillSaveStateReason): Promise<void>;
}
