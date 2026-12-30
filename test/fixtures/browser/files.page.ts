import { CancellationTokenSource } from '../../../src/ash/base/common/cancellation.js';
import { TestWorkspaceTrustManagementService } from '../../../src/ash/workbench/test/common/workbenchTestServices.js';
import { BrowserLifecycleService } from '../../../src/ash/workbench/services/lifecycle/browser/lifecycleService.js';
import { LifecyclePhase } from '../../../src/ash/workbench/services/lifecycle/common/lifecycle.js';
import { BrowserStorageService } from '../../../src/ash/workbench/services/storage/browser/storageService.js';
import { NullLoggerService } from '../../../src/ash/platform/log/common/log.js';
import { migrateLegacyBrowserSettings } from '../../../src/ash/workbench/services/userData/browser/userDataInit.js';
import { AsyncDataTree } from '../../../src/ash/base/browser/ui/tree/asyncDataTree.js';
import { ExtensionResourceLoaderService } from '../../../src/ash/platform/extensionResourceLoader/browser/extensionResourceLoaderService.js';
import { addDisposableListener } from '../../../src/ash/base/browser/dom.js';
import { IndexedDB, DBClosedError } from '../../../src/ash/base/browser/indexedDB.js';
import { streamToBuffer } from '../../../src/ash/base/common/buffer.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../../src/ash/base/common/lifecycle.js';
import { InstantiationService } from '../../../src/ash/platform/instantiation/common/instantiationService.js';
import { IFileService } from '../../../src/ash/platform/files/common/files.js';
import { FileService } from '../../../src/ash/platform/files/common/fileService.js';
import { BinaryResourceDiffEditor } from '../../../src/ash/workbench/browser/parts/editor/binaryDiffEditor.js';
import { EditorResourceAccessor, SideBySideEditor } from '../../../src/ash/workbench/common/editor.js';
import { createBinaryDiffEditorInput } from '../../../src/ash/workbench/common/editor/diffEditorInput.js';
import { EditorInputSerializers } from '../../../src/ash/workbench/services/editor/common/editorInputSerializer.js';
import { URI } from '../../../src/ash/base/common/uri.js';
import { Schemas } from '../../../src/ash/base/common/network.js';
import { IndexedDBFileSystemProvider } from '../../../src/ash/platform/files/browser/indexedDBFileSystemProvider.js';
import { HTMLFileSystemProvider } from '../../../src/ash/platform/files/browser/htmlFileSystemProvider.js';
import { Emitter, Event } from '../../../src/ash/base/common/event.js';
import { TextModel } from '../../../src/ash/editor/common/model/textModel.js';
import { ITextModelService } from '../../../src/ash/editor/common/services/resolverService.js';
import { registerCodeEditorServices } from '../../../src/ash/editor/test/browser/testCodeEditor.js';
import { CODE_EDITOR_ID, TextResourceEditor } from '../../../src/ash/workbench/browser/parts/editor/textResourceEditor.js';
import { matchCodeEditor } from '../../../src/ash/workbench/contrib/codeEditor/browser/codeEditorInput.js';
import type { ITextResourceStore } from '../../../src/ash/workbench/services/textmodelResolver/common/textResourceStore.js';
import { EditorPart } from '../../../src/ash/workbench/browser/parts/editor/editorPart.js';
import { EditorPaneRegistry } from '../../../src/ash/workbench/browser/editor.js';
import { binaryDiffEditorDescriptor } from '../../../src/ash/workbench/browser/parts/editor/binaryDiffEditor.js';
import { createTestFileService, createTestEditorServices, registerTestComponentServices } from '../../../src/ash/workbench/test/common/testEditorServices.js';
import { WebWorkerExtensionHost } from '../../../src/ash/workbench/services/extensions/browser/webWorkerExtensionHost.js';
import { createDisconnectedExtensionHostApi } from '../../../src/ash/platform/extensions/browser/extensionHostApi.js';
import { ICommandService } from '../../../src/ash/platform/commands/common/commands.js';
import { IAppServerApi } from '../../../src/ash/platform/agentHost/common/appServerApi.js';
import { IWorkspaceContextService } from '../../../src/ash/platform/workspace/common/workspace.js';
import { TestWorkspaceService } from '../../../src/ash/workbench/services/configuration/test/common/testServices.js';
import { BulkEditTestServices, createTestWorkingCopyFileService, MemoryFileService } from '../../../src/ash/workbench/contrib/bulkEdit/test/browser/bulkEditTestServices.js';
import { BulkEditService } from '../../../src/ash/workbench/contrib/bulkEdit/browser/bulkEditService.js';
import { BrowserTextModelService } from '../../../src/ash/workbench/services/textmodelResolver/browser/browserTextModelService.js';
import { BrowserTextResourceStore } from '../../../src/ash/workbench/contrib/codeEditor/browser/browserTextResourceStore.js';
import { createTestTextFileService } from '../../../src/ash/workbench/test/common/testEditorServices.js';
import { TestUriIdentityServices } from '../../../src/ash/platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { Range } from '../../../src/ash/editor/common/core/range.js';
import { DeferredPromise } from '../../../src/ash/base/common/async.js';
import { isCancellationError } from '../../../src/ash/base/common/errors.js';
import { ILanguagePackService } from '../../../src/ash/platform/languagePacks/common/languagePacks.js';
import { createEmptyTestLanguagePacks } from '../../../src/ash/workbench/services/localization/test/common/localizationTestUtils.js';
import { IExtensionApi } from '../../../src/ash/platform/extensions/common/extensionApi.js';
import { createBuiltinExtensionFixture } from './builtinExtensionsFixture.js';
import { createExtensionHostInitialization } from '../../../src/ash/workbench/services/extensions/common/extensionHostProtocol.js';
import { InMemoryConfigurationService } from '../../../src/ash/platform/configuration/common/inMemoryConfigurationService.js';

