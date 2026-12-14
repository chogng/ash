import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'mocha';
import { saveProject, listProjects, projectDirectory } from '../../electron-main/artifactProjectStore.js';

test('linking uses one live folder and never copies or follows its contents', async () => {
	const base = await mkdtemp(join(tmpdir(), 'ash-link-'));
	try {
		const root = join(base, 'Artifacts');
		const source = join(base, 'workspace');
		await mkdir(source);
		await writeFile(join(source, 'main.py'), 'original');
		const id = await saveProject(root, source, 'link');
		assert.equal(await saveProject(root, source, 'link'), id);
		assert.deepEqual(await readdir(join(root, 'projects', id)), ['project.json']);
		assert.equal((await listProjects(root))[0]?.linked, true);
		const live = await projectDirectory(root, id);
		assert.equal(live, source);
		await writeFile(join(live, 'main.py'), 'edited');
		assert.equal(await readFile(join(source, 'main.py'), 'utf8'), 'edited');
		await rename(source, join(base, 'moved'));
		await assert.rejects(projectDirectory(root, id), { code: 'ENOENT' });
		assert.equal((await listProjects(root)).length, 1);
		await assert.rejects(projectDirectory(root, '..'));
	} finally {
		await rm(base, { recursive: true, force: true });
	}
});

test('explicit copies retain task definitions, keep edits in place and relocate with the library', async () => {
	const base = await mkdtemp(join(tmpdir(), 'ash-copy-'));
	try {
		const root = join(base, 'Artifacts');
		const source = join(base, 'workspace');
		await mkdir(join(source, '.vscode'), { recursive: true });
		await mkdir(join(source, 'node_modules'));
		await writeFile(join(source, '.env.local'), 'private');
		await writeFile(join(source, '.vscode', 'settings.json'), '{}');
		await writeFile(join(source, '.vscode', 'tasks.json'), '{"tasks":[]}');
		await writeFile(join(source, 'main.py'), 'original');
		const id = await saveProject(root, source, 'copy');
		const copy = await projectDirectory(root, id);
		assert.deepEqual((await readdir(copy)).sort(), ['.vscode', 'main.py']);
		assert.deepEqual(await readdir(join(copy, '.vscode')), ['tasks.json']);
		assert.equal(await saveProject(root, copy, 'link'), id);
		await writeFile(join(copy, 'main.py'), 'edited');
		assert.equal(await readFile(join(source, 'main.py'), 'utf8'), 'original');
		await symlink(join(source, 'node_modules'), join(source, 'linked'), 'junction');
		await assert.rejects(saveProject(root, source, 'copy'), /Unsupported project entry/);
		assert.deepEqual(await readdir(join(root, 'projects')), [id]);
		const moved = join(base, 'relocated');
		await rename(root, moved);
		assert.equal(await readFile(join(await projectDirectory(moved, id), 'main.py'), 'utf8'), 'edited');
	} finally {
		await rm(base, { recursive: true, force: true });
	}
});
