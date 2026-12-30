import { IndexedDbWorkingCopyBackupService } from '../../browser/indexedDbWorkingCopyBackupService.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { URI } from '../../../../../base/common/uri.js';
import { BackupError, IBackupService, type IBackupContent, type IBackupRecord, type IBackupWorkspace, type IBackupRevision } from '../../../../../platform/backup/common/backup.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ILogService, NullLoggerService } from '../../../../../platform/log/common/log.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { TestWorkspaceService } from '../../../configuration/test/common/testServices.js';
import { WorkingCopyBackupService } from '../../browser/workingCopyBackupService.js';
import { workingCopyBackupKey, type WorkingCopyBackup } from '../../common/workingCopyBackupService.js';

ensureNoDisposablesAreLeakedInTestSuite();

function assemble(services: InstantiationService, backend: IBackupService, context: TestWorkspaceService, fixedWorkspace?: IBackupWorkspace): WorkingCopyBackupService {
	services.registerInstance(IBackupService, backend);
	services.registerInstance(IWorkspaceContextService, context);
	services.registerInstance(ILogService, new NullLoggerService());
	return services.createInstance(WorkingCopyBackupService, fixedWorkspace);
}

test('profile-owned Docs backup scope survives conversation workspace changes', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'conversation-one' });
	const backend = new VersionedBackups();
	using backups = assemble(services, backend, context, { id: 'sessions-docs', folders: [] });
	const resource = URI.parse('untitled:/docs/draft.md');
	await backups.store({ resource, kind: 'text', content: 'Docs draft', contentType: 'text/markdown', updatedAt: 1 });
	context.updateWorkspace({ id: 'conversation-two' });
	assert.equal((await backups.resolve(resource))?.content, 'Docs draft');
	assert.equal((await backups.list()).length, 1);
	assert.deepEqual((await backend.getWorkspaces()).map(workspace => workspace.id), ['sessions-docs']);
	assert.throws(() => backups.switchWorkspace('conversation-two'), /fixed backup scope/u);
	await assert.rejects(backups.moveBackups({ id: 'conversation-two', folders: [] }), /fixed backup scope/u);
	assert.equal((await backups.resolve(resource))?.content, 'Docs draft');
});

test('startup reads durable backups once when there are no legacy drafts', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'startup' });
	const backend = new VersionedBackups();
	const resource = URI.file('/workspace/startup.txt');
	await backend.store({ id: 'startup', folders: [] }, { resource, format: 'ash.working-copy.v1', content: JSON.stringify({ kind: 'text', content: 'recover this' }) });
	const list = mock.method(backend, 'list');
	using backups = assemble(services, backend, context);

	assert.equal((await backups.list())[0]?.content, 'recover this');
	assert.deepEqual(list.mock.calls.map(call => call.arguments), [['startup']]);
});

test('startup resolves one resource and bulk recovery cannot adopt a newer revision for it', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'startup' });
	const backend = new VersionedBackups();
	const workspace = { id: 'startup', folders: [] };
	const target = URI.file('/workspace/target.txt');
	const other = URI.file('/workspace/other.txt');
	const content = (resource: URI, text: string) => ({ resource, format: 'ash.working-copy.v1', content: JSON.stringify({ kind: 'text', content: text }) });
	const old = await backend.store(workspace, content(target, 'first draft'));
	await backend.store(workspace, content(other, 'other draft'));
	const list = mock.method(backend, 'list');
	using backups = assemble(services, backend, context);
	assert.equal((await backups.resolve(target))?.content, 'first draft');
	assert.equal(list.mock.callCount(), 0);
	await backend.store(workspace, content(target, 'other window draft'), old.revision);
	assert.deepEqual((await backups.list(new Set([workingCopyBackupKey(target)]))).map(backup => backup.content), ['other draft']);
	await assert.rejects(backups.store({ resource: target, kind: 'text', content: 'my input', updatedAt: 1 }), error => error instanceof BackupError && error.code === 'conflict');
	assert.equal((await backend.read('startup', target))?.content.content, content(target, 'other window draft').content);
});