const provider = await IndexedDBFileSystemProvider.create(indexedDB, Schemas.vscodeUserData);
const files = new FileService();
const registration = files.registerProvider(Schemas.vscodeUserData, provider);
const resource = URI.from({ scheme: Schemas.vscodeUserData, path: '/user/test.jsonc' });
let changes = 0;
const listener = files.onDidChangeFiles(() => changes++);
window.addEventListener('pagehide', () => { listener.dispose(); registration.dispose(); files.dispose(); provider.dispose(); }, { once: true });
const binaryResources = new DisposableStore();
window.addEventListener('pagehide', () => binaryResources.dispose(), { once: true });
let comparisonGroups: EditorPart | undefined;
let comparisonChanges: Emitter<void> | undefined;
let originalName = 'Before';
let textGroups: EditorPart | undefined;
let sharedText: TextModel | undefined;
let textResolutions = 0;
const browserWatchResources = new DisposableStore();
const browserWatchShutdown = addDisposableListener(window, 'pagehide', () => {
	browserWatchResources.dispose();
	browserWatchShutdown.dispose();
}, { once: true });
let browserFolder: FileSystemDirectoryHandle;
let browserFiles: FileService;
let browserProvider: HTMLFileSystemProvider;
let browserWatch: DisposableStore;
let firstBrowserWatch: IDisposable;
let browserWatchRoot: URI;
const browserWatchEvents: (string[] | null)[] = [];
interface ObservationRecord {
	readonly type: string;
	readonly relativePathComponents: string[];
	readonly relativePathMovedFrom?: string[];
}
const observations: { callback: (records: ObservationRecord[]) => void; disconnected: number; recursive: boolean | undefined; }[] = [];
let finishObservation: (() => void) | undefined;
let permissionQueries = 0;
let permissionRequests = 0;
const foregroundSubscriptions = new Set<EventListenerOrEventListenerObject>();

