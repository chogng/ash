import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { readBuiltinLanguages } from '../resources/languagePacks.ts';

/** Runs on the extracted distribution before signing; the installed Electron and ICU data stay intact. */
export async function pruneElectronLocales({ buildPath, platform }: { readonly buildPath: string; readonly platform: string; }): Promise<void> {
	const locales = new Set((await readBuiltinLanguages()).map(({ locale }) => locale === 'en' ? 'en-US' : locale));
	if (platform !== 'darwin' && platform !== 'win32') { throw new Error(`Unsupported locale packaging platform: ${platform}`); }
	const mac = platform === 'darwin';
	const directory = mac
		? join(buildPath, 'Electron.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources')
		: join(buildPath, 'locales');
	// Require every selected base resource before removing anything, including English fallback.
	for (const locale of locales) {
		const file = mac ? join(directory, `${locale === 'en-US' ? 'en' : locale.replaceAll('-', '_')}.lproj/locale.pak`) : join(directory, `${locale}.pak`);
		if (!(await lstat(file)).isFile()) { throw new Error(`Missing packaged locale: ${locale}`); }
	}
	for (const entry of await readdir(directory, { withFileTypes: true })) {
		if (mac ? !entry.isDirectory() || !entry.name.endsWith('.lproj') : !entry.isFile() || !entry.name.endsWith('.pak')) { continue; }
		if (mac) {
			const pak = await lstat(join(directory, entry.name, 'locale.pak')).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
			// Base.lproj and other shared bundle assets are not Chromium language packs.
			if (!pak?.isFile()) { continue; }
		}
		const base = entry.name.replace(mac ? /\.lproj$/u : /\.pak$/u, '').replace(/_(?:FEMININE|MASCULINE|NEUTER)$/u, '').replaceAll('_', '-');
		if (!locales.has(base === 'en' ? 'en-US' : base)) { await rm(join(directory, entry.name), { recursive: mac }); }
	}
}
