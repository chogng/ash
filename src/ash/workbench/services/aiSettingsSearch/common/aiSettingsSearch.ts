import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

export interface SettingsSearchDocument {
	readonly id: string;
	readonly text: string;
}

/** Supplements the local Settings filter with ranked IDs from the current profile. */
export interface IAiSettingsSearchService {
	readonly _serviceBrand: undefined;
	onDidChange(listener: () => void): IDisposable;
	isEnabled(): Promise<boolean>;
	search(query: string, documents: SettingsSearchDocument[], signal: AbortSignal): Promise<readonly string[]>;
}

export const IAiSettingsSearchService = createServiceIdentifier<IAiSettingsSearchService>('aiSettingsSearchService');