function trackForegroundListeners(target: EventTarget, eventType: string): void {
	const add = target.addEventListener;
	const remove = target.removeEventListener;
	const addDescriptor = Object.getOwnPropertyDescriptor(target, 'addEventListener');
	const removeDescriptor = Object.getOwnPropertyDescriptor(target, 'removeEventListener');
	Object.defineProperty(target, 'addEventListener', {
		configurable: true,
		value: function (this: EventTarget, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void {
			if (type === eventType) foregroundSubscriptions.add(listener);
			add.call(this, type, listener, options);
		},
	});
	Object.defineProperty(target, 'removeEventListener', {
		configurable: true,
		value: function (this: EventTarget, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void {
			if (type === eventType) foregroundSubscriptions.delete(listener);
			remove.call(this, type, listener, options);
		},
	});
	browserWatchResources.add(toDisposable(() => {
		if (addDescriptor) Object.defineProperty(target, 'addEventListener', addDescriptor);
		else Reflect.deleteProperty(target, 'addEventListener');
		if (removeDescriptor) Object.defineProperty(target, 'removeEventListener', removeDescriptor);
		else Reflect.deleteProperty(target, 'removeEventListener');
	}));
}

const textInput = { resource: URI.parse('review:/content.txt'), label: 'Provider text', languageId: 'plaintext' };
const integration = {
	async migrateSettings(scenario: 'absent' | 'legacy' | 'equal' | 'conflict' | 'invalid' | 'interrupted') {
		const settings = URI.from({ scheme: Schemas.vscodeUserData, path: '/user/settings.json' });
		const source = '// retain this comment\n{ "editor.fontSize": 19, }\n';
		const legacy = { key: 'settings.json', revision: 7, document: { version: 1, source: scenario === 'invalid' ? '{ broken' : source } };
		const open = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
			const request = indexedDB.open('ash-configuration', 1);
			request.onupgradeneeded = () => request.result.createObjectStore('resources', { keyPath: 'key' });
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const readLegacy = async (): Promise<unknown[]> => {
			const database = await open();
			try {
				return await new Promise((resolve, reject) => {
					const transaction = database.transaction('resources', 'readonly');
					const request = transaction.objectStore('resources').getAll();
					request.onsuccess = () => resolve(request.result);
					request.onerror = () => reject(request.error);
				});
			} finally { database.close(); }
		};
		if (scenario !== 'absent') {
			const database = await open();
			try {
				await new Promise<void>((resolve, reject) => {
					const transaction = database.transaction('resources', 'readwrite');
					transaction.objectStore('resources').put(legacy);
					transaction.objectStore('resources').put({ key: 'unrelated', value: 'keep' });
					transaction.oncomplete = () => resolve();
					transaction.onerror = () => reject(transaction.error);
				});
			} finally { database.close(); }
		}
		if (['absent', 'equal', 'conflict'].includes(scenario)) {
			await files.createDirectory(URI.joinPath(settings, '..'));
			await files.writeFile({ resource: settings, content: scenario === 'equal' ? '{ "editor.fontSize": 19 }' : '{ "editor.fontSize": 23 }' });
		}
		let reads = 0;
		const controlledProvider = new Proxy(provider, {
			get(target, key) {
				if (key === 'readFile') return async (resource: URI) => {
					if (scenario === 'interrupted' && ++reads === 2) throw new Error('interrupted after durable target');
					return target.readFile(resource);
				};
				const value = Reflect.get(target, key);
				return typeof value === 'function' ? value.bind(target) : value;
			},
		});
		let error: string | undefined;
		try { await migrateLegacyBrowserSettings(indexedDB, controlledProvider, settings); }
		catch (failure) { error = String(failure); }
		const retainedOnFailure = scenario === 'interrupted' ? (await readLegacy()).some(record => (record as { key: string; }).key === 'settings.json') : undefined;
		if (scenario === 'interrupted') await migrateLegacyBrowserSettings(indexedDB, provider, settings);
		if (['legacy', 'equal', 'interrupted'].includes(scenario)) await migrateLegacyBrowserSettings(indexedDB, provider, settings);
		let target: string | undefined;
		try { target = (await files.readFile(settings)).content; } catch { /* Invalid legacy data never creates a target. */ }
		const records = scenario === 'absent' ? undefined : await readLegacy();
		const absentDatabase = scenario === 'absent' ? !(await indexedDB.databases()).some(database => database.name === 'ash-configuration') : undefined;
		return { target, records, error, retainedOnFailure, absentDatabase };
	},

	async treeFocusAndRestore() {
		const host = document.createElement('div');
		host.style.cssText = 'height: 66px; width: 240px;';
		document.body.append(host);
		const root = { id: 'root', children: true };
		const folder = { id: 'folder', children: true };
		const entries = Array.from({ length: 100 }, (_, index) => ({ id: `file${index}`, children: false }));
		const source = { hasChildren: (item: typeof root) => item.children, getChildren: async (item: typeof root) => item === root ? [folder] : entries };
		const options = { getHeight: () => 22, identityProvider: { getId: (item: typeof root) => item.id }, renderElement: (item: typeof root) => Object.assign(document.createElement('span'), { textContent: item.id }) };
		using first = new AsyncDataTree(host, source, options);
		await first.setInput(root);
		await first.expand(folder);
		first.setFocus(entries[80]!);
		first.setSelection([entries[80]!]);
		const beforeReveal = first.scrollTop;
		first.reveal(entries[80]!, 0.5);
		const saved = first.getViewState();
		first.domNode.remove();
		using second = new AsyncDataTree(host, source, options);
		await second.setInput(root, saved);
		const restored = second.getViewState();
		second.setFocus(entries[0]!);
		second.setSelection([entries[0]!]);
		const afterSelection = second.scrollTop;
		host.remove();
		return { beforeReveal, saved, restored, afterSelection };
	},
	async cancelBrowserReplacement(): Promise<{ settledBeforeRelease: boolean; cancelled: boolean; disk: string; }> {
		const name = 'cancel-replacement.txt';
		await integration.changeBrowserFile(name, 'original');
		const handle = await browserFolder.getFileHandle(name);
		const prototype: FileSystemFileHandle = Object.getPrototypeOf(handle);
		const createWritable = prototype.createWritable;
		const started = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		let intercept = true;
		// Pause a real storage commit so cancellation lands while the provider still owns the stream.
		prototype.createWritable = async function (options) {
			const writer = await createWritable.call(this, options);
			if (this.name === name && intercept) {
				intercept = false;
				const close = writer.close.bind(writer);
				writer.close = async () => { await started.complete(); await release.p; await close(); };
			}
			return writer;
		};
		try {
			using identity = new TestUriIdentityServices();
			using service = createTestTextFileService(browserFiles);
			using models = identity.createInstance(BrowserTextModelService, new BrowserTextResourceStore(service), {});
			using fixture = new BulkEditTestServices([]);
			using workingCopyFiles = createTestWorkingCopyFileService(identity, fixture.workingCopies, browserFiles);
			using bulk = new BulkEditService(models, fixture.workingCopies, browserFiles, fixture.configuration, fixture.dialogs, workingCopyFiles);
			using controller = new CancellationTokenSource();
			let settled = false;
			const replacing = bulk.apply({ edits: [{ resource: browserWatchRoot.joinPathSegment(name), textEdit: { range: new Range(1, 1, 1, 9), text: 'replacement' } }] }, { token: controller.token });
			const result = replacing.then(() => { settled = true; return false; }, error => { settled = true; if (!isCancellationError(error)) throw error; return true; });
			await started.p;
			controller.cancel();
			await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
			const settledBeforeRelease = settled;
			await release.complete();
			const cancelled = await result;
			return { settledBeforeRelease, cancelled, disk: await (await handle.getFile()).text() };
		} finally {
			await release.complete();
			prototype.createWritable = createWritable;
		}
	},
	async readBrowserStream(name: string, position: number, length: number): Promise<number[]> {
		const content = await browserFiles.readFileStream(browserWatchRoot.joinPathSegment(name), { position, length });
		try { return [...(await streamToBuffer(content.value)).buffer]; }
		finally { content.value.destroy(); }
	},
	async abortDatabaseWrite(): Promise<{ pendingBefore: boolean; pendingAfter: boolean; rejected: boolean; persisted: boolean; closed: boolean; }> {
		const name = `ash-files-close-${crypto.randomUUID()}`;
		const database = await IndexedDB.create(name, 1, ['files']);
		const write = database.runInTransaction('files', 'readwrite', store => store.put('uncommitted', 'key'));
		const pendingBefore = database.hasPendingTransactions();
		database.close();
		const rejected = await write.then(() => false, () => true);
		const closed = await database.runInTransaction('files', 'readonly', store => store.get('key')).then(() => false, error => error instanceof DBClosedError);
		const reopened = await IndexedDB.create(name, 1, ['files']);
		try {
			const value = await reopened.runInTransaction('files', 'readonly', store => store.get('key'));
			return { pendingBefore, pendingAfter: database.hasPendingTransactions(), rejected, persisted: value !== undefined, closed };
		} finally {
			reopened.close();
			indexedDB.deleteDatabase(name);
		}
	},
	get changes(): number { return changes; },
	async prepareBrowserWatch(mode: 'unavailable' | 'available' | 'rejected' | 'pending' | 'real', recursive = true, excludes: string[] = []): Promise<string> {
		browserWatchResources.clear();
		if (foregroundSubscriptions.size !== 0) throw new Error('Previous watches leaked foreground listeners');
		browserWatchEvents.length = 0;
		observations.length = 0;
		finishObservation = undefined;
		permissionQueries = 0;
		permissionRequests = 0;
		trackForegroundListeners(window, 'focus');
		trackForegroundListeners(document, 'visibilitychange');
		const descriptor = Object.getOwnPropertyDescriptor(window, 'FileSystemObserver');
		if (mode !== 'real') {
			Object.defineProperty(window, 'FileSystemObserver', {
				configurable: true,
				value: mode === 'unavailable' ? undefined : class {
					private readonly observation: typeof observations[number];
					constructor(callback: (records: ObservationRecord[]) => void) {
						this.observation = { callback, disconnected: 0, recursive: undefined };
						observations.push(this.observation);
					}
					async observe(_handle: FileSystemHandle, options: { recursive: boolean; }): Promise<void> {
						this.observation.recursive = options.recursive;
						if (mode === 'rejected') throw new DOMException('Observation unavailable', 'NotSupportedError');
						if (mode === 'pending') await new Promise<void>(resolve => { finishObservation = resolve; });
					}
					disconnect(): void { this.observation.disconnected++; }
				},
			});
			browserWatchResources.add(toDisposable(() => {
				if (descriptor) Object.defineProperty(window, 'FileSystemObserver', descriptor);
				else Reflect.deleteProperty(window, 'FileSystemObserver');
			}));
		}
		browserFolder = await (await navigator.storage.getDirectory()).getDirectoryHandle(`watch-${crypto.randomUUID()}`, { create: true });
		browserProvider = browserWatchResources.add(new HTMLFileSystemProvider(indexedDB, window));
		browserWatchRoot = await browserProvider.registerDirectoryHandle(browserFolder);
		browserFiles = browserWatchResources.add(new FileService());
		browserWatchResources.add(browserFiles.registerProvider(Schemas.file, browserProvider));
		browserWatchResources.add(browserFiles.onDidChangeFiles(event => {
			browserWatchEvents.push(event.resources?.map(resource => resource.toString()) ?? null);
		}));
		browserWatch = browserWatchResources.add(new DisposableStore());
		firstBrowserWatch = browserWatch.add(browserFiles.watch(browserWatchRoot, { recursive, excludes }));
		browserWatch.add(browserFiles.watch(browserWatchRoot, { recursive, excludes }));
		return browserWatchRoot.toString();
	},
	get browserWatchEvents(): (string[] | null)[] { return browserWatchEvents; },
	get observations(): { disconnected: number; recursive: boolean | undefined; }[] {
		return observations.map(({ disconnected, recursive }) => ({ disconnected, recursive }));
	},
	get permissionQueries(): number { return permissionQueries; },
	get permissionRequests(): number { return permissionRequests; },
	get foregroundSubscriptions(): number { return foregroundSubscriptions.size; },
	setBrowserPermission(permission: PermissionState): void {
		const query = Object.getOwnPropertyDescriptor(browserFolder, 'queryPermission');
		const request = Object.getOwnPropertyDescriptor(browserFolder, 'requestPermission');
		Object.defineProperty(browserFolder, 'queryPermission', { configurable: true, value: async () => { permissionQueries++; return permission; } });
		Object.defineProperty(browserFolder, 'requestPermission', { configurable: true, value: async () => { permissionRequests++; throw new Error('Background permission request'); } });
		browserWatchResources.add(toDisposable(() => {
			if (query) Object.defineProperty(browserFolder, 'queryPermission', query);
			else Reflect.deleteProperty(browserFolder, 'queryPermission');
			if (request) Object.defineProperty(browserFolder, 'requestPermission', request);
			else Reflect.deleteProperty(browserFolder, 'requestPermission');
		}));
	},
	clearBrowserEvents(): void { browserWatchEvents.length = 0; },
	emitObservation(index: number, records: ObservationRecord[]): void { observations[index]!.callback(records); },
	finishObservation(): void { finishObservation!(); },
	closeBrowserWatch(): void { browserWatch.dispose(); },
	releaseFirstBrowserWatch(): void { firstBrowserWatch.dispose(); },
	closeBrowserProvider(): void { browserProvider.dispose(); },
	async changeBrowserFile(name: string, content: string | null): Promise<void> {
		if (content === null) await browserFolder.removeEntry(name);
		else {
			const file = await browserFolder.getFileHandle(name, { create: true });
			const writer = await file.createWritable();
			await writer.write(content);
			await writer.close();
		}
	},
	readBrowserFile: async (name: string): Promise<string> => (await browserFiles.readFile(browserWatchRoot.joinPathSegment(name))).content,
	async offlineExtensionFolders(): Promise<unknown> {
		using lifetime = new DisposableStore();
		const browserRoot = resource.with({ path: '/offline-project' });
		const backendRoot = URI.file('/disconnected-workspace');
		const unknownRoot = URI.parse('unregistered:///workspace');
		await files.createDirectory(browserRoot);
		lifetime.add(files.registerProvider(Schemas.file, new MemoryFileService([])));
		const services = lifetime.add(new InstantiationService());
		services.registerInstance(ILanguagePackService, createEmptyTestLanguagePacks());
		services.registerInstance(IExtensionApi, createBuiltinExtensionFixture());
		services.registerInstance(IFileService, files);
		services.registerInstance(ICommandService, {
			_serviceBrand: undefined,
			onWillExecuteCommand: Event.None, onDidExecuteCommand: Event.None,
			executeCommand: async () => { throw new Error('Unexpected extension command'); },
		});
		services.registerInstance(IAppServerApi, { _serviceBrand: undefined, isAvailable: true,
			connectionGeneration: 0,
			getConnectionState: async () => 'stopped', getSlashCommands: async () => [], onConnectionState: () => toDisposable(() => { }),
		});
		services.registerInstance(IWorkspaceContextService, lifetime.add(new TestWorkspaceService({
			id: 'offline-folders', folders: [browserRoot, backendRoot, unknownRoot].map((uri, index) => ({ uri, index, id: String(index), name: `Root ${index}` })),
		})));
		const storage = lifetime.add(new BrowserStorageService({ ownerWindow: window, workspaceId: 'offline-folders', flushInterval: 0 }));
		const lifecycle = lifetime.add(new BrowserLifecycleService({ ownerWindow: window, onError: error => console.error(error) }, new NullLoggerService(), storage));
		lifecycle.phase = LifecyclePhase.Eventually;
		const host = lifetime.add(new WebWorkerExtensionHost({
			_serviceBrand: undefined,
			list: async () => ({
				generation: 1, diagnostics: [], extensions: [{
					id: 'offline-folders', name: 'folders', publisher: 'test', displayName: 'Folders', version: '1', sourceKind: 'builtIn',
					manifestJson: JSON.stringify({ browser: 'main.js' }), manifestSha256: `sha256:${'a'.repeat(64)}`, packageSha256: `sha256:${'b'.repeat(64)}`,
				}]
			}),
			resources: new ExtensionResourceLoaderService(async () => new TextEncoder().encode(`
				export function activate() { return [{ kind: 'command', registrationId: 'folders', command: 'folders', title: 'Folders' }]; }
				export function invoke() { return globalThis.__ashInitialization.workspaceFolders.map(folder => folder.uri); }
			`)),
		}, { _serviceBrand: undefined, extensionHost: createDisconnectedExtensionHostApi(operation => { throw new Error(`Unexpected remote operation ${operation}`); }) }, services, lifetime.add(new TestWorkspaceTrustManagementService()), lifecycle));
		using configuration = new InMemoryConfigurationService();
		const handler = host.registerClientHandler(async operation => {
			if (!operation || typeof operation !== 'object' || !('operation' in operation) || operation.operation !== 'readInitialization') throw new Error('Unexpected offline client operation');
			return { result: 'initialization', initialization: createExtensionHostInitialization(services.get(IWorkspaceContextService), configuration) };
		});
		lifetime.add(toDisposable(() => handler.dispose()));
		const runtime = (await host.reconcile('refresh')).extensions[0]!;
		if (runtime.lifecycle !== 'ready') throw new Error(`Extension activation failed: ${JSON.stringify(runtime.failure)}`);
		return await host.invoke({
			extensionId: runtime.id, activationGeneration: runtime.activationGeneration, incarnation: runtime.incarnation!,
			registrationId: 'folders', operation: 'command', payload: null, deadlineUnixMillis: Date.now() + 5_000
		}, new AbortController().signal);
	},
	async showBinaryComparison(restored: boolean): Promise<{ primary: string; secondary: string; }> {
		binaryResources.clear();
		const files = binaryResources.add(await IndexedDBFileSystemProvider.create(indexedDB, Schemas.file));
		const before = URI.file('/binary/before.bin');
		const after = URI.file('/binary/after.bin');
		if (!restored) {
			await files.writeFile(before, new Uint8Array([0x48, 0x69]), { create: true, overwrite: false });
			await files.writeFile(after, new Uint8Array([0x48, 0x69, 0x00, 0xff]), { create: true, overwrite: false });
			const input = createBinaryDiffEditorInput({ resource: before }, { resource: after }, 'Review bytes');
			localStorage.setItem('binary-comparison', JSON.stringify(EditorInputSerializers.serialize(input)));
		}
		const input = EditorInputSerializers.deserialize(JSON.parse(localStorage.getItem('binary-comparison')!));
		const services = binaryResources.add(new InstantiationService());
		services.registerSingleton(IFileService, () => createTestFileService(files));
		registerTestComponentServices(services);
		registerCodeEditorServices(services);
		const pane = binaryResources.add(services.createInstance(BinaryResourceDiffEditor));
		const container = document.createElement('div');
		container.id = 'binary-comparison';
		container.style.width = '640px';
		container.style.height = '480px';
		document.body.append(container);
		binaryResources.add(toDisposable(() => container.remove()));
		pane.create(container);
		await pane.setInput(input, new AbortController().signal);
		pane.layout({ width: 640, height: 480 });
		pane.focus();
		const sides = EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.BOTH }) as { primary: URI; secondary: URI; };
		return { primary: sides.primary.path, secondary: sides.secondary.path };
	},
	async showComparisonGroups(restored: boolean): Promise<void> {
		binaryResources.clear();
		const files = binaryResources.add(await IndexedDBFileSystemProvider.create(indexedDB, Schemas.file));
		const originalResource = URI.file('/binary/before.bin');
		const modifiedResource = URI.file('/binary/after.bin');
		comparisonChanges = binaryResources.add(new Emitter<void>());
		originalName = 'Before';
		const original = { resource: originalResource, get label() { return originalName; }, onDidChangeLabel: comparisonChanges.event };
		const input = restored
			? binaryResources.add(EditorInputSerializers.deserialize(JSON.parse(localStorage.getItem('comparison-groups')!)) as ReturnType<typeof createBinaryDiffEditorInput>)
			: binaryResources.add(createBinaryDiffEditorInput(original, { resource: modifiedResource, label: 'After' }));
		if (!restored) {
			await files.writeFile(originalResource, new Uint8Array([0x48, 0x69]), { create: true, overwrite: false });
			await files.writeFile(modifiedResource, new Uint8Array([0x48, 0x69, 0xff]), { create: true, overwrite: false });
		}
		const parent = binaryResources.add(new InstantiationService());
		parent.registerSingleton(IFileService, () => createTestFileService(files));
		const services = binaryResources.add(createTestEditorServices(undefined, parent));
		registerCodeEditorServices(services);
		const registry = new EditorPaneRegistry();
		registry.registerEditorPane(binaryDiffEditorDescriptor());
		const container = document.createElement('div');
		container.id = 'comparison-groups';
		document.body.append(container);
		binaryResources.add(toDisposable(() => container.remove()));
		comparisonGroups = binaryResources.add(registerTestComponentServices(services).createInstance(EditorPart, container, { registry }));
		comparisonGroups.layout({ width: 960, height: 480 });
		await comparisonGroups.openEditor(input);
		if (!restored) await comparisonGroups.openEditor(input, {}, 'sideGroup');
	},
	renameComparison(name: string): void {
		originalName = name;
		comparisonChanges!.fire();
	},
	async closeFirstComparisonGroup(): Promise<void> {
		const group = comparisonGroups!.groups[0]!;
		await group.closeEditor(group.activeInput!);
	},
	async saveAndCloseComparisons(): Promise<boolean> {
		localStorage.setItem('comparison-groups', JSON.stringify(EditorInputSerializers.serialize(comparisonGroups!.activeInput!)));
		await comparisonGroups!.closeAllEditors();
		return comparisonChanges!.hasListeners();
	},
	async showTextGroups(): Promise<void> {
		binaryResources.clear();
		textResolutions = 0;
		const services = binaryResources.add(createTestEditorServices());
		registerCodeEditorServices(services);
		binaryResources.add(services.get(ITextModelService).registerTextModelContentProvider('review', {
			provideTextContent: async () => {
				textResolutions++;
				if (!sharedText || sharedText.isDisposed()) sharedText = new TextModel('Provider content');
				return sharedText;
			},
		}));
		binaryResources.add(toDisposable(() => sharedText?.dispose()));
		const store: ITextResourceStore = {
			onDidChange: Event.None,
			resolve: async request => ({ resource: request.resource, text: '', revision: undefined }),
			save: async () => { throw new Error('Provider content is read-only'); },
		};
		const registry = new EditorPaneRegistry();
		binaryResources.add(registry.registerEditorPane({
			id: CODE_EDITOR_ID,
			name: 'Text editor',
			canOpen: matchCodeEditor,
			create: options => options.instantiationService!.createInstance(TextResourceEditor, store, {}),
		}));
		const container = document.createElement('div');
		container.id = 'text-groups';
		document.body.append(container);
		binaryResources.add(toDisposable(() => container.remove()));
		textGroups = binaryResources.add(registerTestComponentServices(services).createInstance(EditorPart, container, { registry }));
		textGroups.layout({ width: 960, height: 480 });
		await textGroups.openEditor(textInput);
		await textGroups.openEditor(textInput, {}, 'sideGroup');
	},
	getTextState(): { disposed: boolean; resolutions: number; values: string[]; sameModel: boolean; } {
		const panes = textGroups!.groups.map(group => group.activePane).filter((pane): pane is TextResourceEditor => pane instanceof TextResourceEditor);
		return {
			disposed: sharedText!.isDisposed(),
			resolutions: textResolutions,
			values: panes.map(pane => pane.getValue()),
			sameModel: panes.every(pane => pane.getControl()!.getModel() === sharedText),
		};
	},
	async closeFirstTextGroup(): Promise<void> {
		const group = textGroups!.groups[0]!;
		await group.closeEditor(group.activeInput!);
		sharedText!.setValue('Remaining view');
	},
	async closeTextGroups(): Promise<void> {
		await textGroups!.closeAllEditors();
	},
	async reopenText(): Promise<void> {
		await textGroups!.openEditor(textInput);
	},
	read: () => files.readFile(resource),
	readBytes: async (name: string): Promise<number[]> => Array.from((await files.readFileBytes(URI.joinPath(resource, '..', name))).bytes),
	async importBytes(name: string, bytes: number[]): Promise<string> {
		try { await files.writeFileBytes(URI.joinPath(resource, '..', name), new Uint8Array(bytes)); return 'saved'; }
		catch (error) { return error instanceof Error ? error.message : String(error); }
	},
	async write(content: string, expectedRevision?: string): Promise<string> {
		try { await files.writeFile({ resource, content, expectedRevision }); return 'saved'; }
		catch (error) { return error instanceof Error ? error.name : String(error); }
	},
	async listDrafts(path: string) {
		return (await provider.readDirectory(resource.with({ path }))).map(entry => [entry.name, entry.kind]);
	},
	async writeNestedDraft() {
		const folder = resource.with({ path: '/user/drafts/sheets' });
		const file = folder.joinPathSegment('book.json');
		const all = IDBObjectStore.prototype.getAll;
		let scans = 0;
		try {
			IDBObjectStore.prototype.getAll = function (...args) {
				scans++;
				return all.apply(this, args);
			};
			await files.createDirectory(folder);
			const first = await files.writeFile({ resource: file, content: 'one' });
			await files.writeFile({ resource: file, content: 'two', expectedRevision: first.revision });
			await files.readDirectory(folder);
		} finally {
			IDBObjectStore.prototype.getAll = all;
		}
		const blocked = await files.delete(folder, 'error', 'fileOrEmptyDirectory').then(() => false, () => true);
		const actual = (await files.readFile(file)).content;
		await files.delete(folder, 'error', 'recursive');
		const removed = await files.readFile(file).then(() => false, () => true);
		return { scans, blocked, actual, removed };
	},
	async copyAndRename(): Promise<string[]> {
		const copy = URI.joinPath(resource, '../copy.jsonc');
		const moved = resource.with({ path: '/user/moved.jsonc' });
		await files.copy(resource, copy);
		await files.rename(copy, moved, 'error');
		const contents = [(await files.readFile(resource)).content, (await files.readFile(moved)).content];
		await files.delete(moved, 'error', 'fileOrEmptyDirectory');
		return contents;
	},
};

declare global { interface Window { ashFilesIntegration: typeof integration; } }
window.ashFilesIntegration = integration;
