import { isAbsolute, relative, resolve } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import type { Plugin } from 'vite';
import { browserExtensionRoots, browserExtensionWatchFiles, prepareBuiltinExtensions } from '../../builtin/extensions.ts';
import { isNativeExtensionSource, languageSourceFilter } from '../sourceLayout.ts';
import { watchRebuild } from '../../lib/watchRebuild.ts';
import { createLocalizationWatchFilter, generateLocalization, isLocalizationInput, localizationWatchRoots } from '../../resources/localization.ts';

/** Publishes package snapshots before compilation and reloads after an extension source changes. */
export function browserExtensionsPlugin(): Plugin {
	let stopWatching: (() => Promise<void>) | undefined;
	let development = false;
	let localizationFilter: Awaited<ReturnType<typeof createLocalizationWatchFilter>> | undefined;
	return {
		name: 'ash-browser-extensions',
		async config(_config, environment) {
			development = environment.command === 'serve';
			const locations: Record<string, string> = Object.create(null);
			if (development) {
				// Preflight resources while Vite still serves the previous configuration.
				// A failed buildStart would run after that server has already closed.
				localizationFilter = await createLocalizationWatchFilter();
				await prepareBuiltinExtensions();
				for (const entry of await readdir(browserExtensionRoots[0], { withFileTypes: true })) {
					if (!entry.isDirectory()) {
						continue;
					}
					const directory = resolve(browserExtensionRoots[0], entry.name);
					const source = await readFile(resolve(directory, 'package.json'), 'utf8').catch(error => {
						if (error.code === 'ENOENT') {
							return undefined;
						}
						throw error;
					});
					if (source === undefined) {
						continue;
					}
					const manifest = JSON.parse(source);
					if (!Array.isArray(manifest.contributes?.themes) || manifest.contributes.themes.length === 0) {
						continue;
					}
					const id = `${manifest.publisher}.${manifest.name}`;
					if (!/^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/iu.test(id) || Object.hasOwn(locations, id)) {
						throw new TypeError(`Invalid development theme extension identity: ${id}`);
					}
					locations[id] = pathToFileURL(directory).href;
				}
			}
			// Editing uses the checkout; execution keeps its immutable package identity.
			return { define: { 'import.meta.env.ASH_BUILTIN_THEME_SOURCES': JSON.stringify(locations) } };
		},
		async buildStart() {
			if (!development) {
				await generateLocalization();
				await prepareBuiltinExtensions();
			}
		},
		async closeBundle() {
			await stopWatching?.();
		},
		async configureServer(server) {
			const dependencies = new Set<string>();
			// Web and UI-only sessions have no independent language publisher.
			const languagePublisher = process.env.ASH_DEV_APP_SERVER_RELOAD === '1' && process.env.ASH_WEB_APP_SERVER !== '1';
			let isLanguageSource = languageSourceFilter(browserExtensionRoots[0]);
			const updateWatchFiles = async () => {
				const files = await browserExtensionWatchFiles();
				dependencies.clear();
				for (const file of files) { dependencies.add(resolve(file)); }
				server.watcher.add(files);
			};
			await updateWatchFiles();
			server.watcher.add([...browserExtensionRoots, ...localizationWatchRoots]);
			const shouldPrepareLocalization = localizationFilter ?? await createLocalizationWatchFilter();
			const isBackendSource = (path: string) => {
				const file = 'extensions/' + relative(browserExtensionRoots[0], path).replaceAll('\\', '/');
				return isNativeExtensionSource(file) || (languagePublisher && isLanguageSource(file));
			};
			const isExtensionInput = (path: string) => dependencies.has(resolve(path)) || browserExtensionRoots.some(root => {
				const inside = relative(root, path);
				return !isAbsolute(inside) && inside !== '..' && !inside.startsWith('..\\') && !inside.startsWith('../')
					&& !inside.split(/[\\/]/).some(part => part.startsWith('.') || ['node_modules', 'test', 'target'].includes(part));
			});
			let localizationPublished = false;
			stopWatching = watchRebuild(server, path => !isBackendSource(path) && (isLocalizationInput(path) || isExtensionInput(path)), async paths => {
				localizationPublished = await shouldPrepareLocalization(paths, generateLocalization) || localizationPublished;
				if (!localizationPublished && ![...paths].some(isExtensionInput)) return false;
				const extensions = await prepareBuiltinExtensions();
				isLanguageSource = languageSourceFilter(browserExtensionRoots[0]);
				await updateWatchFiles();
				const changed = localizationPublished || extensions;
				localizationPublished = false;
				return changed;
			});
		},
	};
}
