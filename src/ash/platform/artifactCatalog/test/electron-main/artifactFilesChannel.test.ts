import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
import { ArtifactBlockService } from '../../browser/artifactBlockService.js';
import { maxArtifactBlockReadBytes, maxArtifactBlocksPerRead } from '../../common/artifactBlocks.js';
import { artifactFilesLocation, artifactFolder } from '../../common/artifactFiles.js';
import { Event } from '../../../../base/common/event.js';
import type { AppServerProtocolClient } from '../../../agentHost/common/appServerProtocolClient.js';
import { StorageScope, StorageTarget } from '../../../storage/common/storage.js';
import { artifactBindingKey } from '../../common/artifactBindings.js';
import { AppServerArtifactStorage } from '../../electron-main/appServerArtifactStorage.js';
import { ArtifactFilesChannel } from '../../electron-main/artifactFilesChannel.js';

test('Mounted block reads batch in order, enforce limits and reject corrupt content', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ash-artifact-blocks-'));
	try {
		using lifetime = new DisposableStore();
		const profile = URI.file(directory);
		const files = lifetime.add(new FileService());
		lifetime.add(files.registerProvider('file', lifetime.add(new DiskFileSystemProvider([profile]))));
		const configuration = lifetime.add(new ConfigurationService(URI.joinPath(profile, 'settings.json'), files, new NullPolicyService(), new NullLoggerService()));
		await configuration.initialize();
		const channel = lifetime.add(new ArtifactFilesChannel(profile, id => id === 'sessions', async () => undefined, configuration));
		const calls: string[] = [];
		const service = new ArtifactBlockService(profile, {
			call: (command, value, token) => {
				calls.push(command);
				return channel.call('sessions', command, value, token);
			},
			listen: () => { throw new Error('Unexpected subscription'); },
		});
		const id = generateUuid();
		const logical = URI.from({ scheme: Schemas.vscodeUserData, path: '/user/Artifacts/design/' + id });
		const root = URI.joinPath(profile, artifactFolder, 'design', id);
		const controller = new AbortController();
		const reader = service.reader(logical, controller.signal)!;
		assert.equal(service.reader(root, controller.signal), undefined);
		assert.equal(reader('a'.repeat(64), maxArtifactBlockReadBytes + 1), undefined);
		const write = async (data: number[]) => {
			const bytes = Uint8Array.from(data);
			const digest = createHash('sha256').update(bytes).digest('hex');
			const file = URI.joinPath(root, 'blocks', digest);
			await files.writeFileBytes(file, bytes, { create: true, overwrite: false });
			return { digest, size: bytes.length };
		};
		const first = await write([1, 2, 3]);
		const second = await write([4, 5]);
		const read = (block: typeof first) => reader(block.digest, block.size)!;
		const results = await Promise.all([second, first, second].map(read));
		assert.deepEqual(results.map(bytes => [...bytes]), [[4, 5], [1, 2, 3], [4, 5]]);
		assert.deepEqual(calls, ['readBlocks']);
		await Promise.all(Array.from({ length: maxArtifactBlocksPerRead + 1 }, () => read(first)));
		assert.equal(calls.length, 3);
		const request = { resource: root.toString(), blocks: [first] };
		await assert.rejects(channel.call('other', 'readBlocks', request));
		await assert.rejects(channel.call('sessions', 'readBlocks', { ...request, resource: profile.toString() }));
		await assert.rejects(channel.call('sessions', 'readBlocks', { ...request, blocks: Array(maxArtifactBlocksPerRead + 1).fill(first) }));
		await assert.rejects(reader('../manifest.json', 4)!);
		await assert.rejects(reader(first.digest, 1)!);
		await files.writeFileBytes(URI.joinPath(root, 'blocks', first.digest), Uint8Array.of(3, 2, 1), { create: false, overwrite: true });
		await assert.rejects(read(first), /Invalid artifact block content/);
		const pending = read(second);
		controller.abort();
		await assert.rejects(pending, { name: 'AbortError' });
	} finally {
		await rm(directory, { force: true, recursive: true });
	}
});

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

