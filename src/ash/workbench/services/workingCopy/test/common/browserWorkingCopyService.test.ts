import { IWorkingCopyBackupService, InMemoryWorkingCopyBackupService } from '../../common/workingCopyBackupService.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { IWorkingCopyEditorService, WorkingCopyEditorService } from '../../common/workingCopyEditorService.js';
import { IWorkingCopyBackupRestorer, WorkingCopyBackupRestorer } from '../../common/workingCopyBackupTracker.js';
import { IWorkingCopyService } from '../../common/workingCopyService.js';
import { WorkingCopyFileService } from '../../common/workingCopyFileService.js';
import { TestUriIdentityServices } from '../../../../../platform/uriIdentity/test/common/uriIdentityTestServices.js';
import assert from 'node:assert/strict';
import { test, suiteTeardown } from 'mocha';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { BrowserWorkingCopyService } from '../../browser/browserWorkingCopyService.js';
import type { IWorkingCopy } from '../../common/workingCopy.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService, FileSystemProviderCapabilities } from '../../../../../platform/files/common/files.js';
import { MemoryFileService } from '../../../../contrib/bulkEdit/test/browser/bulkEditTestServices.js';

const uriIdentityServices = new TestUriIdentityServices();
suiteTeardown(() => uriIdentityServices.dispose());

test('BrowserWorkingCopyService indexes and unregisters format-specific copies', () => {
	using service = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	using copy = new FakeWorkingCopy(URI.file('C:\\project\\paper.ash-academy'));
	const registered: IWorkingCopy[] = [];
	const unregistered: IWorkingCopy[] = [];
	using registeredListener = service.onDidRegister(value => registered.push(value));
	using unregisteredListener = service.onDidUnregister(value => unregistered.push(value));

	using registration = service.register(copy);
	assert.deepEqual(service.get(copy.resource), [copy]);
	assert.deepEqual(registered, [copy]);

	using otherFormat = new FakeWorkingCopy(copy.resource);
	using otherRegistration = service.register(otherFormat);
	assert.deepEqual(service.get(copy.resource), [copy, otherFormat]);
	registration.dispose();
	assert.deepEqual(service.get(copy.resource), [otherFormat]);
	otherRegistration.dispose();
	assert.deepEqual(service.get(copy.resource), []);
	assert.deepEqual(unregistered, [copy, otherFormat]);
});

test('BrowserWorkingCopyService publishes every working copy dirty state change', () => {
	using service = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	using first = new FakeWorkingCopy(URI.file('C:\\project\\first.ts'));
	using second = new FakeWorkingCopy(URI.file('C:\\project\\second.ts'));
	const changes: boolean[] = [];
	using listener = service.onDidChangeDirty(() => changes.push(service.hasDirty));
	using firstRegistration = service.register(first);
	using secondRegistration = service.register(second);

	first.setDirty(true);
	second.setDirty(true);
	first.setDirty(false);
	second.setDirty(false);

	assert.deepEqual(changes, [true, true, true, false]);
});

test('BrowserWorkingCopyService reports initially dirty registrations and removal', () => {
	using service = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	using copy = new FakeWorkingCopy(URI.file('C:\\project\\draft.ts'));
	copy.setDirty(true);
	const changes: boolean[] = [];
	using listener = service.onDidChangeDirty(() => changes.push(service.hasDirty));
	const registration = service.register(copy);
	registration.dispose();
	assert.deepEqual(changes, [true, false]);
});

test('file aliases find every format-specific working copy and unregister through their original lifetime', () => {
	using files = new FileService();
	const provider = new class extends MemoryFileService {
		public override capabilities = FileSystemProviderCapabilities.FileReadWrite;
	}([]);
	using registeredProvider = files.registerProvider('file', provider);
	using services = new TestUriIdentityServices(files);
	using copies = services.createInstance(BrowserWorkingCopyService);
	using first = new FakeWorkingCopy(URI.file('/workspace/Main.txt'));
	using second = new FakeWorkingCopy(URI.file('/workspace/MAIN.txt'));
	const firstRegistration = copies.register(first);
	using secondRegistration = copies.register(second);
	first.setDirty(true);
	assert.deepEqual(copies.get(URI.file('/workspace/main.txt')), [first, second]);
	assert.equal(copies.hasDirty, true);
	assert.throws(() => copies.register(first), /already registered/);
	registeredProvider.dispose();
	using replacement = files.registerProvider('file', new MemoryFileService([]));
	assert.deepEqual(copies.get(first.resource), [first]);
	assert.deepEqual(copies.get(second.resource), [second]);
	firstRegistration.dispose();
	assert.deepEqual([copies.get(first.resource), copies.hasDirty], [[], false]);
});

