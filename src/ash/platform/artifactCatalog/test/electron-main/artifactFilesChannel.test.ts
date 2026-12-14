import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../base/common/async.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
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
		const resource = URI.from({ scheme: Schemas.vscodeUserData, path: '/user/Artifacts/design/a.ash-design/assets/image.png' });
		const source = join(directory, 'Artifacts', 'design', 'a.ash-design', 'assets', 'image.png');
		const target = join(parent, 'Artifacts', 'design', 'a.ash-design', 'assets', 'image.png');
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
