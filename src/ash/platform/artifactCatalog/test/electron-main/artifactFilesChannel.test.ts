import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'mocha';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { byteSource, collectBytes } from '../../../../base/common/byteStream.js';
import { fileByteSource } from '../../../files/common/io.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { URI } from '../../../../base/common/uri.js';
import { ConfigurationService } from '../../../configuration/common/configurationService.js';
import { DiskFileSystemProviderClient } from '../../../files/common/diskFileSystemProviderClient.js';
import { FileService } from '../../../files/common/fileService.js';
import { DiskFileSystemProvider } from '../../../files/node/diskFileSystemProvider.js';
import { NullLoggerService } from '../../../log/common/log.js';
import { NullPolicyService } from '../../../policy/common/policy.js';
import { FileUserDataProvider } from '../../../userData/common/fileUserDataProvider.js';
import { artifactFilesLocation, artifactFolder } from '../../common/artifactFiles.js';
import { ArtifactFilesChannel } from '../../electron-main/artifactFilesChannel.js';

test('Artifact storage keeps profile URIs and routes pending saves across relocation and restart', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ash-artifact-storage-'));
	try {
		using lifetime = new DisposableStore();
		const profile = URI.file(directory);
		const disk = lifetime.add(new DiskFileSystemProvider([profile]));
		const files = lifetime.add(new FileService());
		lifetime.add(files.registerProvider('file', disk));
		const copying = new DeferredPromise<void>();
		const commit = new DeferredPromise<void>();
		const configuration = lifetime.add(new class extends ConfigurationService {
			override async updateValue(...args: Parameters<ConfigurationService['updateValue']>): Promise<void> {
				void copying.complete();
				await commit.p;
				await super.updateValue(...args);
			}
		}(URI.joinPath(profile, 'settings.json'), files, new NullPolicyService(), new NullLoggerService()));
		await configuration.initialize();
		const parent = join(directory, 'new storage');
		await mkdir(parent);
		let selection: string | undefined = parent;
		const connect = () => {
			const channel = lifetime.add(new ArtifactFilesChannel(profile, id => id === 'sessions', async () => selection, configuration));
			const provider = lifetime.add(new DiskFileSystemProviderClient({
				call: (command, value, token) => channel.call('sessions', command, value, token),
				listen: (event, value) => channel.listen('sessions', event, value),
			}));
			return { channel, client: lifetime.add(new FileUserDataProvider(disk, profile, { folder: artifactFolder, provider })) };
		};
		const { channel, client } = connect();
		const id = generateUuid();
		const resource = URI.from({ scheme: Schemas.vscodeUserData, path: '/user/Artifacts/design/' + id + '/assets/image.png' });
		const source = join(directory, 'Artifacts', 'design', id, 'assets', 'image.png');
		const target = join(parent, 'Artifacts', 'design', id, 'assets', 'image.png');
		const saved = await client.writeFile(resource, Uint8Array.of(1), { create: true, overwrite: false });
		assert.deepEqual([...await readFile(source)], [1]);
		await assert.rejects(channel.call('other', 'relocate'));
		await assert.rejects(channel.call('sessions', 'readFile', { resource: URI.joinPath(profile, 'settings.json').toString() }));
		const move = channel.call('sessions', 'relocate');
		await Promise.race([copying.p, move.then(() => assert.fail('Expected a settings update'))]);
		const save = client.writeFile(resource, Uint8Array.of(2), { create: false, overwrite: true, expectedRevision: saved.revision });
		await commit.complete();
		await move;
		await save;
		assert.equal(configuration.getValue(artifactFilesLocation), URI.file(join(parent, 'Artifacts')).fsPath);
		assert.deepEqual([...await readFile(source)], [1]);
		assert.deepEqual([...await readFile(target)], [2]);
		let changes = 0;
		using listener = client.onDidChangeFiles(() => changes++);
		await disk.writeFile(URI.joinPath(profile, 'Artifacts', 'backup-only'), Uint8Array.of(3), { create: true, overwrite: false });
		assert.equal(changes, 0, 'An edit in the old backup must not invalidate a mounted resource');
		const restored = connect();
		assert.deepEqual([...(await restored.client.readFile(resource)).bytes], [2]);
		selection = directory;
		await assert.rejects(restored.channel.call('sessions', 'relocate'), { code: 'EEXIST' });
		selection = undefined;
		assert.equal(await restored.channel.call('sessions', 'relocate'), undefined);
		assert.deepEqual([...(await client.readFile(resource)).bytes], [2]);
		await rename(join(parent, 'Artifacts'), join(parent, 'offline'));
		await assert.rejects(restored.client.writeFile(resource, Uint8Array.of(3), { create: true, overwrite: true }));
		await assert.rejects(readFile(target), { code: 'ENOENT' });
		assert.deepEqual([...await readFile(source)], [1]);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('The artifact mount fences writes, deletes and delayed releases by IPC owner and generation', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ash-artifact-writers-'));
	try {
		using lifetime = new DisposableStore();
		const profile = URI.file(directory);
		const files = lifetime.add(new FileService());
		lifetime.add(files.registerProvider('file', lifetime.add(new DiskFileSystemProvider([profile]))));
		const configuration = lifetime.add(new ConfigurationService(URI.joinPath(profile, 'settings.json'), files, new NullPolicyService(), new NullLoggerService()));
		await configuration.initialize();
		const channel = lifetime.add(new ArtifactFilesChannel(profile, () => true, async () => undefined, configuration));
		const root = URI.joinPath(profile, artifactFolder, 'design', generateUuid());
		const resource = root.joinPathSegment('manifest.json');
		const acquire = async (owner: string, generation: string) => {
			const ready = new DeferredPromise<boolean>();
			const listener = lifetime.add(channel.listen<boolean>(owner, 'writeFence', { resource: root.toString(), generation })(ok => { void ready.complete(ok); }));
			return await ready.p ? listener : undefined;
		};
		const write = (owner: string, generation?: string, revision?: string) => channel.call<{ revision: string; }>(owner, 'writeFile', {
			resource: resource.toString(), bytes: 'e30=', options: { create: true, overwrite: true, writeGeneration: generation, expectedRevision: revision },
		});
		const generation = generateUuid();
		const first = await acquire('first', generation);
		assert.ok(first);
		assert.equal(await acquire('second', generateUuid()), undefined);
		const saved = await write('first', generation);
		const streamClient = lifetime.add(new DiskFileSystemProviderClient({
			call: (command, value, token) => channel.call('first', command, value, token),
			listen: (event, value) => channel.listen('first', event, value),
		}));
		const streamed = lifetime.add(new FileService());
		lifetime.add(streamed.registerProvider('file', streamClient));
		const video = root.joinPathSegment('movie');
		const bytes = Uint8Array.of(1, 2, 3);
		await streamed.writeFileStream(video, byteSource(bytes).stream(), CancellationToken.None, { sizeBytes: bytes.length, overwrite: false, writeGeneration: generation });
		const videoSource = await fileByteSource(streamed, video, new AbortController().signal);
		assert.deepEqual(await collectBytes(videoSource), bytes);
		await assert.rejects(streamed.writeFileStream(video, byteSource(Uint8Array.of(0)).stream(), CancellationToken.None, { sizeBytes: 1, overwrite: true }), { name: 'FileRevisionConflictError' });
		assert.deepEqual(await collectBytes(videoSource), bytes);
		await assert.rejects(write('second', generation, saved.revision), { name: 'FileRevisionConflictError' });
		await assert.rejects(write('first', undefined, saved.revision), { name: 'FileRevisionConflictError' });
		await assert.rejects(channel.call('second', 'delete', { resource: root.toString(), missing: 'ignore', mode: 'recursive' }));
		first.dispose();
		await assert.rejects(write('first', generation, saved.revision), { name: 'FileRevisionConflictError' });
		const next = generateUuid();
		assert.ok(await acquire('second', next));
		first.dispose();
		await assert.rejects(write('second', generation, saved.revision), { name: 'FileRevisionConflictError' });
		await assert.rejects(write('second', next, 'stale'), { name: 'FileRevisionConflictError' });
		const written = await write('second', next, saved.revision);
		const remove = (expectedRevision: string) => channel.call('second', 'deleteOwned', { resource: root.toString(), generation: next, expectedRevision });
		await assert.rejects(remove('stale'), { name: 'FileRevisionConflictError' });
		const stale = 'a'.repeat(64), live = 'b'.repeat(64);
		const block = root.joinPathSegment('blocks').joinPathSegment(stale);
		await channel.call('second', 'writeFile', {
			resource: block.toString(), bytes: 'AQ==', options: { create: true, overwrite: false, writeGeneration: next },
		});
		const latest = await channel.call<{ revision: string; }>('second', 'writeFile', {
			resource: resource.toString(), bytes: Buffer.from(JSON.stringify({ schemaVersion: 4, blocks: [[live, 8]] })).toString('base64'),
			options: { create: false, overwrite: true, writeGeneration: next, expectedRevision: written.revision },
		});
		const collect = (owner: string, rev: string, hashes: string[]) => channel.call(owner, 'collectBlocks', {
			resource: root.toString(), generation: next, expectedRevision: rev, hashes,
		});
		await assert.rejects(collect('first', latest.revision, [stale]));
		await assert.rejects(collect('second', written.revision, [stale]));
		await assert.rejects(collect('second', latest.revision, [stale, live]));
		await assert.rejects(collect('second', latest.revision, ['../manifest.json']));
		assert.deepEqual([...await readFile(block.fsPath)], [1]);
		await collect('second', latest.revision, [stale]);
		await assert.rejects(readFile(block.fsPath), { code: 'ENOENT' });
		await remove(latest.revision);
		await assert.rejects(readFile(resource.fsPath), { code: 'ENOENT' });
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