test('working-copy file participants prepare before mutations and complete only committed moves and deletes', async () => {
	using services = new TestUriIdentityServices();
	using copies = services.createInstance(BrowserWorkingCopyService);
	services.registerInstance(IWorkingCopyService, copies);
	const source = URI.file('/workspace/source');
	const target = URI.file('/workspace/target');
	const calls: string[] = [];
	const files = services.get(IFileService);
	files.rename = async () => { calls.push('rename'); };
	files.delete = async () => { calls.push('delete'); throw new Error('provider failed'); };
	using operations = services.createInstance(WorkingCopyFileService);
	using participant = operations.addFileOperationParticipant({
		participate: async event => {
			calls.push('prepare ' + event.operation);
			return async () => { calls.push('complete ' + event.operation); };
		},
	});
	using will = operations.onWillRunWorkingCopyFileOperation(event => calls.push('will ' + event.correlationId));
	using did = operations.onDidRunWorkingCopyFileOperation(event => calls.push('did ' + event.correlationId));
	using failed = operations.onDidFailWorkingCopyFileOperation(event => calls.push('failed ' + event.correlationId));
	assert.equal(await operations.move(source, target), true);
	await assert.rejects(operations.delete(source), /provider failed/u);
	assert.deepEqual(calls, ['prepare move', 'will 1', 'rename', 'complete move', 'did 1', 'prepare delete', 'will 2', 'delete', 'failed 2']);
});

test('working-copy recovery coalesces opening and preserves edits made before retry', async () => {
	using services = new TestUriIdentityServices();
	using copies = services.createInstance(BrowserWorkingCopyService);
	services.registerInstance(IWorkingCopyService, copies);
	services.registerSingleton(IWorkingCopyEditorService, () => services.createInstance(WorkingCopyEditorService));
	using backups = new InMemoryWorkingCopyBackupService('working-copy');
	services.registerInstance(IWorkingCopyBackupService, backups);
	const editors = services.get(IWorkingCopyEditorService);
	services.registerSingleton(IWorkingCopyBackupRestorer, () => services.createInstance(WorkingCopyBackupRestorer));
	const restorer = services.get(IWorkingCopyBackupRestorer);
	const resource = URI.file('/workspace/draft.txt');
	using registrations = new DisposableStore();
	const opened = new DeferredPromise<void>();
	const ready = new DeferredPromise<void>();
	const restored: string[] = [];
	using copy = new class extends FakeWorkingCopy {
		override restoreBackup(content: string): void {
			restored.push(content);
			this.setDirty(true);
		}
	}(resource);
	let openCount = 0;
	using handler = editors.registerHandler({
		handles: backup => backup.kind === 'text',
		createEditor: backup => ({ resource: backup.resource }),
	});
	const options = {
		openEditor: async () => {
			openCount++;
			await opened.complete(undefined);
			await ready.p;
			registrations.add(copies.register(copy));
			return copy;
		},
	};
	const backup = { resource, typeId: copy.typeId, kind: 'text' as const, content: 'first backup', updatedAt: 1 };
	const first = restorer.restoreBackup(backup, options);
	await opened.p;
	const second = restorer.restoreBackup({ ...backup, content: 'second backup', updatedAt: 2 }, options);
	await ready.complete(undefined);
	assert.deepEqual(await Promise.all([first, second]), [true, true]);
	assert.equal(openCount, 1);
	assert.deepEqual(restored, ['first backup']);
});

