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

function isMap(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validExtensions(value: unknown): boolean {
	return value === undefined || (isMap(value) && Object.entries(value).every(([name, data]) =>
		/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u.test(name) && isMap(data)));
}

function validEnvironment(value: unknown): boolean {
	return value === undefined || (isMap(value) && Object.entries(value).every(([key, content]) =>
		key.length > 0 && !/[=\0]/u.test(key) && !/^(?:PLUGIN_ROOT$|PLUGIN_DATA$|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$|LD_|DYLD_)/iu.test(key)
		&& typeof content === 'string' && !content.includes('\0')));
}

function validWorkingDirectory(value: unknown): boolean {
	return value === undefined || (typeof value === 'string' && !/[\\\0]/u.test(value) && !value.split('/').includes('..')
		&& (value.startsWith('./') || /^\$\{PLUGIN_(?:ROOT|DATA)\}(?:\/|$)/u.test(value)));
}

const mcpSchema = 'https://agent-plugins.org/schemas/1.1.0/mcp.schema.json';

/** Stage one standalone development target from a source payload. Local grants and
 * identities remain independent of signed registry installations. Never runs package code. */
export async function stageLocalMcpProject(source: string, id: string, output: string, iconSlug?: string): Promise<void> {
	const manifest = await readObject(resolve(source, 'plugin.json'));
	const { name, version, license, description } = manifest;
	const extensions = manifest.extensions as Record<string, Record<string, unknown>> | undefined;
	const settings = extensions?.['io.github.chogng.ash'];
	const service = (settings?.servers as Record<string, Record<string, unknown>> | undefined)?.[id];
	const listing = extensions?.['io.github.chogng.extensions'];
	const { capabilities, mcpRuntimes } = listing ?? {};
	const displayName = manifest.displayName ?? name;
	const uiTargets = readExtensionUiTargets(listing?.uiTargets ?? settings?.supported_windows ?? settings?.uiTargets) ?? ['ide', 'agents'];
	if (manifest.$schema !== 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json'
		|| !validExtensions(extensions) || (listing !== undefined && listing.packageType !== 'plugin')
		|| (settings?.servers !== undefined && (!isMap(service) || Object.keys(service).some(key => !['name', 'url', 'urlType', 'tools'].includes(key))
			|| ((service.url !== undefined || service.urlType !== undefined) && (service.urlType !== 'api' || typeof service.url !== 'string'))))
		|| settings?.credentialSlots !== undefined || settings?.contributions !== undefined
		|| typeof name !== 'string' || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)
		|| (version !== undefined && typeof version !== 'string')
		|| typeof displayName !== 'string' || !displayName.trim()
		|| (license !== undefined && (typeof license !== 'string' || !license.trim()))
		|| (description !== undefined && (typeof description !== 'string' || !description.trim() || Buffer.byteLength(description) > 4096))
		|| (iconSlug !== undefined && !/^[a-z][a-z0-9-]{0,63}$/u.test(iconSlug))
		|| mcpRuntimes !== undefined || listing?.mcp_runtimes !== undefined || (capabilities !== undefined && (!Array.isArray(capabilities) || capabilities.length))) {
		throw new Error('Expected an independent MCP-only Agent Plugin');
	}
	const config = await readObject(resolve(source, 'mcp.json'));
	const servers = config.mcpServers;
	if (config.$schema !== mcpSchema || Object.keys(config).length !== 2
		|| id.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id)
		|| !servers || typeof servers !== 'object' || Array.isArray(servers) || !Object.hasOwn(servers, id)) {
		throw new Error('Expected a named server in mcp.json');
	}
	const spec = (servers as Record<string, Record<string, unknown>>)[id];
	const command = typeof spec?.command === 'string' && spec.command.startsWith('./') ? spec.command.slice(2) : undefined;
	const args = spec?.args === undefined ? [] : spec.args;
	if (spec?.type !== 'stdio' || Object.keys(spec).some(key => !['type', 'command', 'args', 'cwd', 'env', 'extensions'].includes(key))
		|| !validWorkingDirectory(spec.cwd) || !validEnvironment(spec.env) || !validExtensions(spec.extensions)
		|| (settings?.permissions !== undefined && !Array.isArray(settings.permissions))
		|| !command || !/^server\/(?:[a-z0-9_-][a-z0-9_.-]*\/)*[a-z0-9_-][a-z0-9_.-]*$/iu.test(command)
		|| !Array.isArray(args) || args.length > 128 || args.some(arg => typeof arg !== 'string' || /[\r\n\0]/u.test(arg))
		|| Buffer.byteLength(args.join('')) > 16384) {
		throw new Error('Expected a packaged stdio command under server/');
	}
	const permissions = Array.isArray(settings?.permissions)
		? settings.permissions.filter(request => request?.type !== 'process') : [];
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
		await json(resolve(extension, 'mcp.json'), { $schema: config.$schema, mcpServers: { [id]: spec } });
		await json(resolve(extension, 'plugin.json'), {
			$schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json', name, displayName, version, description, license,
			extensions: {
				'io.github.chogng.ash': {
					id: 'local/' + name, uiTargets,
					metadata: iconSlug ? { 'ash/icon': iconSlug } : undefined, compatibility: { ash: '>=0.1.0' },
					permissions: permissions.length ? permissions : undefined,
				},
			},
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
	const [source, id, output, iconSlug] = process.argv.slice(2);
	if (process.argv.length < 5 || process.argv.length > 6) throw new Error('Usage: package:local-mcp <payload> <capability-id> <new-project> [local-icon]');
	await stageLocalMcpProject(source, id, output, iconSlug);
}