test('startup migrates legacy drafts and keeps a conflicting durable draft', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'startup-migration' });
	const backend = new VersionedBackups();
	const conflict = URI.file('/workspace/conflict.txt');
	await backend.store({ id: 'startup-migration', folders: [] }, { resource: conflict, format: 'ash.working-copy.v1', content: JSON.stringify({ kind: 'text', content: 'durable draft' }) });
	const legacy: WorkingCopyBackup = { resource: URI.file('/workspace/legacy.txt'), kind: 'text', content: 'legacy draft', updatedAt: 1 };
	const list = mock.method(IndexedDbWorkingCopyBackupService.prototype, 'list', async () => [legacy, { ...legacy, resource: conflict }]);
	const remove = mock.method(IndexedDbWorkingCopyBackupService.prototype, 'deleteIfUnchanged', async () => { });
	try {
		using backups = assemble(services, backend, context);
		const restored = await backups.list();
		assert.equal(restored.find(backup => backup.resource.toString() === conflict.toString())?.content, 'durable draft');
		assert.equal(restored.find(backup => backup.resource.toString() === legacy.resource.toString())?.content, 'legacy draft');
		assert.deepEqual(remove.mock.calls.map(call => call.arguments), [[legacy]]);
	} finally {
		remove.mock.restore();
		list.mock.restore();
	}
});

test('working-copy backups preserve text and structured metadata using the backend timestamp', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'one' });
	const backend = new VersionedBackups();
	using backups = assemble(services, backend, context);
	const text: WorkingCopyBackup = { resource: URI.parse('untitled:/draft'), kind: 'text', typeId: 'textFile', content: '内容\nunsaved', languageId: 'typescript', label: 'draft', updatedAt: 1 };
	const structured: WorkingCopyBackup = { resource: URI.file('C:\\project\\note.ash'), kind: 'structuredDocument', typeId: 'document:sample', content: '{"cells":["draft"]}', contentType: 'application/ash', updatedAt: 2 };
	await backups.store(text);
	await backups.store(structured);
	assert.deepEqual(await backups.list(), [{ ...text, updatedAt: 101 }, { ...structured, updatedAt: 102 }]);
	assert.deepEqual(await backend.getWorkspaces(), [{ id: 'one', folders: [] }]);
	await backups.delete(text.resource, text.typeId);
	await backups.delete(structured.resource, structured.typeId);
	assert.deepEqual(await backend.getWorkspaces(), []);
});

test('a saved typed text backup takes precedence over its legacy IndexedDB draft', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'legacy-conflict' });
	const backend = new VersionedBackups();
	const workspace = { id: 'legacy-conflict', folders: [] };
	const resource = URI.file('/workspace/shared.txt');
	const legacy: WorkingCopyBackup = { resource, kind: 'text', content: 'older IndexedDB draft', updatedAt: 1 };
	await backend.store(workspace, {
		resource, typeId: 'textFile', format: 'ash.working-copy.v1', content: JSON.stringify({ kind: 'text', typeId: 'textFile', content: 'durable typed draft' }),
	});
	const list = mock.method(IndexedDbWorkingCopyBackupService.prototype, 'list', async () => [legacy]);
	const resolve = mock.method(IndexedDbWorkingCopyBackupService.prototype, 'resolve', async () => legacy);
	const remove = mock.method(IndexedDbWorkingCopyBackupService.prototype, 'deleteIfUnchanged', async () => { });
	try {
		using point = assemble(services, backend, context);
		assert.equal((await point.resolve(resource, 'textFile'))?.content, 'durable typed draft');
		assert.deepEqual((await point.list()).map(backup => backup.content), ['durable typed draft']);
		assert.equal(remove.mock.callCount(), 0);
		await point.delete(resource, 'textFile');
		assert.deepEqual(remove.mock.calls.map(call => call.arguments), [[legacy]]);
		assert.deepEqual(await backend.list(workspace.id), []);
	} finally {
		remove.mock.restore();
		resolve.mock.restore();
		list.mock.restore();
	}
});

