import ts from 'typescript';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, writeFile, lstat, realpath } from 'node:fs/promises';
import { basename, delimiter, dirname, isAbsolute, relative, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { build as bundleNode } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { fingerprintPaths, PreparedInputs, readJsonCache, writeJsonCache } from '../lib/preparedInputs.ts';
import { compileExtensionWebviews } from './extensionWebviews.ts';
import { readBuiltinFormatPackage, readExtensionUiTargets } from './extensionManifest.ts';

const root = resolve(import.meta.dirname, '../..');
export const browserExtensionRoots = [resolve(root, 'extensions'), ...String(process.env.ASH_WEB_EXTENSION_PATHS ?? '').split(delimiter).filter(Boolean).map(path => resolve(path))];

const prepared = new PreparedInputs(resolve(root, '.build/browser-extension-inputs.json'));
const declarationIndexPath = resolve(root, '.build/builtin/extensionDeclarations.json');
const agentHomeEffectsPath = resolve(root, '.build/builtin/agentHomeEffects.ts');
const agentEditorsPath = resolve(root, '.build/builtin/agentEditors.ts');
const agentEditorMetadataPath = resolve(root, '.build/builtin/agentEditorMetadata.ts');
const manifestMessagesPath = /^package\.nls(?:\.[a-z0-9-]+)?\.json$/iu;
// Vite sets NODE_ENV during its first build; cache hits must use that same default.
const buildEnvironment = process.env.NODE_ENV ?? 'production';
const toolchainFiles = [
	'build/builtin/extensions.ts', 'build/builtin/extensionWebviews.ts', 'build/builtin/extensionManifest.ts', 'build/lib/preparedInputs.ts', 'pnpm-lock.yaml', 'package.json', 'build/package.json',
	'sdk/typescript/index.js',
	'tsconfig.json', 'tsconfig.base.json', 'extensions/tsconfig.json', 'extensions/tsconfig.base.json',
	'.env', '.env.local', '.env.production', '.env.production.local',
].map(path => resolve(root, path));
const environment = JSON.stringify([buildEnvironment, process.versions.node, Object.entries(process.env).filter(([key]) => key.startsWith('VITE_')).sort(([a], [b]) => a.localeCompare(b))]);

function preparedReferences(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && /^[a-f0-9]{64}(?:-[a-f0-9]{32})?$/u.test(entry)) : [];
}

/** Vite also watches imported modules outside package roots (runtime bridges and shared sources). */
export async function browserExtensionWatchFiles(): Promise<string[]> {
	const dependencyFiles = new Set<string>(toolchainFiles);
	for (const entry of await readdir(resolve(root, '.build/browser-extensions')).catch(error => { if (error.code === 'ENOENT') return []; throw error; })) {
		if (!entry.endsWith('.json')) continue;
		const cached = await readJsonCache(resolve(root, '.build/browser-extensions', entry));
		const bundle = cached?.bundle as { files?: unknown; } | undefined;
		if (Array.isArray(bundle?.files) && bundle.files.every(file => typeof file === 'string')) {
			for (const file of bundle.files) dependencyFiles.add(file);
		}
	}
	return [...dependencyFiles];
}

async function extensionOutputFingerprint(): Promise<string> {
	const publication = await readJsonCache(resolve(root, '.build/builtin/current.json'));
	const packages = [...preparedReferences(publication?.builtIn), ...preparedReferences(publication?.user)];
	return fingerprintPaths([
		resolve(root, '.build/builtin/fixture.json'),
		declarationIndexPath,
		agentHomeEffectsPath,
		agentEditorsPath,
		agentEditorMetadataPath,
		resolve(root, '.build/builtin/current.json'),
		...packages.filter(value => /^[a-f0-9]{64}(?:-[a-f0-9]{32})?$/u.test(value)).map(value => resolve(root, '.build/builtin/packages', value)),
		resolve(root, '.build/browser-extensions'), ...await browserExtensionWatchFiles(),
	]);
}

async function extensionFingerprint(): Promise<string> {
	return await fingerprintPaths([
		...browserExtensionRoots,
		...toolchainFiles,
		...await browserExtensionWatchFiles(),
	], (path, directory) => !directory || !['node_modules', 'test', 'target', '.git'].includes(path.split(/[\\/]/).at(-1)!))
		+ JSON.stringify(browserExtensionRoots) + environment;
}

export function prepareBuiltinExtensions(): Promise<boolean> {
	return prepared.prepare(extensionFingerprint, extensionOutputFingerprint, preparePackages);
}

