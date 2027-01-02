import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, normalizePath, type Plugin, type UserConfig } from 'vite';
import { AshRendererDirectory } from '../../../src/ash/code/common/application.js';
import { codeSessionsProfile } from '../../../src/ash/code/common/codeSessionsProfile.js';
import { desktopBuildPath } from '../paths.ts';
import { buildMetricsPlugin } from './buildMetricsPlugin.ts';
import { desktopStartupTracePlugin } from './desktopStartupTracePlugin.ts';
import { desktopStartupChunks, rendererOutput } from './rendererOutput.ts';
import { rendererDependencyAliases } from './rendererDependencies.ts';
import { hotReloadPlugin } from './hotReloadPlugin.ts';
import { productIconsPlugin } from './productIconsPlugin.ts';
import { webAppServerVitePlugin } from './webAppServerPlugin.ts';
import { workbenchEntryPlugin } from './workbenchEntryPlugin.ts';
import { webUpdatePlugin } from './webUpdatePlugin.ts';
import { browserExtensionsPlugin } from './extensionsPlugin.ts';
import { CSSDevelopmentService } from '../../../src/ash/platform/cssDev/node/cssDevService.ts';

// The WebKit version on some phones lacks explicit resource management.
// Initialize it before the first computed Symbol.dispose key in each realm.
const resourceManagement = [
	'es.symbol.dispose', 'es.symbol.async-dispose', 'es.suppressed-error.constructor',
	'es.disposable-stack.constructor', 'es.async-disposable-stack.constructor',
].map(name => 'core-js/modules/' + name + '.js');

function webResourceManagement(): Plugin {
	return {
		name: 'ash-web-resource-management',
		enforce: 'pre',
		transform(source, id) {
			if (!id.endsWith('/ash/base/common/lifecycle.ts')) return;
			return resourceManagement.map(name => `import '${name}';`).join('\n') + '\n' + source;
		},
	};
}

