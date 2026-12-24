import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../base/common/async.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ConfigurationService } from '../../../configuration/common/configurationService.js';
import { FileService } from '../../../files/common/fileService.js';
import { DiskFileSystemProvider } from '../../../files/node/diskFileSystemProvider.js';
import { NullLoggerService } from '../../../log/common/log.js';
import { NullPolicyService } from '../../../policy/common/policy.js';
import { projectMaterialFilesKey, projectMaterialFilesLocation, projectMaterialFilesScheme, type ProjectMaterialFilesRelocationResult } from '../../common/projectMaterialFiles.js';
import { ProjectMaterialFilesChannel } from '../../electron-main/projectMaterialFilesChannel.js';

const context = 'window:1';
const pdf = '%PDF-1.4\n<< /Type /Annot /Subtype /Text /Contents (Saved annotation) >>\n%%EOF';
const pdfPath = `${'a'.repeat(40)}/${'b'.repeat(40)}/Report.pdf`;
const otherPath = `${'c'.repeat(40)}/${'d'.repeat(40)}/Notes.txt`;

async function setup(root: string, lifetime: DisposableStore, beforeCommit?: () => Promise<void>) {
	const source = join(root, 'previous copies');
	const target = join(root, 'next copies');
	const settings = join(root, 'settings.json');
	await mkdir(target);
	await mkdir(dirname(join(source, pdfPath)), { recursive: true });
	await writeFile(join(source, pdfPath), pdf);
	await writeFile(join(source, 'unrelated.txt'), 'keep this file');
	await writeFile(settings, `{\n  // User comment\n  "${projectMaterialFilesLocation}": ${JSON.stringify(source)}\n}\n`);
	const files = lifetime.add(new FileService());
	lifetime.add(files.registerProvider('file', lifetime.add(new DiskFileSystemProvider([URI.file(root)]))));
	const configuration = lifetime.add(new class extends ConfigurationService {
		override async updateValue(...args: Parameters<ConfigurationService['updateValue']>): Promise<void> {
			if (args[0] === projectMaterialFilesLocation) await beforeCommit?.();
			await super.updateValue(...args);
		}
	}(URI.file(settings), files, new NullPolicyService(), new NullLoggerService()));
	await configuration.initialize();
	const pdfResource = URI.from({ scheme: projectMaterialFilesScheme, authority: projectMaterialFilesKey(URI.file(source).fsPath), path: `/${pdfPath}` }).toString();
	const channel = lifetime.add(new ProjectMaterialFilesChannel(URI.file(root), ['.pdf'], requested => requested === context, async () => target, configuration));
	return { source, target, settings, configuration, channel, pdfResource };
}

