import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, extname, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Plugin } from 'vite';
import { watchRebuild, type RebuildServer } from '../../lib/watchRebuild.ts';
import { pythonCommand } from '../../python.ts';
import { artworkDirectories } from '../../resources/icons/artwork.ts';

const execute = promisify(execFile);
const repository = resolve(import.meta.dirname, '../../..');
const skill = '.agents/skills/svg-icon-font';
const scripts = resolve(repository, skill, 'scripts');
const sourceInputs = ['font/sessions.json', 'agent-window/variable/sidebar/manifest.yaml', 'agent-window/variable/sidebar/preview.html'];
const compilerInputs = [
	`${skill}/requirements.txt`,
	'build/resources/icons/artwork.ts',
	'build/resources/icons/generate.ts',
	'build/resources/icons/generate-to-ts.ts',
	'build/lib/generatedTypeScript.ts',
	'build/format.ts',
	'pnpm-lock.yaml',
	'tsfmt.json',
	'.prettierrc.toml',
];
const fonts = ['lxicon.woff2', 'lxicon-variable.woff2'];
const media = 'src/ash/base/browser/ui/lxicons';
const library = 'src/ash/base/common/lxiconsLibrary.ts';

// A cold compiler cache after checkout does not imply stale fonts. Native SVG
// converters can emit slightly different outlines for the same artwork.
export async function canReuseCommittedIcons(root: string): Promise<boolean> {
	const outputs = ['resources/icons/manifest.json', 'resources/icons/font/manifest.json', library, ...fonts.map(name => `${media}/${name}`)];
	if (!outputs.every(path => existsSync(resolve(root, path)))) return false;
	try {
		const { stdout } = await execute('git', [
			'--no-optional-locks', 'status', '--porcelain', '--untracked-files=all', '--ignored=traditional', '--',
			...artworkDirectories.map(directory => `:(glob)resources/icons/${directory}/*.svg`),
			`:(glob)${skill}/scripts/*.py`, `:(exclude,glob)${skill}/scripts/test_*.py`,
			...sourceInputs.map(path => `resources/icons/${path}`), ...compilerInputs, ...outputs,
		], { cwd: root, windowsHide: true });
		return stdout.length === 0;
	} catch {
		// Source archives and environments without Git still use the compiler.
		return false;
	}
}

interface ProductIconsPluginOptions {
	readonly sourceDirectory?: string;
	readonly outputFile?: string;
	readonly fontDirectory?: string;
	readonly debounceMilliseconds?: number;
}

interface ProductIconsServer extends RebuildServer {
	readonly watcher: RebuildServer['watcher'] & { add(path: string): unknown; };
}

export type AshProductIconsPlugin = Omit<Plugin, 'configureServer' | 'handleHotUpdate' | 'config'> & {
	readonly configureServer: (server: ProductIconsServer) => void;
	readonly config: () => Promise<void>;
	readonly handleHotUpdate: (context: { readonly file: string; }) => [] | undefined;
};

/**
 * Rebuilds both WOFF2 faces and their codepoint catalog after SVG imports.
 * The resource compiler owns dependencies, staging and publication; Vite only
 * schedules it and reloads after the complete generation succeeds.
 */
export function productIconsPlugin(options: ProductIconsPluginOptions = {}): AshProductIconsPlugin {
	const sourceDirectory = resolve(options.sourceDirectory ?? resolve(repository, 'resources/icons'));
	const outputFile = resolve(options.outputFile ?? resolve(repository, library));
	const fontDirectory = resolve(options.fontDirectory ?? resolve(repository, media));
	const inputs = [
		...sourceInputs.map(path => resolve(sourceDirectory, path)),
		...compilerInputs.map(path => resolve(repository, path)),
	];
	const accepts = (path: string): boolean =>
		artworkDirectories.some(directory => isDirectSvgChild(path, resolve(sourceDirectory, directory))) ||
		(samePath(dirname(resolve(path)), scripts) && extname(path) === '.py' && !basename(path).startsWith('test_')) ||
		inputs.some(input => samePath(resolve(path), input));
	const debounceMilliseconds = options.debounceMilliseconds ?? 50;
	let stopWatching: (() => Promise<void>) | undefined;

	async function rebuild(): Promise<boolean> {
		if (!options.sourceDirectory && !options.outputFile && !options.fontDirectory && await canReuseCommittedIcons(repository)) {
			// A checkout can replace the fonts together with the watched sources.
			return true;
		}
		const { command, args } = pythonCommand([
			'-B',
			resolve(scripts, 'build_product_font.py'),
			'--source-directory',
			sourceDirectory,
			'--font-directory',
			fontDirectory,
			'--typescript-file',
			outputFile,
		]);
		const { stdout } = await execute(command, args, {
			cwd: repository,
			windowsHide: true,
			maxBuffer: 8 * 1024 * 1024,
		});
		const report: unknown = JSON.parse(stdout.trim().split(/\r?\n/u).at(-1)!);
		if (!report || typeof report !== 'object' || !('changed' in report) || typeof report.changed !== 'boolean') {
			throw new Error('Icon font compiler did not report a completed generation');
		}
		return report.changed;
	}

	return {
		name: 'ash-product-icons',
		apply: 'serve',
		async config() {
			// Vite resolves replacement config before closing the live server, but runs
			// buildStart afterwards. A resource error must leave the old port available.
			await rebuild();
		},
		async closeBundle() {
			await stopWatching?.();
		},
		configureServer(server) {
			server.watcher.add(sourceDirectory);
			for (const path of [scripts, ...inputs]) server.watcher.add(path);
			stopWatching = watchRebuild(server, accepts, rebuild, debounceMilliseconds);
		},
		handleHotUpdate({ file }) {
			// Vite must not reload individual files from a partially published generation.
			// Generated outputs are deliberately not compiler inputs, preventing loops.
			if (accepts(file) || samePath(resolve(file), outputFile) || fonts.some(name => samePath(resolve(file), resolve(fontDirectory, name)))) {
				return [];
			}
		},
	};
}

function isDirectSvgChild(path: string, sourceDirectory: string): boolean {
	const resolvedPath = resolve(path);
	return extname(resolvedPath).toLowerCase() === '.svg' && samePath(dirname(resolvedPath), sourceDirectory);
}

function samePath(first: string, second: string): boolean {
	if (process.platform === 'win32') {
		return first.toLowerCase() === second.toLowerCase();
	}
	return first === second;
}