export default defineConfig(({ mode, command }): UserConfig => {
	const desktopRoot = resolve(import.meta.dirname, '../../..');
	const repositoryRoot = desktopRoot;
	const webAppServerEnabled = process.env.ASH_WEB_APP_SERVER === '1';
	const webOnly = mode === 'web';
	// Desktop bundles also serve their Sessions page to paired phones.
	const servesBrowser = webOnly || command === 'build';
	const agentsWindow = process.env.ASH_DEV_AGENTS_WINDOW === '1';
	// Separate Web origins allow parallel IDE/Agents debugging; Desktop keeps its renderer port.
	const developmentPort = (webAppServerEnabled ? 5174 : 5173) + (webOnly && agentsWindow ? 2 : 0);
	const sourceRoot = resolve(desktopRoot, 'src/ash/code');
	const sessionsWebEntry = 'browser/sessions/sessions';
	const moduleUrl = (path: string): string => `/@fs/${normalizePath(resolve(repositoryRoot, 'src/ash', path))}`;
	// The host supplies the page and product identity; Sessions owns the embedded Web application.
	const sessionsWebHtml = `<!doctype html>
<html lang="en">
	<head>
		<meta charset="utf-8" />
		<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
		<link rel="apple-touch-icon" href="/ash-192.png" />
		<link rel="icon" href="/favicon.ico" type="image/x-icon" />
		<link rel="manifest" href="/manifest.json" />
		<title>Ash Sessions</title>
	</head>
	<body>
		<main id="app"></main>
		<script type="module">
			import { IndexedDBFileSystemProvider } from '${moduleUrl('platform/files/browser/indexedDBFileSystemProvider.ts')}';
			import { FileService } from '${moduleUrl('platform/files/common/fileService.ts')}';
			import { URI } from '${moduleUrl('base/common/uri.ts')}';
			import { Schemas } from '${moduleUrl('base/common/network.ts')}';
			import { migrateLegacyBrowserSettings } from '${moduleUrl('workbench/services/userData/browser/userDataInit.ts')}';
			import { BrowserLanguagePackStore } from '${moduleUrl('platform/languagePacks/browser/languagePackStore.ts')}';
			import { initializeBrowserLocalization } from '${moduleUrl('workbench/services/localization/browser/localizationBootstrap.ts')}';
			import { getNLSLanguage } from '${moduleUrl('nls.ts')}';
			import { showStartupError } from '${moduleUrl('workbench/browser/startupError.ts')}';
			import { readBrowserPartsSplash } from '${moduleUrl('workbench/contrib/splash/browser/splash.ts')}';
			import { isPhoneViewport } from '${moduleUrl('sessions/browser/layoutPolicy.ts')}';
			import { showSessionsSplash } from '${moduleUrl('sessions/browser/sessionsSplash.ts')}';
			const container = document.getElementById('app');
			try {
				const phone = isPhoneViewport(window.innerWidth, window.navigator);
				showSessionsSplash(document, readBrowserPartsSplash(window), phone);
				{
					using provider = await IndexedDBFileSystemProvider.create(window.indexedDB, Schemas.vscodeUserData);
					await migrateLegacyBrowserSettings(window.indexedDB, provider, URI.from({ scheme: Schemas.vscodeUserData, path: '/user/settings.json' }));
					using files = new FileService();
					using registration = files.registerProvider(Schemas.vscodeUserData, provider);
					await initializeBrowserLocalization(files, new BrowserLanguagePackStore());
				}
				document.documentElement.lang = getNLSLanguage();
				const { create } = await import('${moduleUrl('sessions/sessions.web.main.internal.ts')}');
				create(container, import.meta.env.ASH_SESSIONS_PROFILE, phone);
			} catch (error) {
				showStartupError(container, error);
			}
		</script>
	</body>
</html>`;
	const browserEntryPath = agentsWindow
		? `/${sessionsWebEntry}.html`
		: '/browser/workbench/workbench.html';
	const browserEntry = 'browser/workbench/workbench';
	const electronEntry = 'electron-browser/workbench/workbench';
	const browserInputs = {
		[browserEntry]: resolve(sourceRoot, `${browserEntry}.html`),
		[sessionsWebEntry]: resolve(sourceRoot, `${sessionsWebEntry}.html`),
		'browser/theme-preview/themePreview': resolve(sourceRoot, 'browser/theme-preview/themePreview.html'),
		'browser/theme-preview/sessionsThemePreview': resolve(sourceRoot, 'browser/theme-preview/sessionsThemePreview.html'),
	};
	const sessionsInputs = {
		'sessions/electron-browser/sessions': resolve(sourceRoot, 'sessions/electron-browser/sessions.html'),
	};
	const remoteRuntimeInstallInput = {
		'electron-browser/remote-runtime-install/remoteRuntimeInstall': resolve(sourceRoot, 'electron-browser/remote-runtime-install/remoteRuntimeInstall.html'),
	};
	const inputs = webOnly ? browserInputs : {
		...browserInputs,
		[electronEntry]: resolve(sourceRoot, `${electronEntry}.html`),
		...sessionsInputs,
		...remoteRuntimeInstallInput,
		'electron-browser/screenshot/screenshot': resolve(sourceRoot, 'electron-browser/screenshot/screenshot.html'),
	};

	return {
		base: './',
		// Module Workers can load language chunks without bundling every grammar at startup.
		worker: { format: 'es', plugins: () => servesBrowser ? [webResourceManagement()] : [] },
		root: sourceRoot,
		publicDir: resolve(repositoryRoot, 'resources/server'),
		define: {
			__ASH_WEB_APP_SERVER__: JSON.stringify(webAppServerEnabled || command === 'build' && !webOnly),
			'import.meta.env.ASH_SESSIONS_PROFILE': JSON.stringify(codeSessionsProfile),
		},
		plugins: [
			{ name: 'ash-browser-wasm', async buildStart() { const { prepareBrowserWasm } = await import('../../browserWasm.ts'); await prepareBrowserWasm(); } },
			...(servesBrowser ? [webResourceManagement()] : []),
			...(webOnly ? [webUpdatePlugin(webAppServerEnabled)] : [desktopStartupChunks()]),
			buildMetricsPlugin(),
			{
				name: 'ash-type-license',
				apply: 'build',
				generateBundle() {
					this.emitFile({
						type: 'asset',
						fileName: 'licenses/Ash-Type-System.txt',
						source: readFileSync(resolve(repositoryRoot, 'resources/fonts/OFL-LICENSE.txt')),
					});
				},
			} satisfies Plugin,
			hotReloadPlugin({ desktopRoot }),
			workbenchEntryPlugin(browserEntryPath, [{
				url: `/${sessionsWebEntry}.html`,
				inputFile: browserInputs[sessionsWebEntry],
				html: sessionsWebHtml,
			}, {
				url: '/browser/theme-preview/themePreview.html',
				inputFile: browserInputs['browser/theme-preview/themePreview'],
				sourceFile: resolve(repositoryRoot, 'src/ash/workbench/contrib/themeEditor/browser/themePreview.html'),
			}, {
				url: '/browser/theme-preview/sessionsThemePreview.html',
				inputFile: browserInputs['browser/theme-preview/sessionsThemePreview'],
				sourceFile: resolve(repositoryRoot, 'src/ash/sessions/contrib/themeEditor/browser/sessionsThemePreview.html'),
			}, ...(webOnly ? [] : [{
				url: '/sessions/electron-browser/sessions.html',
				sourceFile: resolve(sourceRoot, '../sessions/electron-browser/sessions.html'),
				inputFile: sessionsInputs['sessions/electron-browser/sessions'],
			}])], {
				sourceRoot: resolve(repositoryRoot, 'src'),
				service: new CSSDevelopmentService({ sourceRoot: resolve(repositoryRoot, 'src'), isBuilt: command === 'build' }),
			}),
			productIconsPlugin(),
			// Extension preparation publishes localization first and owns the shared resource watcher.
			browserExtensionsPlugin(),
			{
				name: 'ash-electron-file-html',
				apply: 'build',
				transformIndexHtml: {
					order: 'post',
					handler(html, context) {
						const file = context.filename.replaceAll('\\', '/');
						if (!file.includes('/electron-browser/') && !file.includes('/browser/theme-preview/')) return;
						// File-URL module preloads can prevent Linux Electron from loading its stylesheets.
						const page = html.replace(/<link rel="modulepreload"[^>]*>\s*/g, '');
						if (process.platform !== 'darwin' || !file.endsWith('/electron-browser/workbench/workbench.html')) return page;
						// Fetch the desktop entry during the splash and locale IPC. Its
						// registrations still run only after the catalog has been set.
						const desktop = Object.values(context.bundle ?? {}).find(chunk => chunk.type === 'chunk'
							&& chunk.facadeModuleId?.endsWith('/workbench/electron-browser/desktop.main.ts'));
						return desktop ? page.replace('</head>', `<link rel="modulepreload" href="../../${desktop.fileName}"></head>`) : page;
					},
				},
			},
			...(process.env.ASH_DESKTOP_STARTUP_TRACE === '1' ? [desktopStartupTracePlugin()] : []),
			...(webAppServerEnabled ? [webAppServerVitePlugin(browserEntryPath)] : []),
		],
		optimizeDeps: {
			// The dependency scanner parses source before Vite transforms parameter decorators.
			noDiscovery: true,
			// Explorer and the artifact workers import CommonJS dependencies.
			include: [...(webOnly ? resourceManagement : []), 'ignore', 'pptx-viewer-core', '@xterm/xterm', '@xterm/addon-fit', '@vscode/tree-sitter-wasm'],
		},
		resolve: { alias: rendererDependencyAliases },
		server: {
			host: '127.0.0.1',
			port: developmentPort,
			strictPort: true,
			// Ash owns runtime diagnostics. Vite's console forwarding can throw on HMR
			// disconnect and feed those failures back through the window error handler.
			forwardConsole: false,
			// Transform the product entry graphs while the host starts, before its first navigation.
			warmup: {
				clientFiles: Object.entries(inputs)
					.filter(([entry]) => !entry.startsWith('electron-browser/remote-runtime-install/'))
					.map(([entry, path]) => {
						// HTML warmup reads disk directly, bypassing the virtual product-page loader.
						if (entry === sessionsWebEntry) return resolve(repositoryRoot, 'src/ash/sessions/sessions.web.main.internal.ts');
						if (entry === 'browser/theme-preview/sessionsThemePreview') return resolve(repositoryRoot, 'src/ash/sessions/contrib/themeEditor/browser/themePreviewPage.ts');
						if (entry === 'browser/theme-preview/themePreview') return resolve(repositoryRoot, 'src/ash/workbench/contrib/themeEditor/browser/themePreviewPage.ts');
						if (entry === 'sessions/electron-browser/sessions') return resolve(repositoryRoot, 'src/ash/sessions/electron-browser/sessions.ts');
						return path;
					}),
			},
		},
		build: {
			outDir: desktopBuildPath(repositoryRoot, webOnly ? 'web' : 'renderer', AshRendererDirectory),
			emptyOutDir: true,
			// Vite retains CSS dependencies separately. For local Workbench imports
			// let Chromium follow the module graph without creating a link per file.
			modulePreload: webOnly ? undefined : {
				resolveDependencies: (file, dependencies, host) => host.hostType === 'js'
					&& /\/(?:desktop\.main|workbench\.contributions|workbench|webRendererApi|startupCommandPalette)-[^/]+\.js$/u.test(file) ? [] : dependencies,
			},
			rolldownOptions: {
				output: rendererOutput,
				input: inputs,
			},
		},
	};
});