test('Saved canvas storage revalidates the binding, owner, mount and manifest at publication', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ash-native-canvas-'));
	try {
		using lifetime = new DisposableStore();
		const profile = URI.file(directory);
		const files = lifetime.add(new FileService());
		lifetime.add(files.registerProvider('file', lifetime.add(new DiskFileSystemProvider([profile]))));
		const configuration = lifetime.add(new ConfigurationService(URI.joinPath(profile, 'settings.json'), files, new NullPolicyService(), new NullLoggerService()));
		await configuration.initialize();
		const relocated = join(directory, 'new');
		await mkdir(relocated);
		const channel = lifetime.add(new ArtifactFilesChannel(profile, id => id === 'window', async () => relocated, configuration));
		const id = generateUuid();
		const root = URI.joinPath(profile, 'Artifacts', 'design', id);
		await files.createDirectory(root);
		const target = root.joinPathSegment('manifest.json');
		const original = await files.writeFile({ resource: target, content: '{}' }, { create: true, overwrite: false });
		const params = { sessionId: 'session', threadId: 'thread', turnId: 'turn', kind: 'design', bindingId: generateUuid() } as const;
		const key = artifactBindingKey(params.sessionId, params.threadId);
		const binding = { ...params, resource: 'ash-artifacts:/design/' + id };
		let bindings = [binding];
		const client = { onStateChange: Event.None, registerRequestHandler: () => new DisposableStore() } as unknown as AppServerProtocolClient;
		const host = lifetime.add(new AppServerArtifactStorage(client, channel, {
			getItemsIfExists: async identity => {
				assert.deepEqual(identity, { scope: StorageScope.WORKSPACE, id: 'sessions' });
				return { identity, entries: { [key]: { target: StorageTarget.MACHINE, value: JSON.stringify(bindings) } }, revision: 1, isNew: false };
			},
		}));
		const controller = new AbortController();
		const request = (action: Parameters<typeof host.request>[0]['action']) => host.request({ ...params, action }, controller.signal);
		const locate = { type: 'locate' } as const;
		const location = await request(locate);
		assert.ok(location.type === 'located');
		assert.equal(location.directory, URI.joinPath(profile, 'Artifacts').fsPath);
		assert.equal(location.documentId, id);
		for (const bad of [[binding, binding], [{ ...binding, resource: binding.resource + '/other' }], [{ ...binding, bindingId: generateUuid() }], []]) {
			bindings = bad;
			assert.equal((await request(locate)).type, 'unavailable');
		}
		bindings = [binding];
		assert.equal((await host.request({ ...params, action: locate, threadId: 'wrong' }, controller.signal)).type, 'unavailable');
		const generation = generateUuid();
		const reserve = { type: 'reserve', documentId: id, generation, mount: location.mount } as const;
		assert.equal((await request({ ...reserve, mount: generateUuid() })).type, 'conflict');
		const releases: string[] = [];
		lifetime.add(channel.listen<string>('window', 'nativeRelease')(resource => releases.push(resource)));
		const old = Symbol();
		await channel.releaseNative(old, { resource: location.resource, generation });
		assert.deepEqual(releases, [location.resource]);
		assert.equal((await request(reserve)).type, 'reserved');
		await channel.releaseNative(old, { resource: location.resource, generation });
		assert.deepEqual(releases, [location.resource]);
		await assert.rejects(channel.call('window', 'relocate'), { name: 'FileRevisionConflictError' });
		const claim = async () => {
			const result = new DeferredPromise<boolean>();
			const subscription = channel.listen<boolean>('window', 'writeFence', { resource: root.toString(), generation })(value => { void result.complete(value); });
			return { subscription, accepted: await result.p };
		};
		const busy = await claim();
		assert.equal(busy.accepted, false);
		busy.subscription.dispose();
		const bytes = Buffer.from('content!');
		const digest = createHash('sha256').update(bytes).digest('hex');
		await files.writeFileBytes(URI.joinPath(root, 'blocks', digest), bytes, { create: true, overwrite: false });
		const manifest = JSON.stringify({ documentId: id, schemaVersion: 4, mode: 'design', blocks: [[digest, bytes.length]] });
		const publish = { type: 'publish' as const, documentId: id, generation, expectedRevision: original.revision, manifest, collect: [digest] };
		bindings = [];
		assert.equal((await request(publish)).type, 'unavailable');
		bindings = [binding];
		assert.equal((await request({ ...publish, generation: generateUuid() })).type, 'conflict');
		assert.equal((await request({ ...publish, expectedRevision: digest })).type, 'conflict');
		assert.equal(await readFile(target.fsPath, 'utf8'), '{}');
		const published = await request(publish);
		assert.ok(published.type === 'published');
		assert.equal(await readFile(target.fsPath, 'utf8'), manifest);
		assert.equal((await request(publish)).type, 'conflict');
		controller.abort();
		await assert.rejects(request(locate), { name: 'AbortError' });
		await host.close();
		assert.deepEqual(releases, [location.resource, location.resource]);
		const window = await claim();
		assert.ok(window.accepted);
		const fence = { resource: root.toString(), generation };
		const stage = (data: string) => channel.call('window', 'stageBlocks', { ...fence, blocks: [{ digest, data }] });
		await stage(bytes.toString('base64'));
		await assert.rejects(stage('Yg=='), /Invalid artifact block content/);
		await files.writeFileBytes(URI.joinPath(root, 'blocks', digest), Buffer.from('broken'), { create: false, overwrite: true });
		await assert.rejects(stage(bytes.toString('base64')), /Invalid existing artifact block/);
		window.subscription.dispose();
		await assert.rejects(stage(bytes.toString('base64')), { name: 'FileRevisionConflictError' });
		await channel.call('window', 'relocate');
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
