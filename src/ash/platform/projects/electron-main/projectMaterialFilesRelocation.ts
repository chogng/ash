import { constants, createReadStream, type Stats } from 'node:fs';
import { copyFile, link, lstat, mkdir, mkdtemp, readdir, realpath, rm, rmdir, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, relative } from 'node:path';
import { throwIfCancelled, type CancellationToken } from '../../../base/common/cancellation.js';
import { isProjectMaterialFilename, isProjectMaterialFilesKey } from '../common/projectMaterialFiles.js';

interface StagedFile {
	readonly source: string;
	readonly target: string;
	readonly sourceState: Stats;
	targetState?: Stats;
	created: boolean;
}

type StagedRelocation =
	| { readonly kind: 'unchanged' | 'conflict'; }
	| { readonly kind: 'staged'; discard(): Promise<void>; retireSource(): Promise<boolean>; };

class DestinationConflict extends Error { }

/** Publishes verified copies first. The caller retires originals only after the setting is durable. */
export async function stageProjectMaterialFiles(sourcePath: string, targetPath: string, token: CancellationToken): Promise<StagedRelocation> {
	await ensureDirectory(targetPath);
	const target = await realpath(targetPath);
	const sourceState = await statIfPresent(sourcePath);
	if (sourceState && !sourceState.isDirectory()) throw new Error('Project file source is not a directory');
	const source = sourceState && await realpath(sourcePath);
	if (!relative(source ?? sourcePath, target)) return { kind: 'unchanged' };

	const files: StagedFile[] = [];
	const targetDirectories = new Set<string>();
	const sourceDirectories = new Set<string>();
	const discard = async (): Promise<void> => {
		for (const file of files) {
			if (file.created && file.targetState) await unlinkIfUnchanged(file.target, file.targetState);
		}
		await removeEmptyDirectories(targetDirectories);
	};
	try {
		if (source) {
			for (const project of await readdir(source, { withFileTypes: true })) {
				throwIfCancelled(token);
				if (!project.isDirectory() || !isProjectMaterialFilesKey(project.name)) continue;
				const projectPath = join(source, project.name);
				for (const file of await readdir(projectPath, { withFileTypes: true })) {
					throwIfCancelled(token);
					if (!file.isDirectory() || !isProjectMaterialFilesKey(file.name)) continue;
					const filePath = join(projectPath, file.name);
					for (const material of await readdir(filePath, { withFileTypes: true })) {
						if (!material.isFile() || !isProjectMaterialFilename(material.name)) continue;
						const from = join(filePath, material.name);
						files.push({ source: from, target: join(target, project.name, file.name, material.name), sourceState: await regularFile(from), created: false });
						sourceDirectories.add(projectPath);
						sourceDirectories.add(filePath);
					}
				}
			}
		}
		for (const file of files) {
			throwIfCancelled(token);
			const folder = dirname(file.target);
			await ensureDirectory(dirname(folder), targetDirectories);
			await ensureDirectory(folder, targetDirectories);
			await stageFile(file, token);
		}
		for (const file of files) {
			throwIfCancelled(token);
			if (!sameFile(file.sourceState, await regularFile(file.source)) || !sameFile(file.targetState!, await regularFile(file.target))) {
				throw new Error('A project file changed during relocation');
			}
		}
	} catch (error) {
		await discard();
		if (error instanceof DestinationConflict) return { kind: 'conflict' };
		throw error;
	}

	return {
		kind: 'staged', discard,
		async retireSource(): Promise<boolean> {
			let complete = true;
			for (const file of files) {
				// External changes after copying must never turn into deletion of newer bytes.
				const intact = await regularFile(file.target).then(stat => sameFile(file.targetState!, stat), () => false);
				if (!intact || !await unlinkIfUnchanged(file.source, file.sourceState)) complete = false;
			}
			await removeEmptyDirectories(sourceDirectories);
			return complete;
		},
	};
}

async function stageFile(file: StagedFile, token: CancellationToken): Promise<void> {
	const directory = dirname(file.target);
	if (relative(directory, await realpath(directory))) throw new DestinationConflict();
	const existing = await statIfPresent(file.target);
	if (existing) {
		if (!existing.isFile() || existing.size !== file.sourceState.size
			|| await digest(file.source, token) !== await digest(file.target, token)) throw new DestinationConflict();
		file.targetState = existing;
		return;
	}
	const staging = await mkdtemp(join(directory, '.ash-project-copy-'));
	const temporary = join(staging, 'copy');
	let copied: Stats;
	try {
		await copyFile(file.source, temporary, constants.COPYFILE_EXCL);
		copied = await lstat(temporary);
		throwIfCancelled(token);
		try { await link(temporary, file.target); }
		catch (error) { if (hasCode(error, 'EEXIST')) throw new DestinationConflict(); throw error; }
	} finally {
		await rm(temporary, { force: true });
		await rmdir(staging);
	}
	const published = await regularFile(file.target);
	// Linking changes ctime. Verify the published inode still contains the staged data.
	if (!sameFileContents(copied, published)) throw new Error('The project copy destination changed during relocation');
	file.created = true;
	file.targetState = published;
}

async function ensureDirectory(path: string, created?: Set<string>): Promise<void> {
	const stat = await statIfPresent(path);
	if (stat?.isDirectory()) return;
	if (stat || !created) throw new DestinationConflict();
	try { await mkdir(path); }
	catch (error) { if (hasCode(error, 'EEXIST')) throw new DestinationConflict(); throw error; }
	created.add(path);
}

async function regularFile(path: string): Promise<Stats> {
	const stat = await lstat(path);
	if (!stat.isFile() || relative(dirname(path), await realpath(dirname(path)))) throw new Error('Project copy is no longer a regular file');
	return stat;
}

async function digest(path: string, token: CancellationToken): Promise<string> {
	const hash = createHash('sha256');
	for await (const bytes of createReadStream(path)) {
		throwIfCancelled(token);
		hash.update(bytes);
	}
	return hash.digest('hex');
}

function sameFile(first: Stats, second: Stats): boolean {
	return sameFileContents(first, second) && first.ctimeMs === second.ctimeMs;
}

function sameFileContents(first: Stats, second: Stats): boolean {
	return first.dev === second.dev && first.ino === second.ino && first.size === second.size
		&& first.mtimeMs === second.mtimeMs;
}

async function unlinkIfUnchanged(path: string, expected: Stats): Promise<boolean> {
	try {
		if (!sameFile(expected, await regularFile(path))) return false;
		await unlink(path);
		return true;
	} catch (error) { return hasCode(error, 'ENOENT'); }
}

async function removeEmptyDirectories(directories: Set<string>): Promise<void> {
	for (const directory of [...directories].reverse()) {
		const resolved = await realpath(directory).catch(() => undefined);
		if (resolved && !relative(directory, resolved)) await rmdir(directory).catch(() => undefined);
	}
}

async function statIfPresent(path: string): Promise<Stats | undefined> {
	try { return await lstat(path); }
	catch (error) { if (hasCode(error, 'ENOENT')) return undefined; throw error; }
}

function hasCode(error: unknown, code: string): boolean {
	return (error as NodeJS.ErrnoException).code === code;
}
