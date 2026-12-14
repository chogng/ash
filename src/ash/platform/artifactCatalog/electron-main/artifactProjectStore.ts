import { randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isUuid } from '../../../base/common/uuid.js';
import type { ArtifactProject } from '../common/artifactProjects.js';

const skipped = new Set(['node_modules', 'dist', 'build', 'coverage', 'out', 'target', 'venv', '__pycache__', 'id_rsa', 'id_ed25519', 'credentials.json', 'secrets.json']);
const maxBytes = 512 * 1024 * 1024;

async function directory(path: string): Promise<void> {
	if (!(await lstat(path)).isDirectory()) throw new Error('Expected a project directory');
}

function localFolder(path: string): boolean {
	return isAbsolute(path) && !path.startsWith('\\\\') && !/[\u0000-\u001f]/u.test(path) && !!basename(path) && resolve(path) === path;
}

// Only an explicit independent copy traverses source files. Links never follow their targets during listing or relocation.
async function copySources(source: string, destination: string): Promise<void> {
	const child = relative(await realpath(source), await realpath(destination));
	if (!isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep)) throw new Error('Nested project copy');
	let bytes = 0;
	let count = 0;
	const options = {
		recursive: true, force: false, errorOnExist: true,
		filter: async (path: string) => {
			const name = basename(path).toLowerCase();
			const rel = relative(source, path);
			if (rel.startsWith('.vscode' + sep) && rel !== join('.vscode', 'tasks.json')) return false;
			if ((name.startsWith('.') && rel !== '.vscode') || skipped.has(name) || /\.(pem|key|pfx|p12|log|jks|kdbx)$/u.test(name)) return false;
			const stat = await lstat(path);
			if (!stat.isFile() && !stat.isDirectory()) throw new Error('Unsupported project entry');
			if (++count > 25000 || (bytes += stat.size) > maxBytes) throw new Error('Project too large');
			return true;
		},
	};
	for (const name of await readdir(source)) {
		await cp(join(source, name), join(destination, name), options);
	}
}

async function readProject(root: string, id: string) {
	if (!isUuid(id)) throw new TypeError('Invalid project ID');
	const projects = join(root, 'projects');
	await directory(projects);
	const entry = join(projects, id);
	await directory(entry);
	const file = join(entry, 'project.json');
	const stat = await lstat(file);
	if (!stat.isFile() || stat.size > 131072) throw new Error('Invalid project metadata');
	const data = JSON.parse(await readFile(file, 'utf8'));
	if (typeof data?.title !== 'string' || !data.title.trim() || !Number.isSafeInteger(data.createdAt)
		|| data.createdAt < 0 || data.createdAt > 8640000000000000
		|| (data.folder !== undefined && (typeof data.folder !== 'string' || !localFolder(data.folder)))) throw new TypeError('Invalid project metadata');
	const project: ArtifactProject = { id, title: data.title, linked: data.folder !== undefined, createdAt: data.createdAt };
	const folder: string = data.folder ?? join(entry, 'files');
	return { project, folder };
}

async function entries(root: string) {
	const projects = join(root, 'projects');
	try {
		await directory(projects);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
		throw error;
	}
	const result: Awaited<ReturnType<typeof readProject>>[] = [];
	for (const name of await readdir(projects)) {
		if (!isUuid(name)) continue;
		try { result.push(await readProject(root, name)); }
		catch { /* An incomplete external edit must not hide other projects. */ }
	}
	return result;
}

export async function listProjects(root: string): Promise<ArtifactProject[]> {
	return (await entries(root)).map(entry => entry.project);
}

export async function projectDirectory(root: string, id: string): Promise<string> {
	const { folder } = await readProject(root, id);
	await directory(folder);
	return folder;
}

export async function saveProject(root: string, source: string, mode: 'link' | 'copy'): Promise<string> {
	if (!localFolder(source)) throw new TypeError('Expected a local project folder');
	await directory(source);
	if (mode === 'link') {
		const existing = (await entries(root)).find(entry => relative(entry.folder, source) === '');
		if (existing) return existing.project.id;
	}
	const projects = join(root, 'projects');
	await mkdir(projects, { recursive: true });
	await directory(projects);
	const stage = await mkdtemp(join(projects, '.save-'));
	try {
		if (mode === 'copy') {
			const files = join(stage, 'files');
			await mkdir(files);
			await copySources(source, files);
		}
		const id = randomUUID();
		await writeFile(join(stage, 'project.json'), JSON.stringify({
			title: basename(source), createdAt: Date.now(), folder: mode === 'link' ? source : undefined,
		}), { flag: 'wx' });
		await rename(stage, join(projects, id));
		return id;
	} catch (error) {
		await rm(stage, { force: true, recursive: true });
		throw error;
	}
}