test('a migrated untyped backend row cannot mask a typed text draft or a separate document draft', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'old-backend-row' });
	const backend = new VersionedBackups();
	const workspace = { id: 'old-backend-row', folders: [] };
	const resource = URI.file('/workspace/shared');
	for (const backup of [
		{ typeId: 'document:test', kind: 'structuredDocument', content: 'document' },
		{ typeId: 'textFile', kind: 'text', content: 'typed' },
		{ kind: 'text', content: 'migrated legacy' },
	]) {
		await backend.store(workspace, { resource, typeId: backup.typeId, format: 'ash.working-copy.v1', content: JSON.stringify(backup) });
	}
	using backups = assemble(services, backend, context);
	assert.equal((await backups.resolve(resource))?.content, 'typed');
	assert.deepEqual((await backups.list()).map(backup => backup.content), ['document', 'typed']);
	await backups.delete(resource, 'textFile');
	assert.deepEqual((await backups.list()).map(backup => backup.content), ['document']);
});

test('typed backups at the same URI keep separate drafts and observe only their own revisions', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'shared-resource' });
	const backend = new VersionedBackups();
	const resource = URI.file('/workspace/shared');
	const text: WorkingCopyBackup = { resource, kind: 'text', typeId: 'textFile', content: 'text draft', updatedAt: 1 };
	const document: WorkingCopyBackup = { resource, kind: 'structuredDocument', typeId: 'document:test', content: '{"draft":true}', updatedAt: 2 };
	for (const backups of [assemble(services, backend, context), new IndexedDbWorkingCopyBackupService('shared-resource', undefined)]) {
		using scope = backups;
		await backups.store(text);
		await backups.store(document);
		assert.equal((await backups.resolve(resource, text.typeId))?.content, text.content);
		assert.equal((await backups.resolve(resource, document.typeId))?.content, document.content);
		assert.deepEqual((await backups.list(new Set([workingCopyBackupKey(resource, text.typeId)]))).map(backup => backup.typeId), [document.typeId]);
		await backups.delete(resource, text.typeId);
		assert.equal(await backups.resolve(resource, text.typeId), undefined);
		assert.equal((await backups.resolve(resource, document.typeId))?.content, document.content);
	}
});

test('a typed owner can retire its recovered legacy draft without discarding another type', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'legacy-owner' });
	const backend = new VersionedBackups();
	const resource = URI.file('/workspace/shared');
	const text: WorkingCopyBackup = { resource, kind: 'text', content: 'legacy text', updatedAt: 1 };
	const document: WorkingCopyBackup = { resource, kind: 'structuredDocument', typeId: 'document:test', content: '{"draft":true}', updatedAt: 2 };
	for (const backups of [assemble(services, backend, context), new IndexedDbWorkingCopyBackupService('legacy-owner', undefined)]) {
		using scope = backups;
		await backups.store(text);
		await backups.store(document);
		const legacy = await backups.resolve(resource, 'textFile');
		assert.equal(legacy?.content, text.content);
		backups.claimLegacyBackup(legacy!, 'textFile');
		await backups.store({ ...text, typeId: 'textFile', content: 'updated text' });
		assert.deepEqual((await backups.list()).map(backup => backup.typeId).sort(), ['document:test', 'textFile']);
		await backups.delete(resource, 'textFile');
		assert.equal(await backups.resolve(resource, 'textFile'), undefined);
		assert.equal((await backups.resolve(resource, document.typeId))?.content, document.content);
	}
});

test('an editor cannot overwrite or delete an unobserved recovery record', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'one' });
	const backend = new VersionedBackups();
	const resource = URI.parse('untitled:/draft');
	const stored = await backend.store({ id: 'one', folders: [] }, { resource, format: 'ash.working-copy.v1', content: JSON.stringify({ kind: 'text', content: 'recovery' }) });
	using backups = assemble(services, backend, context);
	await backups.delete(resource);
	await assert.rejects(backups.store({ resource, kind: 'text', content: 'new unrelated content', updatedAt: 1 }), error => error instanceof BackupError && error.code === 'conflict');
	assert.deepEqual(await backend.list('one'), [stored]);
});