test('project copies require an explicitly writable extension and an expected revision', async () => {
	const root = await mkdtemp(join(tmpdir(), 'ash-project-copy-policy-'));
	try {
		using lifetime = new DisposableStore();
		const { channel, pdfResource, configuration, source } = await setup(root, lifetime);
		const noEditors = lifetime.add(new ProjectMaterialFilesChannel(URI.file(root), [], () => true, async () => undefined, configuration));
		const { revision } = await channel.call<{ revision: string; }>(context, 'readFile', { resource: pdfResource });
		const write = { resource: pdfResource, bytes: Buffer.from('replacement').toString('base64'), options: { create: false, overwrite: true, expectedRevision: revision } };
		await assert.rejects(noEditors.call(context, 'writeFile', write), /editable file/u);
		await assert.rejects(channel.call(context, 'writeFile', { ...write, resource: pdfResource + '.txt' }), /editable file/u);
		await assert.rejects(channel.call(context, 'writeFile', { ...write, options: { create: false, overwrite: true } }), /expected revision/u);
		assert.equal(await readFile(join(source, pdfPath), 'utf8'), pdf);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test('relocation verifies the copied PDF before switching and sends an active editor save to the new directory', async () => {
	const root = await mkdtemp(join(tmpdir(), 'ash-project-copy-move-'));
	try {
		using lifetime = new DisposableStore();
		const staged = new DeferredPromise<void>();
		const allowCommit = new DeferredPromise<void>();
		const fixture = await setup(root, lifetime, async () => {
			void staged.complete();
			await allowCommit.p;
		});
		const { channel, pdfResource, source, target, configuration, settings } = fixture;
		const snapshot = await channel.call<{ revision: string; }>(context, 'readFile', { resource: pdfResource });
		const migration = channel.call<ProjectMaterialFilesRelocationResult>(context, 'relocate', undefined);
		await Promise.race([staged.p, migration.then(() => assert.fail('The move must reach the commit gate'))]);
		assert.equal(configuration.getValue(projectMaterialFilesLocation), source);
		assert.equal(await readFile(join(source, pdfPath), 'utf8'), pdf);
		assert.equal(await readFile(join(target, pdfPath), 'utf8'), pdf);

		const edited = pdf.replace('Saved annotation', 'Saved after relocation');
		const saved = channel.call(context, 'writeFile', {
			resource: pdfResource, bytes: Buffer.from(edited).toString('base64'),
			options: { create: false, overwrite: true, expectedRevision: snapshot.revision },
		});
		await allowCommit.complete();
		assert.deepEqual(await migration, { kind: 'moved', path: URI.file(target).fsPath, cleanupComplete: true });
		await saved;
		assert.deepEqual(configuration.getValue(projectMaterialFilesLocation), { path: URI.file(target).fsPath, authority: URI.parse(pdfResource).authority });
		assert.match(await readFile(settings, 'utf8'), /\/\/ User comment/u);
		assert.equal(await readFile(join(target, pdfPath), 'utf8'), edited);
		await assert.rejects(readFile(join(source, pdfPath)), { code: 'ENOENT' });
		assert.equal(await readFile(join(source, 'unrelated.txt'), 'utf8'), 'keep this file');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test('a destination conflict rolls back copied files, then an identical destination can be reused', async () => {
	const root = await mkdtemp(join(tmpdir(), 'ash-project-copy-conflict-'));
	try {
		using lifetime = new DisposableStore();
		const { source, target, channel, configuration } = await setup(root, lifetime);
		await mkdir(dirname(join(source, otherPath)), { recursive: true });
		await mkdir(dirname(join(target, otherPath)), { recursive: true });
		await writeFile(join(source, otherPath), 'source note');
		await writeFile(join(target, otherPath), 'target note');
		assert.deepEqual(await channel.call(context, 'relocate', undefined), { kind: 'conflict' });
		assert.equal(configuration.getValue(projectMaterialFilesLocation), source);
		assert.equal(await readFile(join(source, pdfPath), 'utf8'), pdf);
		assert.equal(await readFile(join(target, otherPath), 'utf8'), 'target note');
		await assert.rejects(readFile(join(target, pdfPath)), { code: 'ENOENT' });

		await writeFile(join(target, otherPath), 'source note');
		assert.deepEqual(await channel.call(context, 'relocate', undefined), { kind: 'moved', path: URI.file(target).fsPath, cleanupComplete: true });
		assert.equal(await readFile(join(target, pdfPath), 'utf8'), pdf);
		await assert.rejects(readFile(join(source, otherPath)), { code: 'ENOENT' });
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test('a failed settings write leaves the selected root and original PDF intact', async () => {
	const root = await mkdtemp(join(tmpdir(), 'ash-project-copy-settings-error-'));
	try {
		using lifetime = new DisposableStore();
		const { source, target, channel, configuration } = await setup(root, lifetime, async () => { throw new Error('Settings write failed'); });
		await assert.rejects(channel.call(context, 'relocate', undefined), /Settings write failed/u);
		assert.equal(configuration.getValue(projectMaterialFilesLocation), source);
		assert.equal(await readFile(join(source, pdfPath), 'utf8'), pdf);
		await assert.rejects(readFile(join(target, pdfPath)), { code: 'ENOENT' });
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
