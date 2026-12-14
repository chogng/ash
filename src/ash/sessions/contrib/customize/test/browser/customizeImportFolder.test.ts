import assert from 'node:assert/strict';
import { test } from 'mocha';
import { unzipFiles } from '../../../../../base/browser/zip.js';
import { identifyImportFolder, packPluginFolder, readDroppedFolder } from '../../browser/customizeImportFolder.js';

function entry(path: string): File {
	const file = new File([path], path.split('/').at(-1)!);
	Object.defineProperty(file, 'webkitRelativePath', { value: path });
	return file;
}

test('folder import recognizes a standalone skill and keeps its resources', () => {
	const files = [entry('notes/references/template.md'), entry('notes/SKILL.md')];
	assert.deepEqual(identifyImportFolder(files), { name: 'notes', kind: 'skill', files });
});

test('folder import packages nested skills with the plugin and omits Git metadata', async () => {
	const signal = new AbortController().signal;
	const folder = identifyImportFolder([
		entry('bundle/skills/notes/SKILL.md'), entry('bundle/.git/config'), entry('bundle/plugin.json'),
	]);
	assert.equal(folder.kind, 'plugin');
	const archive = await packPluginFolder(folder, signal);
	const contents = await unzipFiles(new Uint8Array(await archive.arrayBuffer()), signal);
	assert.deepEqual([...contents.keys()], ['skills/notes/SKILL.md', 'plugin.json']);
	assert.equal(new TextDecoder().decode(contents.get('skills/notes/SKILL.md')), 'bundle/skills/notes/SKILL.md');
});

test('folder import rejects missing, conflicting and unrelated root manifests', () => {
	assert.throws(() => identifyImportFolder([]), /Choose one/);
	assert.throws(() => identifyImportFolder([entry('bundle/sub/SKILL.md')]), /at its root/);
	assert.throws(() => identifyImportFolder([entry('bundle/SKILL.md'), entry('bundle/plugin.json')]), /both/);
	assert.throws(() => identifyImportFolder([entry('one/SKILL.md'), entry('two/readme.md')]), /Choose one/);
});

test('folder import identifies unsupported manifests and leaves bundled skills separate', () => {
	for (const manifest of ['.codex-plugin/plugin.json', '.claude-plugin/plugin.json']) {
		assert.throws(() => identifyImportFolder([entry('bundle/' + manifest), entry('bundle/skills/notes/SKILL.md')]),
			(error: Error) => error.message.includes(manifest) && error.message.includes('separately'));
	}
});

test('folder drops consume all directory batches and keep paths relative to the dropped root', async () => {
	const file = (name: string) => ({
		name, isFile: true, file: (accept: (file: File) => void) => accept(new File([name], name)),
	});
	const directory = (name: string, ...batches: unknown[][]) => ({
		name, isDirectory: true, createReader: () => ({
			readEntries: (accept: (batch: unknown[]) => void) => accept(batches.shift() ?? []),
		}),
	}) as FileSystemDirectoryEntry;
	const root = directory('notes', [directory('.git', [file('config')]), directory('references', [file('guide.md')])], [file('SKILL.md')]);
	const files = await readDroppedFolder(root, new AbortController().signal);
	assert.deepEqual(files.map(file => file.webkitRelativePath), ['notes/references/guide.md', 'notes/SKILL.md']);
	assert.equal(identifyImportFolder(files).kind, 'skill');
	assert.equal(new TextDecoder().decode(await files[0].arrayBuffer()), 'guide.md');
});