test("stale editors preserve another window's latest backup when writing or deleting", async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'one' });
	const backend = new VersionedBackups();
	using first = assemble(services, backend, context);
	using second = services.createInstance(WorkingCopyBackupService, undefined);
	const backup: WorkingCopyBackup = { resource: URI.parse('untitled:/draft'), kind: 'text', content: 'first', updatedAt: 1 };
	await first.store(backup);
	await second.list();
	await second.store({ ...backup, content: 'second window' });
	await assert.rejects(first.store({ ...backup, content: 'stale first window' }), BackupError);
	await assert.rejects(first.delete(backup.resource), BackupError);
	assert.equal((await second.list())[0]?.content, 'second window');
});

test("switching workspaces clears observed revisions and keeps each workspace's content", async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'one' });
	const backend = new VersionedBackups();
	using backups = assemble(services, backend, context);
	const backup: WorkingCopyBackup = { resource: URI.parse('untitled:/draft'), kind: 'text', content: 'workspace one', updatedAt: 1 };
	await backups.store(backup);
	backups.switchWorkspace('two');
	context.updateWorkspace({ id: 'two' });
	assert.deepEqual(await backups.list(), []);
	await backups.store({ ...backup, content: 'workspace two' });
	backups.switchWorkspace('one');
	context.updateWorkspace({ id: 'one' });
	assert.equal((await backups.list())[0]?.content, 'workspace one');
});

test('a saved checkpoint cannot discard a later recovery version from another writer', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'save-checkpoint' });
	const backend = new VersionedBackups();
	using saving = assemble(services, backend, context);
	using other = services.createInstance(WorkingCopyBackupService, undefined);
	const checkpoint: WorkingCopyBackup = { resource: URI.file('/save/checkpoint.txt'), kind: 'text', content: 'published checkpoint', updatedAt: 1 };
	await saving.store(checkpoint);
	await other.list();
	await other.store({ ...checkpoint, content: 'newer writer recovery' });
	await assert.rejects(saving.delete(checkpoint.resource), error => error instanceof BackupError && error.code === 'conflict');
	await assert.rejects(saving.store({ ...checkpoint, content: 'retry without observing other writer' }), error => error instanceof BackupError && error.code === 'conflict');
	assert.equal((await other.list())[0]?.content, 'newer writer recovery');
});

test('unreadable backup content stays durable while supported backups still restore', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'one' });
	const backend = new VersionedBackups();
	using backups = assemble(services, backend, context);
	await backend.store({ id: 'one', folders: [] }, { resource: URI.parse('untitled:/future'), format: 'future.v2', content: 'keep this' });
	await backend.store({ id: 'one', folders: [] }, { resource: URI.parse('untitled:/corrupt'), format: 'ash.working-copy.v1', content: 'invalid json' });
	await backups.store({ resource: URI.parse('untitled:/valid'), kind: 'text', content: 'restorable', updatedAt: 1 });
	assert.deepEqual((await backups.list()).map(backup => backup.content), ['restorable']);
	await backups.delete(URI.parse('untitled:/future'));
	assert.equal((await backend.list('one')).length, 3);
});

test('working-copy backup construction requires its registered backend', () => {
	using services = new InstantiationService();
	assert.throws(() => services.createInstance(WorkingCopyBackupService, undefined), /backupService/);
});

for (const operation of ['list', 'store', 'delete'] as const) {
	test(`workspace replacement cancels ${operation} waiting for backup preparation`, async () => {
		using services = new InstantiationService();
		using context = new TestWorkspaceService({ id: 'one' });
		const backend = new VersionedBackups();
		using backups = assemble(services, backend, context);
		const resource = URI.parse('untitled:/draft');
		using held = holdLegacyList();
		const operations = {
			list: () => backups.list(),
			store: () => backups.store({ resource, kind: 'text', content: 'old workspace', updatedAt: 1 }),
			delete: () => backups.delete(resource),
		};
		const cancelled = assert.rejects(operations[operation](), CancellationError);
		try {
			await held.entered.p;
			backups.switchWorkspace('two');
			context.updateWorkspace({ id: 'two' });
		} finally {
			await held.release.complete();
		}
		await cancelled;
		assert.deepEqual(await backend.getWorkspaces(), []);
		await backups.store({ resource, kind: 'text', content: 'new workspace', updatedAt: 2 });
		assert.equal((await backups.list())[0]?.content, 'new workspace');
	});
}

