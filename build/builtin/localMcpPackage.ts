import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readExtensionUiTargets } from './extensionManifest.ts';

function inside(directory: string, path: string): boolean {
	const name = relative(directory, path);
	return !isAbsolute(name) && name !== '..' && !name.startsWith('..' + sep);
}

async function readObject(path: string): Promise<Record<string, unknown>> {
	const stat = await lstat(path);
	if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Expected a small regular JSON file');
	const value = JSON.parse(await readFile(path, 'utf8'));
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object');
	return value;
}

async function copyServer(source: string, output: string): Promise<void> {
	if (!(await lstat(source)).isDirectory()) throw new Error('Expected a server directory without symlinks');
	await mkdir(output);
	for (const entry of await readdir(source, { withFileTypes: true })) {
		if (entry.name === '.DS_Store') continue;
		const from = resolve(source, entry.name);
		const to = resolve(output, entry.name);
		if (entry.name.startsWith('.') || entry.name === 'node_modules') throw new Error('Use a self-contained server directory without hidden files or node_modules');
		if (entry.isDirectory()) await copyServer(from, to);
		else if (entry.isFile()) await copyFile(from, to);
		else throw new Error('Only regular server files and directories are supported');
	}
}

/** Stage one standalone development target from a source payload. Local grants and
 * identities remain independent of signed registry installations. Never runs package code. */
export async function stageLocalMcpProject(catalog: string, source: string, id: string, output: string, iconSlug?: string): Promise<void> {
	const manifest = await readObject(catalog);
	const { version, displayName, license, capabilities } = manifest;
	// Local projects accept a single default string. Only signed packages select copy by locale.
	const description = typeof manifest.description === 'object' && manifest.description !== null && !Array.isArray(manifest.description)
		? (manifest.description as Record<string, unknown>).en : manifest.description;
	const name = typeof manifest.id === 'string' && /^marketplace\/([a-z0-9][a-z0-9-]*)$/u.exec(manifest.id)?.[1];
	const uiTargets = readExtensionUiTargets(manifest.uiTargets);
	if (manifest.schemaVersion !== 2 || manifest.packageType !== 'plugin' || !name
		|| typeof version !== 'string' || !/^\d+\.\d+\.\d+$/u.test(version)
		|| typeof displayName !== 'string' || !displayName.trim() || typeof license !== 'string' || !license.trim()
		|| (manifest.description !== undefined && (typeof description !== 'string' || !description.trim() || Buffer.byteLength(description) > 4096))
		|| (iconSlug !== undefined && (typeof iconSlug !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/u.test(iconSlug)))
		|| !uiTargets?.length || !Array.isArray(capabilities) || capabilities.some(item => item?.kind !== 'mcp')) {
		throw new Error('Expected a schema 2 MCP-only plugin with explicit window targets');
	}
	const selected = capabilities.filter(item => item.id === id);
	const definition = selected[0]?.path;
	if (!/^[a-z0-9][a-z0-9-]*$/u.test(id) || selected.length !== 1 || typeof definition !== 'string'
		|| !/^mcp\/[a-z0-9_-]+\.json$/iu.test(definition) || !(await lstat(resolve(source, 'mcp'))).isDirectory()) {
		throw new Error('Expected one MCP capability defined directly under mcp/');
	}
	const spec = await readObject(resolve(source, definition));
	const { command, args = [] } = spec;
	if (spec.schemaVersion !== 1 || spec.transport !== 'stdio' || Object.keys(spec).some(key => !['schemaVersion', 'transport', 'command', 'args'].includes(key))
		|| typeof command !== 'string' || !/^server\/(?:[a-z0-9_-][a-z0-9_.-]*\/)*[a-z0-9_-][a-z0-9_.-]*$/iu.test(command)
		|| !Array.isArray(args) || args.length > 128 || args.some(arg => typeof arg !== 'string' || /[\r\n\0]/u.test(arg))
		|| Buffer.byteLength(args.join('')) > 16384) {
		throw new Error('Expected a packaged stdio command under server/');
	}
	const parent = await realpath(dirname(resolve(output)));
	const destination = resolve(parent, basename(resolve(output)));
	if (inside(await realpath(source), destination)) throw new Error('Choose an output outside the source payload');
	if (await lstat(destination).catch(error => { if (error.code !== 'ENOENT') throw error; })) throw new Error('Refusing to replace an existing project');
	const temp = await mkdtemp(resolve(parent, '.ash-mcp-'));
	try {
		const extension = resolve(temp, 'extension');
		await mkdir(extension);
		await copyServer(resolve(source, 'server'), resolve(extension, 'server'));
		const program = await lstat(resolve(extension, command));
		if (!program.isFile() || (process.platform !== 'win32' && !(program.mode & 0o111))) throw new Error('The packaged stdio command must be executable');
		for (const file of ['LICENSE', 'README.md']) {
			const src = resolve(source, file);
			const stat = await lstat(src).catch(error => { if (error.code !== 'ENOENT') throw error; });
			if (stat?.isFile()) await copyFile(src, resolve(extension, file));
		}
		const json = async (file: string, data: object) => {
			await mkdir(dirname(file), { recursive: true });
			await writeFile(file, JSON.stringify(data, null, 2) + '\n');
		};
		await json(resolve(extension, definition), { transport: { type: 'stdio', executable: command, args } });
		await json(resolve(extension, '.ash-plugin/plugin.json'), {
			schemaVersion: 1, id: 'local/' + name, version, displayName, description, license, uiTargets,
			metadata: iconSlug ? { 'ash/icon': iconSlug } : undefined, compatibility: { ash: '>=0.1.0' },
			permissions: [{ type: 'process', executable: command }],
			contributions: { mcpServers: [{ id, definition }] },
		});
		await json(resolve(temp, '.vscode/launch.json'), {
			version: '0.2.0', configurations: uiTargets.map(target => ({
				type: 'ashExtension', name: target === 'agents' ? 'Launch Agent Window' : 'Launch IDE', request: 'launch', extensionPath: 'extension', target,
			})),
		});
		await rename(temp, destination);
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const [manifest, source, id, output, iconSlug] = process.argv.slice(2);
	if (process.argv.length < 6 || process.argv.length > 7) throw new Error('Usage: package:local-mcp <catalog.json> <payload> <capability-id> <new-project> [local-icon]');
	await stageLocalMcpProject(manifest, source, id, output, iconSlug);
}