test('working-copy identities distinguish types and wait for asynchronous restore', async () => {
	using services = new TestUriIdentityServices();
	using copies = services.createInstance(BrowserWorkingCopyService);
	services.registerInstance(IWorkingCopyService, copies);
	services.registerSingleton(IWorkingCopyEditorService, () => services.createInstance(WorkingCopyEditorService));
	using backups = new InMemoryWorkingCopyBackupService('working-copy');
	services.registerInstance(IWorkingCopyBackupService, backups);
	const restorer = services.createInstance(WorkingCopyBackupRestorer);
	using restorerLifetime = restorer;
	const resource = URI.file('/workspace/shared');
	using source = new FakeWorkingCopy(resource);
	const started = new DeferredPromise<void>();
	const finished = new DeferredPromise<void>();
	using library = new class extends FakeWorkingCopy {
		override readonly typeId = 'test.library';
		override async restoreBackup(): Promise<void> {
			await started.complete(undefined);
			await finished.p;
			this.setDirty(true);
		}
	}(resource);
	using sourceRegistration = copies.register(source);
	using libraryRegistration = copies.register(library);
	const changed: IWorkingCopy[] = [];
	using contentListener = copies.onDidChangeContent(copy => changed.push(copy));
	assert.equal(copies.get({ resource, typeId: library.typeId }), library);

	let settled = false;
	const restore = restorer.restoreBackup({
		resource, typeId: library.typeId, kind: 'text', content: 'draft', updatedAt: 1,
	}, { openEditor: async () => assert.fail('An already open copy must handle the backup') }).then(value => { settled = true; return value; });
	await started.p;
	assert.equal(settled, false);
	await finished.complete(undefined);
	assert.equal(await restore, true);
	assert.deepEqual(copies.dirtyWorkingCopies, [library]);
	assert.equal(copies.dirtyCount, 1);
	assert.equal(copies.isDirty(resource, source.typeId), false);
	assert.deepEqual(changed, [library]);
});

test('dirty file operations scope copies to the provider-aware directory', () => {
	using files = new FileService();
	const provider = new class extends MemoryFileService {
		override capabilities = FileSystemProviderCapabilities.FileReadWrite;
	}([]);
	using registration = files.registerProvider('file', provider);
	using services = new TestUriIdentityServices(files);
	using copies = services.createInstance(BrowserWorkingCopyService);
	services.registerInstance(IWorkingCopyService, copies);
	const operations = services.createInstance(WorkingCopyFileService);
	using inside = new FakeWorkingCopy(URI.file('/Workspace/repository/subdir/main.ts'));
	using sibling = new FakeWorkingCopy(URI.file('/Workspace/repository-other/main.ts'));
	using duplicateView = new FakeWorkingCopy(inside.resource);
	for (const copy of [inside, sibling, duplicateView]) copy.setDirty(true);
	using registrations = new DisposableStore();
	for (const copy of [inside, sibling, duplicateView]) registrations.add(copies.register(copy));

	assert.deepEqual(operations.getDirty(URI.file('/workspace/REPOSITORY')), [inside]);
	assert.deepEqual(operations.getDirty(inside.resource), [inside]);
});

class FakeWorkingCopy extends Disposable implements IWorkingCopy {
	private readonly dirtyEmitter = this._register(new Emitter<void>());
	private readonly externalChangeEmitter = this._register(new Emitter<void>());
	readonly onDidChangeDirty = this.dirtyEmitter.event;
	readonly onDidChangeExternalChange = this.externalChangeEmitter.event;
	readonly onDidChangeContent = this.dirtyEmitter.event;
	isDirty = false;
	readonly hasExternalChange = false;
	readonly typeId: string = 'textFile';
	readonly backupKind = 'text' as const;

	constructor(readonly resource: URI) {
		super();
	}

	setDirty(isDirty: boolean): void {
		if (this.isDirty === isDirty) return;
		this.isDirty = isDirty;
		this.dirtyEmitter.fire();
	}

	async save(_signal: AbortSignal): Promise<void> { }
	backup(): string { return ''; }
	restoreBackup(_content: string): void { }
	async saveAs(_resource: URI, _signal: AbortSignal): Promise<void> { }
	async revert(_signal: AbortSignal): Promise<void> { }
}