for (const operation of ['list', 'store', 'discard'] as const) {
	test(`late backend ${operation} cannot change revisions after leaving and returning to a workspace`, async () => {
		using services = new InstantiationService();
		using context = new TestWorkspaceService({ id: 'one' });
		const backend = new ControlledBackups();
		using backups = assemble(services, backend, context);
		const backup: WorkingCopyBackup = { resource: URI.parse('untitled:/draft'), kind: 'text', content: 'first', updatedAt: 1 };
		await backups.store(backup);
		const held = backend.holdNext(operation);
		const operations = {
			list: () => backups.list(),
			store: () => backups.store({ ...backup, content: 'in flight' }),
			discard: () => backups.delete(backup.resource),
		};
		const cancelled = assert.rejects(operations[operation](), CancellationError);
		try {
			await held.entered.p;
			backups.switchWorkspace('two');
			context.updateWorkspace({ id: 'two' });
			backups.switchWorkspace('one');
			context.updateWorkspace({ id: 'one' });
			await backups.list();
			await backups.store({ ...backup, content: 'after returning' });
		} finally {
			await held.release.complete();
		}
		await cancelled;
		await backups.store({ ...backup, content: 'latest' });
		assert.equal((await backups.list())[0]?.content, 'latest');
	});
}

test('disposing the backup service stops a write still waiting for preparation', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'one' });
	const backend = new VersionedBackups();
	using backups = assemble(services, backend, context);
	using held = holdLegacyList();
	const cancelled = assert.rejects(backups.store({ resource: URI.parse('untitled:/draft'), kind: 'text', content: 'disposed', updatedAt: 1 }), CancellationError);
	try {
		await held.entered.p;
		backups.dispose();
	} finally {
		await held.release.complete();
	}
	await cancelled;
	assert.deepEqual(await backend.getWorkspaces(), []);
});

function holdLegacyList() {
	const entered = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	const list = mock.method(IndexedDbWorkingCopyBackupService.prototype, 'list', async () => {
		await entered.complete();
		await release.p;
		return [];
	}, { times: 1 });
	return { entered, release, [Symbol.dispose]: () => list.mock.restore() };
}

test('invalid workspace replacement retains the current backup scope', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'one' });
	const backend = new VersionedBackups();
	using backups = assemble(services, backend, context);
	const backup: WorkingCopyBackup = { resource: URI.parse('untitled:/draft'), kind: 'text', content: 'first', updatedAt: 1 };
	await backups.store(backup);
	assert.throws(() => backups.switchWorkspace(''), TypeError);
	await backups.store({ ...backup, content: 'latest' });
	assert.equal((await backups.list())[0]?.content, 'latest');
});

class VersionedBackups implements IBackupService {
	declare readonly _serviceBrand: undefined;
	private sequence = 0;
	private readonly records = new Map<string, IBackupRecord>();
	private readonly workspaces = new Map<string, IBackupWorkspace>();
	async getWorkspaces(): Promise<readonly IBackupWorkspace[]> { return [...this.workspaces.values()]; }
	async list(id: string): Promise<readonly IBackupRecord[]> { return [...this.records.entries()].filter(([key]) => key.startsWith(`${id}\0`)).map(([, record]) => record); }
	async read(id: string, resource: URI, typeId?: string): Promise<IBackupRecord | undefined> {
		if (typeId !== undefined) return this.records.get(this.key(id, resource, typeId));
		const records = [...this.records].filter(([key, record]) => key.startsWith(id + '\0') && record.content.resource.toString() === resource.toString()).map(([, record]) => record);
		return records.sort((left, right) => right.updatedAt - left.updatedAt)[0];
	}
	private key(id: string, resource: URI, typeId?: string): string { return id + '\0' + workingCopyBackupKey(resource, typeId); }
	async store(workspace: IBackupWorkspace, content: IBackupContent, expectedRevision?: string): Promise<IBackupRecord> {
		const key = this.key(workspace.id, content.resource, content.typeId);
		const current = this.records.get(key);
		if (current?.content.content === content.content && current.content.format === content.format) return current;
		if (current?.revision !== expectedRevision) throw new BackupError('conflict');
		const record = { content, revision: String(++this.sequence), updatedAt: 100 + this.sequence };
		this.workspaces.set(workspace.id, workspace);
		this.records.set(key, record);
		return record;
	}
	async move(sourceId: string, target: IBackupWorkspace, expected: readonly IBackupRevision[]): Promise<readonly IBackupRevision[]> {
		const prepared = expected.map(record => {
			const source = this.records.get(this.key(sourceId, record.resource, record.typeId));
			const destination = this.records.get(this.key(target.id, record.resource, record.typeId));
			if (!source || source.revision !== record.revision || destination && (destination.content.format !== source.content.format || destination.content.content !== source.content.content)) throw new BackupError('conflict');
			return destination ?? source;
		});
		for (const record of prepared) {
			this.records.set(this.key(target.id, record.content.resource, record.content.typeId), record);
			this.records.delete(this.key(sourceId, record.content.resource, record.content.typeId));
		}
		if (prepared.length) this.workspaces.set(target.id, target);
		if (!(await this.list(sourceId)).length) this.workspaces.delete(sourceId);
		return prepared.map(record => ({ resource: record.content.resource, revision: record.revision, ...(record.content.typeId ? { typeId: record.content.typeId } : {}) }));
	}

