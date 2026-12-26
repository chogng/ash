import { builtinLanguagePackSources } from '../../../../../.build/desktop/localization/localizationCatalogLoader.js';
import { findBuiltinLanguage } from './languagePackCatalog.js';
import { validateLanguagePackCatalog, type LanguagePackCatalog, type LanguagePackCatalogSource } from './languagePackContract.js';

/** Main can load product resources locally. Only downloaded languages need a full IPC payload. */
export function languagePackActivation(catalog: LanguagePackCatalog): string | LanguagePackCatalog {
	return findBuiltinLanguage(builtinLanguagePackSources, catalog.locale)?.locale ?? catalog;
}

export function validateLanguagePackActivation(value: unknown): LanguagePackCatalogSource | LanguagePackCatalog {
	if (typeof value === 'string') {
		const builtin = findBuiltinLanguage(builtinLanguagePackSources, value);
		if (!builtin) throw new TypeError('Unknown built-in display language');
		return builtin;
	}
	const catalog = validateLanguagePackCatalog(value);
	if (findBuiltinLanguage(builtinLanguagePackSources, catalog.locale)) throw new TypeError('Built-in display languages require a locale ID');
	return catalog;
}