async function preparePackages(): Promise<boolean> {
	const toolchain = await fingerprintPaths(toolchainFiles);
	const packages: string[] = [];
	const rustPackages = new Set<string>();
	const formatPackages = new Set<string>();
	for (const entry of (await readdir(browserExtensionRoots[0], { withFileTypes: true })).filter(entry => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
		const packageRoot = resolve(browserExtensionRoots[0], entry.name);
		const files = await readdir(packageRoot);
		// Removing a workspace package can leave its ignored dependency directory behind.
		if (files.length === 1 && files[0] === 'node_modules' && (await lstat(resolve(packageRoot, 'node_modules'))).isDirectory()) { continue; }
		// Product capability processes have independent packages and no browser manifest.
		if (!files.includes('package.json') && (files.includes('Cargo.toml') || files.includes('runtime.json'))) { continue; }
		// Installed editor clients publish their own package; they are absent from the product catalog.
		if (files.includes('package.json')) {
			const manifestPath = resolve(packageRoot, 'package.json');
			if ((await stat(manifestPath)).size > 4 * 1024 * 1024) throw new RangeError('Browser extension manifest exceeds its byte limit');
			const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
			if (readBuiltinFormatPackage(packageRoot, manifest)) formatPackages.add(packageRoot);
			if (manifest.ashDistribution !== undefined && manifest.ashDistribution !== 'marketplace') { throw new TypeError('Invalid extension distribution'); }
			if (manifest.ashRuntime?.client || manifest.ashDistribution === 'marketplace') continue;
		}
		// Remote SSH predates the ashRuntime manifest declaration.
		if (files.includes('Cargo.toml')) rustPackages.add(packageRoot);
		packages.push(packageRoot);
	}
	const builtInCount = packages.length;
	packages.push(...browserExtensionRoots.slice(1));
	if (packages.length > 4096) { throw new RangeError('Too many browser extension packages'); }
	let snapshotBytes = 0;
	const extensions = [];
	const declarations: Record<string, BuiltinExtensionDeclaration> = Object.create(null);
	const agentEditors: string[] = [];
	const homeEffectMounts: { name: string; key: string; }[] = [];
	const writableProjectFileExtensions = new Set<string>();
	const bundledResources: Record<string, Record<string, string>> = {};
	const packageNames: Record<string, string> = Object.create(null);
	for (const [index, packageRoot] of packages.entries()) {
		if ((await stat(resolve(packageRoot, 'package.json'))).size > 4 * 1024 * 1024) { throw new RangeError('Browser extension manifest exceeds its byte limit'); }
		const manifestJson = await readFile(resolve(packageRoot, 'package.json'), 'utf8');
		const manifest = JSON.parse(manifestJson);
		readExtensionUiTargets(manifest.ashUiTargets);
		const id = `${manifest.publisher}.${manifest.name}`;
		const mods = manifest.contributes?.mods;
		const homeEffect = Array.isArray(mods) && mods.some(mod => mod?.homeEffect !== undefined);
		if (homeEffect && (index >= builtInCount || typeof manifest.browser !== 'string' || manifest.main || manifest.ashRuntime
			|| manifest.ashUiTargets?.length !== 1 || manifest.ashUiTargets[0] !== 'agents'
			|| Object.keys(manifest.contributes).length !== 1 || mods.length !== 1
			|| Object.keys(mods[0]).some(key => !['id', 'apiVersion', 'homeEffect'].includes(key)))) {
			throw new TypeError(`Expected a standalone built-in home effect: ${id}`);
		}
		// Only source packages in this checkout can contribute code to the trusted
		// renderer. Never interpret a runtime manifest as a module path.
		if (homeEffect && (await readdir(packageRoot)).includes('mount')) {
			const name = basename(packageRoot);
			if (manifest.publisher !== 'ash' || manifest.name !== name || !/^[a-z][a-z0-9-]*$/u.test(name)
				|| !(await lstat(resolve(packageRoot, 'mount'))).isDirectory()
				|| !(await lstat(resolve(packageRoot, 'mount/index.ts'))).isFile()) {
				throw new TypeError(`Invalid built-in home effect mount: ${id}`);
			}
			homeEffectMounts.push({ name, key: JSON.stringify([id, mods[0].id]) });
		}
		if (index >= builtInCount && manifest.ashBuiltinFormats !== undefined) throw new TypeError('Only built-in packages can declare ashBuiltinFormats: ' + id);
		const formatPackage = index < builtInCount && formatPackages.has(packageRoot);
		if (manifest.ashBuiltinEditor !== undefined) {
			const name = basename(packageRoot);
			const editor = manifest.ashBuiltinEditor;
			if (index >= builtInCount || !editor || typeof editor !== 'object' || Array.isArray(editor) || manifest.publisher !== 'ash'
				|| manifest.name !== name || !/^[a-z][a-z0-9-]*$/u.test(name) || manifest.browser || manifest.ashRuntime
				|| manifest.ashUiTargets?.length !== 1 || manifest.ashUiTargets[0] !== 'agents'
				|| !Array.isArray(manifest.contributes?.customEditors) || !manifest.contributes.customEditors.length
				|| !(await lstat(resolve(packageRoot, 'browser'))).isDirectory()
				|| !(await lstat(resolve(packageRoot, 'browser/editor.ts'))).isFile()) {
				throw new TypeError(`Invalid built-in editor package: ${id}`);
			}
			// A preview selector alone never grants permission to replace a project copy.
			const writable = editor.writableProjectFileExtensions ?? [];
			if (!Array.isArray(writable)) throw new TypeError(`Invalid writable project file extensions: ${id}`);
			for (const extension of writable) {
				if (typeof extension !== 'string' || !/^\.[a-z0-9]+$/u.test(extension)
					|| !manifest.contributes.customEditors.some((item: { selector?: { filenamePattern?: string; }[]; }) =>
						item.selector?.some(selector => selector.filenamePattern === '*' + extension))) {
					throw new TypeError(`Invalid writable project file extension: ${id}`);
				}
				writableProjectFileExtensions.add(extension);
			}
			agentEditors.push(name);
		}
		// Language pack extensions are distributed independently of the product.
		if (index < builtInCount && manifest.engines?.ash && manifest.contributes?.localizations) { continue; }
		packageNames[id] = basename(packageRoot);
		if (Object.hasOwn(bundledResources, id)) { throw new Error(`Duplicate browser extension: ${id}`); }
		const rustPackage = manifest.ashRuntime?.kind === 'rust' || rustPackages.has(packageRoot);
		const packageResources: Record<string, string> = Object.create(null);
		let packageBytes = 0;
		let fileCount = 0;
		async function readPackageFile(path: string): Promise<Buffer> {
			const size = (await stat(path)).size;
			if (++fileCount > 4096 || size > 16 * 1024 * 1024 || packageBytes + size > 64 * 1024 * 1024 || snapshotBytes + size > 256 * 1024 * 1024) { throw new RangeError(`Browser extension '${id}' exceeds its resource budget`); }
			const bytes = await readFile(path);
			if (bytes.byteLength !== size) { throw new Error(`Browser extension '${id}' changed while packaging`); }
			packageBytes += size;
			snapshotBytes += size;
			return bytes;
		}
		// The source tree also builds marketplace releases. Their scripts and npm
		// dependencies must never enter the built-in syntax package.
		const nodeServers: { marketplacePackage?: string; entrypoint?: string; }[] = manifest.ashLanguageServers?.version === 2 ? manifest.ashLanguageServers.servers : [];
		const marketplaceEntries = new Set(nodeServers.filter(server => server.marketplacePackage).map(server => server.entrypoint));
		async function collect(resourceDirectory: string): Promise<void> {
			for (const entry of (await readdir(resourceDirectory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
				if (entry.name.startsWith('.') || ['node_modules', 'test'].includes(entry.name)) { continue; }
				if (homeEffect && resourceDirectory === packageRoot && entry.name === 'mount') continue;
				if ((manifest.ashBuiltinEditor || formatPackage) && resourceDirectory === packageRoot && entry.name === 'browser') continue;
				if (formatPackage && resourceDirectory === packageRoot && entry.name === 'common') continue;
				if (rustPackage && entry.isFile() && entry.name.endsWith('.ts')) { continue; }
				if (rustPackage && ['src', 'tests', 'browser', 'common', 'Cargo.toml', 'Cargo.lock', 'build.rs', 'BUILD.bazel'].includes(entry.name)) { continue; }
				// The native package builder ships this catalog separately from browser resources.
				if (id === 'ash.github' && resourceDirectory === resolve(packageRoot, 'agent') && entry.name === 'tools.yaml') continue;
				const path = resolve(resourceDirectory, entry.name);
				if (marketplaceEntries.has(relative(packageRoot, path).replaceAll('\\', '/'))) { continue; }
				if (entry.isDirectory()) {
					// Rust source projects are build inputs; generated sibling WASM remains a resource.
					if ((await readdir(path)).includes('Cargo.toml')) { continue; }
					await collect(path);
				}
				else if (entry.isFile()) { packageResources[relative(packageRoot, path).replaceAll('\\', '/')] = (await readPackageFile(path)).toString('base64'); }
			}
		}
		await collect(packageRoot);
		const bundledServers = nodeServers.filter(server => !server.marketplacePackage);
		if (bundledServers.length) {
			const bundled = await bundleLanguageServers(packageRoot, bundledServers);
			await writeJsonCache(resolve(root, '.build/browser-extensions', digest(packageRoot).slice(7) + '-servers.json'), { bundle: { files: bundled.files } });
			for (const [path, bytes] of Object.entries(bundled.resources)) {
				if (!Object.hasOwn(packageResources, path) && ++fileCount > 4096) throw new RangeError('Bundled language server exceeds its file budget');
				const difference = bytes.length - Buffer.from(packageResources[path] ?? '', 'base64').length;
				if (bytes.length > 16 * 1024 * 1024 || packageBytes + difference > 64 * 1024 * 1024 || snapshotBytes + difference > 256 * 1024 * 1024) throw new RangeError('Bundled language server exceeds its resource budget');
				packageBytes += difference;
				snapshotBytes += difference;
				packageResources[path] = bytes.toString('base64');
			}
		}
		if (manifest.ashRuntime?.kind === 'rust') {
			const views = await compileExtensionWebviews(packageRoot, manifest.ashRuntime.webviews);
			if (views.files.length) await writeJsonCache(resolve(root, '.build/browser-extensions', digest(packageRoot).slice(7) + '-views.json'), { bundle: { files: views.files } });
			for (const [path, content] of Object.entries(views.resources)) {
				const bytes = Buffer.from(content);
				const difference = bytes.length - Buffer.from(packageResources[path] ?? '', 'base64').length;
				if (bytes.length > 16 * 1024 * 1024 || packageBytes + difference > 64 * 1024 * 1024 || snapshotBytes + difference > 256 * 1024 * 1024) throw new RangeError('Extension webview exceeds its resource budget');
				packageBytes += difference;
				snapshotBytes += difference;
				packageResources[path] = bytes.toString('base64');
			}
		}
		if (typeof manifest.browser === 'string') {
			// Each Worker imports one immutable module. Package dependencies stay inside that module.
			const entry = manifest.browser.replace(/^\.\//, '');
			const compiledSources = new Set<string>();
			const dependencies = new Map<string, string>();
			const cachePath = resolve(root, '.build/browser-extensions', digest(packageRoot).slice(7) + '.json');
			const input = digest(JSON.stringify([packageResources, toolchain, environment]));
			const cached = await readJsonCache(cachePath);
			const bundle = cached?.bundle as { module?: unknown; sources?: unknown; files?: unknown; } | undefined;
			let module: Buffer;
			if (
				cached?.input === input &&
				bundle &&
				typeof bundle.module === 'string' &&
				Array.isArray(bundle.sources) &&
				bundle.sources.every(source => typeof source === 'string') &&
				Array.isArray(bundle.files) &&
				bundle.files.every(file => typeof file === 'string') &&
				cached.digest === digest(JSON.stringify(bundle)) &&
				cached.dependencies === (await fingerprintPaths(bundle.files))
			) {
				module = Buffer.from(bundle.module, 'base64');
				for (const source of bundle.sources) { compiledSources.add(source); }
			} else {
				const physicalPackageRoot = await realpath(packageRoot);
				const withinPackage = (path: string, base = packageRoot): boolean => {
					const location = relative(base, resolve(path)).replaceAll('\\', '/');
					return location !== '..' && !location.startsWith('../') && !isAbsolute(location);
				};
				const assertPhysicalSource = async (path: string): Promise<void> => {
					if (!withinPackage(await realpath(path.split('?')[0]), physicalPackageRoot)) throw new Error(`Extension import escapes its package through a symbolic link: ${path}`);
				};
				const entryPath = resolve(packageRoot, entry);
				if (!withinPackage(entryPath)) throw new Error(`Extension entry escapes its package: ${entry}`);
				await assertPhysicalSource(entryPath);
				const assertDependency = (source: string, importer: string): void => {
					if (source === '@ash/sdk') return;
					if (source.startsWith('.') || isAbsolute(source)) {
						if (!withinPackage(resolve(dirname(importer.split('?')[0]), source.split('?')[0]))) throw new Error(`Extension import escapes its package: ${source}`);
					} else if (!Object.keys(manifest.dependencies ?? {}).some(name => source === name || source.startsWith(name + '/'))) {
						throw new Error(`Extension import requires a declared dependency or @ash/sdk: ${source}`);
					}
				};
				const sourcePlugin: import('vite').Plugin = {
					name: 'ash-extension-sources',
					enforce: 'pre',
					async resolveId(source, importer) {
						if (!importer || !withinPackage(importer.split('?')[0])) return;
						assertDependency(source, importer);
						if (source.startsWith('.') || isAbsolute(source)) {
							const resolved = await this.resolve(source, importer, { skipSelf: true });
							if (resolved && !resolved.external && isAbsolute(resolved.id)) await assertPhysicalSource(resolved.id);
							return resolved;
						}
					},
					async load(id) {
						const path = id.split('?')[0];
						if (isAbsolute(path) && !dependencies.has(path)) { dependencies.set(path, await fingerprintPaths([path])); }
					},
					async transform(_code: string, id: string) {
						const path = id.split('?')[0];
						if (isAbsolute(path) && !dependencies.has(path)) { dependencies.set(path, await fingerprintPaths([path])); }
						const resource = relative(packageRoot, path).replaceAll('\\', '/');
						if (withinPackage(path) && /\.[cm]?[jt]sx?$/.test(path)) {
							// Type-only imports are erased before Vite resolution, but remain part of the SDK boundary.
							const source = ts.createSourceFile(path, _code, ts.ScriptTarget.Latest, true);
							const imports = new Set<string>();
							const visit = (node: ts.Node): void => {
								if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) imports.add(node.moduleSpecifier.text);
								if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) imports.add(node.argument.literal.text);
								ts.forEachChild(node, visit);
							};
							visit(source);
							for (const dependency of imports) {
								assertDependency(dependency, path);
								// Resolve erased type imports too; otherwise a package-local symlink
								// could hide a dependency on the host's private declarations.
								if (dependency.startsWith('.') || isAbsolute(dependency)) {
									const resolved = await this.resolve(dependency, path, { skipSelf: true });
									if (resolved && !resolved.external && isAbsolute(resolved.id)) await assertPhysicalSource(resolved.id);
								}
							}
							compiledSources.add(resource);
						}
					}
				};
				const result = await build({
					configFile: false,
					logLevel: 'error',
					plugins: [sourcePlugin, {
						name: 'ash-extension-webview',
						// Bind the SDK before Vite resolves an author's installed SDK package.
						enforce: 'pre',
						async resolveId(source, importer) {
							if (source === '@ash/sdk') {
								if (homeEffect) throw new TypeError('Home effects can only import SDK types');
								return '\0ash-public-api';
							}
							if (source === '\0ash-api-bridge') return source;
							if (source === resolve(packageRoot, '__ash_browser_entry__.js')) return '\0ash-browser-entry';
							if (!source.endsWith('?webview')) return;
							const resolved = await this.resolve(source.slice(0, -8), importer);
							if (!resolved) throw new Error(`Cannot resolve extension webview: ${source}`);
							return resolved.id + '?webview';
						},
						async load(id) {
							const facade = JSON.stringify(resolve(root, 'resources/extension-host/ash.js'));
							if (id === '\0ash-public-api') {
								// The published entry owns the export inventory; reading its inert module
								// here cannot grant product authority or invoke the host-only methods.
								const names = Object.keys(await import(pathToFileURL(resolve(root, 'sdk/typescript/index.js')).href));
								return `import { bridge } from '\0ash-api-bridge'; const api = bridge.api; ${names.map(name => `export const ${name} = api.${name};`).join(' ')}`;
							}
							if (id === '\0ash-api-bridge') {
								return `import { createApi } from ${facade}; export const bridge = createApi(globalThis.__ashConfiguration, globalThis.__ashInitialization);`;
							}
							if (id === '\0ash-browser-entry') {
								if (homeEffect) return `export { createHomeEffect } from ${JSON.stringify(entryPath)};`;
								return `import { __runtime } from ${JSON.stringify(resolve(root, 'resources/extension-host/host.mjs'))}; import { bridge } from '\0ash-api-bridge'; import * as extension from ${JSON.stringify(resolve(packageRoot, entry))}; export async function activate() { __runtime.onRegistrationsChanged(snapshot => globalThis.__ashRegistrationsChanged(JSON.parse(snapshot)), true); const context = __runtime.beginActivation(globalThis.__ashConfiguration.extensionId); await bridge.activate(context, extension.activate, extension, ['command', 'languageProvider', 'customTextEditor', 'imageEditor', 'mod']); return JSON.parse(__runtime.sealActivation()); } export const invoke = (id, payload, requestId, operation) => __runtime.invoke(id, JSON.stringify(payload), requestId, operation).then(JSON.parse); export const cancel = id => __runtime.cancel(id); export const deactivate = () => __runtime.deactivate(() => { bridge.deactivate(); return extension.deactivate?.(); });`;
							}
							if (!id.endsWith('?webview')) return;
							const webview = await build({
								configFile: false, logLevel: 'error',
								plugins: [sourcePlugin],
								build: {
									write: false, minify: true, assetsInlineLimit: Infinity,
									lib: { entry: id.slice(0, -8), formats: ['iife'], name: 'AshExtensionWebview' },
								},
							});
							const outputs = Array.isArray(webview) ? webview.flatMap(output => output.output) : 'output' in webview ? webview.output : [];
							const script = outputs.filter(output => output.type === 'chunk').map(output => output.code).join('\n');
							const style = outputs.flatMap(output => output.type === 'asset' && output.fileName.endsWith('.css') ? [String(output.source)] : []).join('\n');
							// Library assets stay in the Worker package; editor messages retain their existing JSON limit.
							const payload = gzipSync(JSON.stringify({ script, style })).toString('base64');
							return `export default ${JSON.stringify(payload)}`;
						},
					}],
					// Browser language libraries operate on URI paths without a Node runtime.
					resolve: {
						alias: {
							'node:path': createRequire(import.meta.url).resolve('path-browserify'),
							path: createRequire(import.meta.url).resolve('path-browserify'),
						},
					},
					build: { write: false, minify: false, target: 'es2015', lib: { entry: resolve(packageRoot, '__ash_browser_entry__.js'), formats: ['es'], fileName: 'extension' } },
				});
				const outputs = Array.isArray(result) ? result.flatMap(output => output.output) : 'output' in result ? result.output : [];
				const chunks = outputs.filter(output => output.type === 'chunk');
				if (chunks.length !== 1) throw new Error(`Browser extension '${id}' must produce one ES module`);
				module = Buffer.from(chunks[0].code);
				const bundle = { module: module.toString('base64'), sources: [...compiledSources].sort(), files: [...dependencies.keys()].sort() };
				if (!(await Promise.all([...dependencies].map(async ([path, fingerprint]) => await fingerprintPaths([path]) === fingerprint))).every(Boolean)) {
					throw new Error(`Browser extension '${id}' changed while bundling; retry preparation`);
				}
				await writeJsonCache(cachePath, { input, bundle, digest: digest(JSON.stringify(bundle)), dependencies: await fingerprintPaths(bundle.files) });
			}
			// Keep uncompiled samples and assets; bundled module inputs no longer need separate resources.
			for (const source of compiledSources) {
				const size = Buffer.from(packageResources[source] ?? '', 'base64').byteLength;
				delete packageResources[source];
				packageBytes -= size;
				snapshotBytes -= size;
			}
			const previousSize = Buffer.from(packageResources[entry] ?? '', 'base64').byteLength;
			const difference = module.byteLength - previousSize;
			if (module.byteLength > 16 * 1024 * 1024 || packageBytes + difference > 64 * 1024 * 1024 || snapshotBytes + difference > 256 * 1024 * 1024) { throw new RangeError(`Browser extension '${id}' exceeds its resource budget`); }
			packageBytes += difference;
			snapshotBytes += difference;
			packageResources[entry] = module.toString('base64');
		}
		bundledResources[id] = packageResources;
		extensions.push({ id, name: manifest.name, publisher: manifest.publisher, version: manifest.version, displayName: manifest.name, sourceKind: index < builtInCount ? 'builtIn' : 'user', manifestJson, manifestSha256: digest(manifestJson), packageSha256: digest(JSON.stringify(packageResources)) });
		if (index < builtInCount) declarations[id] = indexDeclaration(manifest, packageResources);
	}
	// This JSON is a test fixture; product hosts discover and read the prepared directories in Rust.
	const fixtureChanged = await publish(resolve(root, '.build/builtin/fixture.json'), { catalog: { generation: 1, diagnostics: [], extensions }, resources: bundledResources });
	const declarationsChanged = await publish(declarationIndexPath, declarations);
	const mountsChanged = await publishText(agentHomeEffectsPath, [
		"import type { HomeEffectMount } from '../../sdk/builtin-mod/homeEffect.js';",
		...homeEffectMounts.map(({ name }, i) => `import { mountHomeEffect as mount${i} } from '../../extensions/${name}/mount/index.js';`),
		'export const agentHomeEffects = new Map<string, HomeEffectMount>([',
		...homeEffectMounts.map(({ key }, i) => `	[${JSON.stringify(key)}, mount${i}],`),
		']);',
		'',
	].join('\n'));
	const editorsChanged = await publishText(agentEditorsPath, [
		...agentEditors.map((name, index) => `import { contributionIds as editor${index} } from '../../extensions/${name}/browser/editor.js';`),
		`export const agentEditorContributionIds: readonly string[] = [${agentEditors.map((_, index) => `...editor${index}`).join(', ')}];`,
		'',
	].join('\n'));
	// Main and IDE consume data only. Neither should load an Agent Window renderer.
	const metadataChanged = await publishText(agentEditorMetadataPath, [
		`export const agentEditorIds: readonly string[] = ${JSON.stringify(agentEditors.map(name => 'ash.' + name))};`,
		`export const writableProjectFileExtensions: readonly string[] = ${JSON.stringify([...writableProjectFileExtensions].sort())};`,
		'',
	].join('\n'));
	const packagesChanged = await publishPackages(extensions, bundledResources, packageNames);
	return fixtureChanged || declarationsChanged || mountsChanged || editorsChanged || metadataChanged || packagesChanged;
}

interface BuiltinExtensionDeclaration {
	readonly packageSha256: string;
	readonly manifestSha256: string;
	readonly manifest: unknown;
	readonly messages: Readonly<Record<string, string>>;
}

function indexDeclaration(manifest: unknown, resources: Readonly<Record<string, string>>): BuiltinExtensionDeclaration {
	// Match the App Server's package_digest framing and UTF-8 path order. The
	// digest includes executable and other resources even though the index does not.
	const hash = createHash('sha256').update('ash-extension-package-v1\0');
	const length = Buffer.alloc(8);
	const decoder = new TextDecoder();
	const messages: Record<string, string> = Object.create(null);
	const files = Object.keys(resources).map(path => ({ path, encodedPath: Buffer.from(path) }));
	files.sort((a, b) => Buffer.compare(a.encodedPath, b.encodedPath));
	for (const { path, encodedPath } of files) {
		const bytes = Buffer.from(resources[path], 'base64');
		for (const value of [encodedPath, bytes]) {
			length.writeBigUInt64BE(BigInt(value.length));
			hash.update(length).update(value);
		}
		if (manifestMessagesPath.test(path)) messages[path] = decoder.decode(bytes);
	}
	return { packageSha256: 'sha256:' + hash.digest('hex'), manifestSha256: digest(JSON.stringify(manifest)), manifest, messages };
}

/** Ship Node servers and the runtime files they load dynamically in the same immutable package. */
export async function bundleLanguageServers(packageRoot: string, servers: unknown): Promise<{ resources: Record<string, Buffer>; files: string[]; }> {
	if (!Array.isArray(servers) || !servers.length || servers.length > 32) throw new TypeError('Invalid bundled language servers');
	const resources: Record<string, Buffer> = Object.create(null);
	const files = new Set<string>();
	const licensed = new Set<string>();
	const require = createRequire(resolve(packageRoot, 'package.json'));
	const safePath = (path: unknown): path is string => typeof path === 'string' && path.length <= 1024 && !/[\\:\0]/u.test(path) && path.split('/').every(part => part !== '' && part !== '.' && part !== '..');
	for (const server of servers) {
		if (server?.runtime !== 'node' || !safePath(server.entrypoint) || !/\.(?:cjs|mjs)$/u.test(server.entrypoint)) throw new TypeError('Invalid bundled language-server entrypoint');
		const result = await bundleNode({
			absWorkingDir: packageRoot, entryPoints: [server.entrypoint], outfile: server.entrypoint,
			bundle: true, write: false, platform: 'node', target: 'node22', format: server.entrypoint.endsWith('.mjs') ? 'esm' : 'cjs',
			metafile: true, legalComments: 'eof', mainFields: ['module', 'main'],
			...(server.entrypoint.endsWith('.mjs') ? { banner: { js: "import { createRequire as __ashCreateRequire } from 'node:module'; const require = __ashCreateRequire(import.meta.url);" } } : {}),
		});
		resources[server.entrypoint] = Buffer.from(result.outputFiles[0].contents);
		for (const input of Object.keys(result.metafile.inputs)) {
			const path = resolve(packageRoot, input);
			files.add(path);
			const normalized = path.replaceAll('\\', '/');
			const marker = normalized.lastIndexOf('/node_modules/');
			const local = relative(packageRoot, path);
			if (marker < 0 && (isAbsolute(local) || local === '..' || local.replaceAll('\\', '/').startsWith('../'))) throw new Error(`Language-server source escapes its package: ${input}`);
			if (marker < 0) continue;
			const name = /^(?:@[^/]+\/)?[^/]+/u.exec(normalized.slice(marker + '/node_modules/'.length))![0];
			const dependencyRoot = resolve(normalized.slice(0, marker), 'node_modules', name);
			if (licensed.has(dependencyRoot)) continue;
			licensed.add(dependencyRoot);
			for (const entry of await readdir(dependencyRoot, { withFileTypes: true })) {
				if (!entry.isFile() || !/^(?:licen[cs]e|notice|third.?party)/iu.test(entry.name)) continue;
				const license = resolve(dependencyRoot, entry.name);
				resources[`licenses/${name.replaceAll('/', '__')}/${entry.name}`] = await readFile(license);
				files.add(license);
			}
		}
		if (server.runtimePackages !== undefined && (!Array.isArray(server.runtimePackages) || server.runtimePackages.length > 16)) throw new TypeError('Invalid language-server runtime packages');
		for (const name of server.runtimePackages ?? []) {
			if (typeof name !== 'string' || name.length > 128 || name.includes('..') || !/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/u.test(name)) throw new TypeError('Invalid language-server runtime package');
			const dependencyRoot = dirname(require.resolve(`${name}/package.json`));
			async function copy(directory: string): Promise<void> {
				for (const entry of await readdir(directory, { withFileTypes: true })) {
					if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
					const path = resolve(directory, entry.name);
					if (entry.isDirectory()) await copy(path);
					else if (entry.isFile()) {
						resources[`node_modules/${name}/${relative(dependencyRoot, path).replaceAll('\\', '/')}`] = await readFile(path);
						files.add(path);
					} else throw new TypeError('Unsafe language-server runtime resource');
				}
			}
			await copy(dependencyRoot);
		}
	}
	return { resources, files: [...files] };
}

async function publishPackages(extensions: { id: string; sourceKind: string; }[], resources: Record<string, Record<string, string>>, packageNames: Record<string, string>): Promise<boolean> {
	const directory = resolve(root, '.build/builtin');
	const previous = await readJsonCache(resolve(directory, 'current.json'));
	const previousPackages = [...preparedReferences(previous?.builtIn), ...preparedReferences(previous?.user)];
	const publication = { schemaVersion: 1, builtIn: [] as string[], user: [] as string[], packageNames: Object.create(null) as Record<string, string> };
	for (const extension of extensions) {
		const files = resources[extension.id];
		const content = digest(JSON.stringify(files)).slice(7);
		let snapshot = previousPackages.find(value => value === content || value.startsWith(content + '-'));
		if (!snapshot || !await packageMatches(resolve(directory, 'packages', snapshot), files)) {
			snapshot = content + '-' + randomUUID().replaceAll('-', '');
			const destination = resolve(directory, 'packages', snapshot);
			await mkdir(destination, { recursive: true });
			for (const [path, encoded] of Object.entries(files)) {
				if (isAbsolute(path) || /[\\:\0]/u.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error(`Invalid prepared extension resource: ${path}`);
				const output = resolve(destination, path);
				await mkdir(dirname(output), { recursive: true });
				await writeFile(output, Buffer.from(encoded, 'base64'));
			}
		}
		publication[extension.sourceKind === 'builtIn' ? 'builtIn' : 'user'].push(snapshot);
		publication.packageNames[snapshot] = packageNames[extension.id];
	}
	// Each referenced directory is complete before the atomic publication. Old directories stay
	// immutable so a running host can retain its current generation until it observes this update.
	return publish(resolve(directory, 'current.json'), publication);
}

async function packageMatches(directory: string, files: Record<string, string>): Promise<boolean> {
	try {
		const paths: string[] = [];
		let entries = 0;
		async function visit(current: string): Promise<void> {
			if (++entries > 8192) throw new Error('Prepared package exceeds its entry budget');
			const metadata = await lstat(current);
			if (metadata.isDirectory()) {
				for (const entry of await readdir(current)) await visit(resolve(current, entry));
			} else if (metadata.isFile() && metadata.nlink === 1 && metadata.size <= 16 * 1024 * 1024) {
				paths.push(relative(directory, current).replaceAll('\\', '/'));
			} else { throw new Error('Prepared package contains an unsafe entry'); }
		}
		await visit(directory);
		if (paths.length !== Object.keys(files).length) return false;
		for (const path of paths) {
			if (!Object.hasOwn(files, path) || (await readFile(resolve(directory, path))).toString('base64') !== files[path]) return false;
		}
		return true;
	} catch { return false; }
}

const digest = (content: string): string => 'sha256:' + createHash('sha256').update(content).digest('hex');

async function publish(output: string, value: unknown): Promise<boolean> {
	return publishText(output, JSON.stringify(value) + '\n');
}

async function publishText(output: string, content: string): Promise<boolean> {
	await mkdir(dirname(output), { recursive: true });
	let previous: string | undefined;
	try { previous = await readFile(output, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; } }
	if (previous === content) { return false; }
	// Preparation and Vite can publish concurrently; readers must see a complete catalog.
	const temporary = output + '.' + randomUUID();
	await writeFile(temporary, content);
	await rename(temporary, output);
	return true;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
	await prepareBuiltinExtensions();
}
