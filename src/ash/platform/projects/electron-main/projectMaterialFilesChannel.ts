import { isAbsolute } from 'node:path';
import { DeferredPromise, raceCancellationError } from '../../../base/common/async.js';
import { CancellationToken, throwIfCancelled } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { extname } from '../../../base/common/path.js';
import { Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { isRecord } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';
import type { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { ConfigurationTarget, IConfigurationService } from '../../configuration/common/configuration.js';
import { DiskFileSystemProviderChannel } from '../../files/electron-main/diskFileSystemProviderServer.js';
import { DiskFileSystemProvider } from '../../files/node/diskFileSystemProvider.js';
import {
	isProjectMaterialFilename, isProjectMaterialFilesKey, projectMaterialFilesLocation, projectMaterialFilesScheme,
	resolveProjectMaterialFilesDirectory, type ProjectMaterialFilesConfiguration, type ProjectMaterialFilesDirectory, type ProjectMaterialFilesRelocationResult,
} from '../common/projectMaterialFiles.js';
import { stageProjectMaterialFiles } from './projectMaterialFilesRelocation.js';

/** A local capability scoped to Ash's project material paths. */
export class ProjectMaterialFilesChannel extends Disposable implements IServerChannel<string> {
	private readonly lifetime = this._register(new MutableDisposable<DisposableStore>());
	private current: { readonly root: URI; readonly channel: DiskFileSystemProviderChannel; } | undefined;
	private readonly operations = new Set<Promise<void>>();
	private relocation: DeferredPromise<void> | undefined;

	constructor(
		private readonly profile: URI,
		private readonly writableExtensions: readonly string[],
		private readonly acceptsContext: (context: string) => boolean,
		private readonly chooseDirectory: (context: string, defaultPath: string) => Promise<string | undefined>,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) { super(); }

	async call<T>(context: string, command: string, value: unknown, token = CancellationToken.None): Promise<T> {
		this.checkContext(context);
		if (command === 'relocate' && value === undefined) return await this.relocate(context, token) as T;
		if (!['stat', 'readFile', 'writeFile', 'delete'].includes(command) || !isRecord(value)) throw new TypeError('Invalid project file operation');
		const resource = this.parseResource(value.resource);
		if (command === 'writeFile') this.checkWriteOptions(resource, value.options);
		if (command === 'delete' && (value.mode !== 'fileOrEmptyDirectory' || value.missing !== 'ignore')) {
			throw new TypeError('Project file removal requires a single managed path');
		}
		using operation = await this.acquire(token);
		if (resource.authority !== this.directory().authority) await this.configuration.reloadConfiguration(ConfigurationTarget.USER_LOCAL);
		const { channel, target } = this.resolve(resource);
		return await channel.call(context, command, { ...value, resource: target.toString() }, token);
	}

	listen<T>(context: string, event: string, value?: unknown): Event<T> {
		this.checkContext(context);
		if (event === 'fileChange' || event === 'watch') return Event.None;
		if (event !== 'readFileStream' || !isRecord(value)) throw new TypeError('Invalid project file event');
		const resource = this.parseResource(value.resource);
		return (listener, thisArgs, disposables) => {
			const lifetime = new DisposableStore();
			const controller = new AbortController();
			lifetime.add(toDisposable(() => controller.abort()));
			if (Array.isArray(disposables)) disposables.push(lifetime);
			else disposables?.add(lifetime);
			void (async () => {
				lifetime.add(await this.acquire(controller.signal));
				if (lifetime.isDisposed) return;
				const { channel, target } = this.resolve(resource);
				lifetime.add(channel.listen<T>(context, event, { ...value, resource: target.toString() })(payload => {
					listener.call(thisArgs, payload);
					if (payload === 'end' || isRecord(payload) && 'error' in payload) lifetime.dispose();
				}));
			})().catch((error: unknown) => {
				if (!lifetime.isDisposed) listener.call(thisArgs, { error: { name: error instanceof Error ? error.name : 'Error', message: String(error) } } as T);
				lifetime.dispose();
			});
			return lifetime;
		};
	}

	private async acquire(token: CancellationToken | AbortSignal): Promise<IDisposable> {
		while (this.relocation) await raceCancellationError(this.relocation.p, token);
		throwIfCancelled(token);
		this.assertNotDisposed();
		const done = new DeferredPromise<void>();
		this.operations.add(done.p);
		return toDisposable(() => { this.operations.delete(done.p); void done.complete(); });
	}

	private async relocate(context: string, token: CancellationToken): Promise<ProjectMaterialFilesRelocationResult> {
		throwIfCancelled(token);
		const source = await this.reloadDirectory();
		const selected = await this.chooseDirectory(context, source.root.fsPath);
		if (selected === undefined) return { kind: 'unchanged' };
		if (!isAbsolute(selected) || selected.includes('\0')) throw new TypeError('Invalid project file destination');
		this.checkContext(context);
		throwIfCancelled(token);
		if (this.relocation) return { kind: 'sourceChanged' };
		const relocation = this.relocation = new DeferredPromise<void>();
		try {
			await raceCancellationError(Promise.all(this.operations), token);
			if (!sameDirectory(source, await this.reloadDirectory())) return { kind: 'sourceChanged' };
			const path = URI.file(selected).fsPath;
			const staged = await stageProjectMaterialFiles(source.root.fsPath, path, token);
			if (staged.kind !== 'staged') return { kind: staged.kind };
			try {
				throwIfCancelled(token);
				if (!sameDirectory(source, await this.reloadDirectory())) {
					await staged.discard();
					return { kind: 'sourceChanged' };
				}
				throwIfCancelled(token);
			} catch (error) {
				await staged.discard();
				throw error;
			}
			const setting: ProjectMaterialFilesConfiguration = { path, authority: source.authority };
			try {
				await this.configuration.updateValue(projectMaterialFilesLocation, setting, ConfigurationTarget.USER_LOCAL);
			} catch (error) {
				// A failed reload can follow a successful write. Keep both copies if the committed path is unknown.
				const current = await this.reloadDirectory().catch(() => undefined);
				if (!current || !sameDirectory(current, resolveProjectMaterialFilesDirectory(this.profile, setting))) {
					if (current && sameDirectory(current, source)) await staged.discard();
					throw error;
				}
			}
			return { kind: 'moved', path, cleanupComplete: await staged.retireSource() };
		} finally {
			this.relocation = undefined;
			await relocation.complete();
		}
	}

	private checkContext(context: string): void {
		this.assertNotDisposed();
		if (!this.acceptsContext(context)) throw new Error('Project files are unavailable in this window');
	}

	private checkWriteOptions(resource: URI, options: unknown): void {
		if (isRecord(options)) {
			const keyCount = Object.keys(options).length;
			if (options.create === true && options.overwrite === false && keyCount === 2) return;
			// Built-in editors may only replace the revision they opened.
			if (this.writableExtensions.includes(extname(resource.path).toLowerCase()) && options.create === false && options.overwrite === true
				&& keyCount === 3 && typeof options.expectedRevision === 'string' && /^[a-f0-9]{64}$/u.test(options.expectedRevision)) return;
		}
		throw new TypeError('Project file writes require a new copy or the expected revision of an editable file');
	}

	private directory(): ProjectMaterialFilesDirectory {
		return resolveProjectMaterialFilesDirectory(this.profile, this.configuration.getValue<ProjectMaterialFilesConfiguration>(projectMaterialFilesLocation));
	}

	private async reloadDirectory(): Promise<ProjectMaterialFilesDirectory> {
		await this.configuration.reloadConfiguration(ConfigurationTarget.USER_LOCAL);
		return this.directory();
	}

	private parseResource(value: unknown): URI {
		if (typeof value !== 'string' || value.length > 1024) throw new TypeError('Invalid project file resource');
		const resource = URI.parse(value);
		const [, project, file, name, extra] = resource.path.split('/');
		if (resource.scheme !== projectMaterialFilesScheme || resource.query || resource.fragment || extra !== undefined
			|| !isProjectMaterialFilesKey(project) || !isProjectMaterialFilesKey(file)
			|| !isProjectMaterialFilename(name)) throw new TypeError('Invalid project file path');
		return resource;
	}

	private resolve(resource: URI): { readonly channel: DiskFileSystemProviderChannel; readonly target: URI; } {
		const { root, authority } = this.directory();
		if (resource.authority !== authority) throw new CancellationError();
		if (this.current?.root.toString() !== root.toString()) {
			const resources = new DisposableStore();
			const provider = resources.add(new DiskFileSystemProvider([root]));
			this.current = { root, channel: resources.add(new DiskFileSystemProviderChannel(provider, root, root)) };
			this.lifetime.value = resources;
		}
		return { channel: this.current.channel, target: URI.joinPath(root, resource.path) };
	}
}

function sameDirectory(first: ProjectMaterialFilesDirectory, second: ProjectMaterialFilesDirectory): boolean {
	return first.authority === second.authority && first.root.toString() === second.root.toString();
}