	async discard(id: string, resource: URI, expectedRevision: string, typeId?: string): Promise<void> {
		const key = this.key(id, resource, typeId);
		const current = this.records.get(key);
		if (current && current.revision !== expectedRevision) throw new BackupError('conflict');
		this.records.delete(key);
		if ((await this.list(id)).length === 0) this.workspaces.delete(id);
	}
}

class ControlledBackups extends VersionedBackups {
	private held: { operation: 'list' | 'store' | 'discard'; entered: DeferredPromise<void>; release: DeferredPromise<void>; } | undefined;

	public holdNext(operation: 'list' | 'store' | 'discard'): { entered: DeferredPromise<void>; release: DeferredPromise<void>; } {
		const held = { operation, entered: new DeferredPromise<void>(), release: new DeferredPromise<void>() };
		this.held = held;
		return held;
	}

	public override async list(workspaceId: string): Promise<readonly IBackupRecord[]> {
		const result = await super.list(workspaceId);
		await this.wait('list');
		return result;
	}

	public override async store(workspace: IBackupWorkspace, content: IBackupContent, expectedRevision?: string): Promise<IBackupRecord> {
		const result = await super.store(workspace, content, expectedRevision);
		await this.wait('store');
		return result;
	}

	public override async discard(workspaceId: string, resource: URI, expectedRevision: string, typeId?: string): Promise<void> {
		await super.discard(workspaceId, resource, expectedRevision, typeId);
		await this.wait('discard');
	}

	private async wait(operation: 'list' | 'store' | 'discard'): Promise<void> {
		const held = this.held;
		if (!held || held.operation !== operation) {
			return;
		}
		this.held = undefined;
		await held.entered.complete();
		await held.release.p;
	}
}

test('workspace entry moves crash backups and saving never resurrects the old scope', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'folder' });
	const backend = new VersionedBackups();
	using backups = assemble(services, backend, context);
	const draft: WorkingCopyBackup = { resource: URI.file('/folder/main.ts'), kind: 'text', content: 'unsaved draft', updatedAt: 1 };
	await backups.store(draft);
	await backups.moveBackups({ id: 'saved', folders: [], configuration: URI.file('/saved.ash-workspace') });
	assert.deepEqual(await backend.list('folder'), []);
	assert.deepEqual((await backend.getWorkspaces()).map(workspace => workspace.id), ['saved']);
	backups.switchWorkspace('saved');
	context.updateWorkspace({ id: 'saved' });
	await backups.store({ ...draft, content: 'latest edit' });
	await backups.delete(draft.resource);
	assert.deepEqual(await backend.getWorkspaces(), []);
});

