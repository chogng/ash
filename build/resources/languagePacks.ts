import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { LanguagePackMetadata } from '../../src/ash/platform/languagePacks/common/languagePackContract.ts';

/** Only product languages ship with the application and its Electron locales. */
export async function readBuiltinLanguages(): Promise<readonly LanguagePackMetadata[]> {
	const languages: unknown = JSON.parse(await readFile(resolve(import.meta.dirname, '../../localization/languages.json'), 'utf8'));
	if (!Array.isArray(languages) || languages[0]?.locale !== 'en') {
		throw new Error('Built-in languages must start with the English fallback');
	}
	const locales = new Set<string>();
	for (const language of languages) {
		if (typeof language?.locale !== 'string' || !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u.test(language.locale)
			|| typeof language.languageName !== 'string' || !language.languageName.trim()
			|| typeof language.localizedLanguageName !== 'string' || !language.localizedLanguageName.trim()
			|| locales.has(language.locale.toLowerCase())) {
			throw new Error('Invalid or duplicate built-in language');
		}
		locales.add(language.locale.toLowerCase());
	}
	return languages;
}
