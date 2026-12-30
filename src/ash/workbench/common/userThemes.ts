import type { IColorTheme } from '../../platform/theme/common/themeService.js';
import { createServiceIdentifier } from '../../platform/instantiation/common/instantiation.js';
import type { ColorScheme } from '../../platform/theme/common/theme.js';
import type { URI } from '../../base/common/uri.js';

export interface IUserThemeLoadIssue {
	readonly file: string;
	readonly message: string;
}

export interface IUserThemeSource {
	readonly id: string;
	readonly file: string;
}

export interface IUserThemeSaveResult {
	readonly file: string;
	readonly theme: IColorTheme;
}

export interface IUserThemeDeleteResult {
	readonly colorScheme: ColorScheme;
	readonly file: string;
}

/** Window capability for reading, creating, replacing, and reloading user themes. */
export interface IUserThemeService {
	readonly _serviceBrand: undefined;
	readonly available: boolean;
	/** The profile resource URI, retaining the provider that owns theme files. */
	readonly directory: URI | undefined;
	readonly issues: readonly IUserThemeLoadIssue[];

	sourceFor(themeId: string): IUserThemeSource | undefined;
	getSource(themeId: string): string | undefined;
	/** Compiles an unsaved candidate using the loaded theme's include boundary. */
	resolve(source: string, themeId?: string): Promise<IColorTheme>;
	delete(themeId: string): Promise<IUserThemeDeleteResult>;
	reload(): Promise<void>;
	save(themeId: string, source: string): Promise<IUserThemeSaveResult>;
	saveAs(source: string): Promise<IUserThemeSaveResult>;
}

export const IUserThemeService = createServiceIdentifier<IUserThemeService>('userThemeService');

/** Browser-host fallback used when the host cannot persist user theme files. */
export const UnavailableUserThemeService: IUserThemeService = Object.freeze({
	_serviceBrand: undefined,
	available: false,
	directory: undefined,
	issues: Object.freeze([]),
	sourceFor: () => undefined,
	getSource: () => undefined,
	resolve: () => Promise.reject(new Error('User themes are not available in this host')),
	delete: () => Promise.reject(new Error('User themes are not available in this host')),
	reload: () => Promise.resolve(),
	save: () => Promise.reject(new Error('User themes are not available in this host')),
	saveAs: () => Promise.reject(new Error('User themes are not available in this host')),
});