test('failed migration leaves source recovery intact and never overwrites target conflicts', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'old' });
	const backend = new VersionedBackups();
	using backups = assemble(services, backend, context);
	const draft: WorkingCopyBackup = { resource: URI.file('/folder/main.ts'), kind: 'text', content: 'source', updatedAt: 1 };
	await backups.store(draft);
	const move = backend.move.bind(backend);
	backend.move = async () => { throw new BackupError('unavailable'); };
	await assert.rejects(backups.moveBackups({ id: 'new', folders: [] }), BackupError);
	assert.equal((await backend.list('old')).length, 1);
	backend.move = move;
	await backend.store({ id: 'new', folders: [] }, { resource: draft.resource, format: 'other', content: 'destination' });
	await assert.rejects(backups.moveBackups({ id: 'new', folders: [] }), error => error instanceof BackupError && error.code === 'conflict');
	assert.equal((await backend.list('old')).length, 1);
	assert.equal((await backend.list('new'))[0]?.content.content, 'destination');
});

test('workspace migration does not acknowledge unrelated destination recovery records', async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'old' });
	const backend = new VersionedBackups();
	using backups = assemble(services, backend, context);
	const draft: WorkingCopyBackup = { resource: URI.file('/folder/recovery.ts'), kind: 'text', content: 'unobserved draft', updatedAt: 1 };
	await backend.store({ id: 'new', folders: [] }, { resource: draft.resource, format: 'ash.working-copy.v1', content: JSON.stringify({ kind: 'text', content: draft.content }) });
	await backups.moveBackups({ id: 'new', folders: [] });
	backups.switchWorkspace('new');
	context.updateWorkspace({ id: 'new' });
	await backups.delete(draft.resource);
	assert.equal((await backend.list('new')).length, 1);
	await assert.rejects(backups.store({ ...draft, content: 'new unrelated edit' }), BackupError);
});

for (const unreadable of [false, true]) test(`moving backups does not acknowledge an unobserved source revision, unreadable=${unreadable}`, async () => {
	using services = new InstantiationService();
	using context = new TestWorkspaceService({ id: 'old' });
	const backend = new VersionedBackups();
	using backups = assemble(services, backend, context);
	const resource = URI.file('/folder/recovery.ts');
	let previous: string | undefined;
	if (!unreadable) {
		await backups.store({ resource, kind: 'text', content: 'observed', updatedAt: 1 });
		previous = (await backend.list('old'))[0]!.revision;
	}
	const latest = await backend.store({ id: 'old', folders: [] }, { resource, format: unreadable ? 'future-format' : 'ash.working-copy.v1', content: unreadable ? 'future bytes' : JSON.stringify({ kind: 'text', content: 'another writer' }) }, previous);
	await backups.moveBackups({ id: 'new', folders: [] });
	backups.switchWorkspace('new'); context.updateWorkspace({ id: 'new' });
	await backups.delete(resource);
	assert.deepEqual(await backend.list('new'), [latest]);
	await assert.rejects(backups.store({ resource, kind: 'text', content: 'unrelated edit', updatedAt: 1 }), BackupError);
});


test('Browser backup migration keeps source and target drafts intact on conflict and moves them on acceptance', async () => {
	using backups = new IndexedDbWorkingCopyBackupService('source', undefined);
	const draft: WorkingCopyBackup = { resource: URI.parse('untitled:/browser-draft'), kind: 'text', content: 'unsaved browser draft', updatedAt: 1 };
	await backups.store(draft);
	backups.switchWorkspace('target');
	await backups.store({ ...draft, content: 'existing target draft' });
	backups.switchWorkspace('source');
	await backups.list();
	await assert.rejects(backups.moveBackups({ id: 'target', folders: [] }), error => error instanceof BackupError && error.code === 'conflict');
	assert.deepEqual(await backups.list(), [draft]);
	backups.switchWorkspace('target');
	assert.equal((await backups.list())[0]?.content, 'existing target draft');
	await backups.delete(draft.resource);
	backups.switchWorkspace('source');
	await backups.list();
	await backups.moveBackups({ id: 'target', folders: [] });
	assert.deepEqual(await backups.list(), []);
	backups.switchWorkspace('target');
	await backups.store({ ...draft, content: 'edited after migration' });
	assert.equal((await backups.list())[0]?.content, 'edited after migration');
});
