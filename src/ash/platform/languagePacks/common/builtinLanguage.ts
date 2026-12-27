import type { LanguagePackCatalog, LanguagePackCatalogSource, LanguagePackMetadata } from './languagePackContract.js';

async function readCatalog(url: URL): Promise<LanguagePackCatalog> {
	// Node's fetch cannot read file URLs. Sandboxed renderers only use the browser loader.
	const { process } = globalThis as typeof globalThis & {
		process?: { getBuiltinModule?(name: 'fs'): { promises: { readFile(path: URL, encoding: 'utf8'): Promise<string>; }; }; };
	};
	const fs = url.protocol === 'file:' ? process?.getBuiltinModule?.('fs') : undefined;
	if (fs) return JSON.parse(await fs.promises.readFile(url, 'utf8'));
	const response = await fetch(url);
	if (!response.ok) throw new Error('Failed to load display language: ' + response.status);
	return await response.json() as LanguagePackCatalog;
}

export function builtinLanguage(metadata: LanguagePackMetadata, url: URL): LanguagePackCatalogSource {
	let pending: Promise<LanguagePackCatalog> | undefined;
	let cached: WeakRef<LanguagePackCatalog> | undefined;
	return {
		...metadata,
		load() {
			const catalog = cached?.deref();
			if (catalog) return Promise.resolve(catalog);
			// Share concurrent reads, but never keep a settled promise holding an inactive language.
			return pending ??= readCatalog(url).then(value => {
				if (value.locale !== metadata.locale || !value.bundles) throw new Error('Invalid display language: ' + metadata.locale);
				cached = new WeakRef(value);
				return value;
			}).finally(() => { pending = undefined; });
		},
	};
}
