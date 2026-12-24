import { editsForTransaction } from './bulkEditFixtures.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { JSDOM } from 'jsdom';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { TestUriIdentityServices } from '../../../../../platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { BrowserTextModelService } from '../../../../services/textmodelResolver/browser/browserTextModelService.js';
import { IFileTextModelService } from '../../../../services/textmodelResolver/common/textModelResourceService.js';
import { BrowserTextResourceStore } from '../../../codeEditor/browser/browserTextResourceStore.js';
import { BrowserWorkingCopyService } from '../../../../services/workingCopy/browser/browserWorkingCopyService.js';
import { WorkingCopyFileService } from '../../../../services/workingCopy/common/workingCopyFileService.js';
import { EditorWorkingCopyFileOperations } from '../../../../browser/parts/editor/editorWorkingCopyFileOperations.js';
import { IEditorPartsService } from '../../../../browser/parts/editor/editorParts.js';
import { EditorWorkingCopy } from '../../../../browser/parts/editor/textResourceEditor.js';
import type { IEditorPane, IResourceEditorInput } from '../../../../common/editor.js';
import { InMemoryWorkingCopyBackupService } from '../../../../services/workingCopy/common/workingCopyBackupService.js';
import { WorkingCopyBackupTracker } from '../../../../services/workingCopy/browser/workingCopyBackupTracker.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { TestWorkspaceService } from '../../../../services/configuration/test/common/testServices.js';
import { TestDialogService } from './bulkEditTestServices.js';
import { createTestFileService, createTestTextFileService } from '../../../../test/common/testEditorServices.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { URI } from '../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { TextModel } from '../../../../../editor/common/model/textModel.js';
import type { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { IBulkEditService, ResourceEdit, ResourceFileEdit, ResourceTextEdit, WorkspaceEditConflictError } from '../../../../../editor/browser/services/bulkEditService.js';
import type { BulkEditTransaction } from '../../browser/bulkEditTransaction.js';
import { ITextModelResourceService } from '../../../../services/textmodelResolver/common/textModelResourceService.js';
import { IWorkingCopyFileService } from '../../../../services/workingCopy/common/workingCopyFileService.js';
import { IWorkingCopyService } from '../../../../services/workingCopy/common/workingCopyService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { DialogResult, IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { DialogService } from '../../../../services/dialogs/common/dialogService.js';
import { BulkEditService, toBulkEditTransaction } from '../../browser/bulkEditService.js';
import { BulkFileOperations } from '../../browser/preview/bulkEditPreview.js';
import { BulkEditTestServices, MemoryFileService } from './bulkEditTestServices.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Event } from '../../../../../base/common/event.js';
import { EditSources } from '../../../../../editor/common/textModelEditSource.js';

ensureNoDisposablesAreLeakedInTestSuite();
const first = URI.file('/workspace/one.ts');
const second = URI.file('/workspace/two.ts');

test('An explicit editor-owned text model keeps paste and undo on its own history without file acquisition', async () => {
	using fixture = new BulkEditTestServices([]);
	using model = new TextModel('Before  after');
	const selections = [new Selection(1, 8, 1, 8)];
	const editor = { getModel: () => model, getSelections: () => selections } as unknown as ICodeEditor;
	const result = await fixture.service.apply([new ResourceTextEdit(model.uri, { range: new Range(1, 8, 1, 8), text: 'copied text' }, model.getVersionId())], { editor });
	assert.equal(result.isApplied, true);
	assert.equal(model.getText(), 'Before copied text after');
	assert.deepEqual(fixture.models.getModels(), []);
	assert.deepEqual(fixture.store.saved, []);
	if (!result.isApplied) assert.fail('The editor edit must apply');
	let restoredSelection: readonly Selection[] | null | undefined;
	using listener = model.onDidChangeContent(event => { restoredSelection = event.resultingSelection; });
	await result.undo();
	assert.equal(model.getText(), 'Before  after');
	assert.deepEqual(restoredSelection, selections);
	model.redo();
	assert.equal(model.getText(), 'Before copied text after');
	model.applyOperations([{ range: new Range(1, 1, 1, 1), text: 'Later ' }]);
	await assert.rejects(result.undo(), /changed before the paste option/u);
	assert.equal(model.getText(), 'Later Before copied text after');
});

test('Retiring an editor during paste cannot roll back a newer draft from a content listener', async () => {
	using fixture = new BulkEditTestServices([]);
	using model = new TextModel('original');
	const editor = { getModel: () => model, getSelections: () => null } as unknown as ICodeEditor;
	using controller = new CancellationTokenSource();
	let retired = false;
	using listener = model.onDidChangeContent(() => {
		if (retired) return;
		retired = true;
		controller.cancel();
		model.setValue('A newer draft');
	});
	await assert.rejects(fixture.service.apply([new ResourceTextEdit(model.uri, { range: model.getFullModelRange(), text: 'paste' })], { editor, token: controller.token }), /changed while the edit/u);
	assert.equal(model.getText(), 'A newer draft');
	assert.deepEqual(fixture.models.getModels(), []);
	assert.deepEqual(fixture.store.saved, []);
});

function textEdit(resource: URI, text: string): BulkEditTransaction {
	return { entries: [{ kind: 'textDocument', resource, edits: [{ range: new Range(1, 1, 1, 1), text }] }] };
}

test('bulk edits apply a single entry through the shared model', async () => {
	using fixture = new BulkEditTestServices([[first, '']]);
	const result = await fixture.service.apply(editsForTransaction(textEdit(first, 'one')));
	assert.deepEqual({ applied: result.isApplied, text: fixture.store.text(first), saved: fixture.store.saved }, { applied: true, text: 'one', saved: [first.toString()] });
});

test('multi-entry edits apply directly when no preview handler is installed', async () => {
	using fixture = new BulkEditTestServices([[first, ''], [second, '']]);
	await fixture.service.apply(editsForTransaction({ entries: [...textEdit(first, 'one').entries, ...textEdit(second, 'two').entries] }));
	assert.deepEqual([fixture.store.text(first), fixture.store.text(second)], ['one', 'two']);
});

test('multi-entry edits preview by default and apply the accepted subset', async () => {
	using fixture = new BulkEditTestServices([[first, ''], [second, '']]);
	using handler = fixture.service.setPreviewHandler(async edits => [edits[1]!]);
	await fixture.service.apply(editsForTransaction({ entries: [...textEdit(first, 'one').entries, ...textEdit(second, 'two').entries] }));
	assert.deepEqual([fixture.store.text(first), fixture.store.text(second)], ['', 'two']);
});

test('cancelling preview leaves every resource unchanged', async () => {
	using fixture = new BulkEditTestServices([[first, ''], [second, '']]);
	using handler = fixture.service.setPreviewHandler(async () => []);
	const result = await fixture.service.apply(editsForTransaction({ entries: [...textEdit(first, 'one').entries, ...textEdit(second, 'two').entries] }));
	assert.deepEqual({ applied: result.isApplied, saved: fixture.store.saved }, { applied: false, saved: [] });
});

test('a caller can force preview for a single entry', async () => {
	using fixture = new BulkEditTestServices([[first, '']]);
	let previews = 0;
	using handler = fixture.service.setPreviewHandler(async edits => { previews++; return edits; });
	await fixture.service.apply(editsForTransaction(textEdit(first, 'one')), { showPreview: true });
	assert.deepEqual({ previews, text: fixture.store.text(first) }, { previews: 1, text: 'one' });
});

test('approval commits every resource when the first mutation retires the originating request', async () => {
	using fixture = new BulkEditTestServices([[first, ''], [second, '']]);
	using reference = await fixture.models.acquire({ resource: first }, new AbortController().signal);
	using controller = new CancellationTokenSource();
	using listener = reference.model.onDidChangeContent(() => controller.cancel());
	using handler = fixture.service.setPreviewHandler(async edits => edits);
	await fixture.service.apply(editsForTransaction({ entries: [...textEdit(first, 'one').entries, ...textEdit(second, 'two').entries] }), { showPreview: true, token: controller.token });
	assert.deepEqual([fixture.store.text(first), fixture.store.text(second)], ['one', 'two']);
});

test('preview preserves content checks and sequential snapshots', async () => {
	using fixture = new BulkEditTestServices([[first, 'a']]);
	const edit: BulkEditTransaction = {
		entries: [
			{ kind: 'textDocument', resource: first, expectedText: 'a', edits: [{ range: new Range(1, 1, 1, 2), text: 'long' }] },
			{ kind: 'textDocument', resource: first, expectedText: 'long', edits: [{ range: new Range(1, 5, 1, 5), text: '!' }] },
		]
	};
	using handler = fixture.service.setPreviewHandler(async edits => {
		const preview = await toBulkEditTransaction(edits);
		assert.deepEqual(preview, edit);
		return editsForTransaction(preview);
	});
	await fixture.service.apply(editsForTransaction(edit), { showPreview: true });
	assert.equal(fixture.store.text(first), 'long!');
});

test('preview retains distinct sequential snapshots when steps reuse a text edit payload', async () => {
	using fixture = new BulkEditTestServices([[first, 'ab']]);
	const payload = { range: new Range(1, 1, 1, 1), text: '!' };
	using handler = fixture.service.setPreviewHandler(async edits => edits);
	await fixture.service.apply(editsForTransaction({
		entries: [
			{ kind: 'textDocument', resource: first, expectedText: 'ab', edits: [payload] },
			{ kind: 'textDocument', resource: first, expectedText: '!ab', edits: [payload] },
		]
	}), { showPreview: true });
	assert.equal(fixture.store.text(first), '!!ab');
});

test('disposing replaced preview registrations does not restore a released handler', () => {
	using fixture = new BulkEditTestServices([]);
	const firstHandler = fixture.service.setPreviewHandler(async edits => edits);
	const secondHandler = fixture.service.setPreviewHandler(async edits => edits);
	firstHandler.dispose();
	secondHandler.dispose();
	assert.equal(fixture.service.hasPreviewHandler(), false);
});

test('cancelled requests cannot start preview or mutate files', async () => {
	using fixture = new BulkEditTestServices([[first, '']]);
	using handler = fixture.service.setPreviewHandler(async () => { throw new Error('Preview must not run'); });
	using controller = new CancellationTokenSource();
	controller.cancel();
	await assert.rejects(fixture.service.apply(editsForTransaction(textEdit(first, 'one')), { showPreview: true, token: controller.token }), isCancellationError);
	assert.deepEqual(fixture.store.saved, []);
});

test('cancellation while file contents resolve prevents the transaction from starting', async () => {
	using fixture = new BulkEditTestServices([]);
	using controller = new CancellationTokenSource();
	const contents = Promise.resolve().then(() => { controller.cancel(); return VSBuffer.fromString('file'); });
	await assert.rejects(fixture.service.apply([new ResourceFileEdit(undefined, first, { contents })], { token: controller.token }), isCancellationError);
	assert.equal(fixture.files.has(first), false);
});

test('binary asset creation and its document reference revert as one workspace edit', async () => {
	using fixture = new BulkEditTestServices([[first, '']]);
	const asset = URI.file('/workspace/image.png');
	const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0xff]);
	const reference = '![alt text](image.png)';
	const result = await fixture.service.apply([
		new ResourceTextEdit(first, { range: new Range(1, 1, 1, 1), text: reference }),
		new ResourceFileEdit(undefined, asset, { contents: Promise.resolve(VSBuffer.wrap(bytes)) }),
	]);
	if (!result.isApplied) assert.fail('The image paste must apply');
	assert.equal(fixture.store.text(first), reference);
	assert.deepEqual((await fixture.files.readFile(asset)).bytes, bytes);
	await result.undo();
	assert.equal(fixture.store.text(first), '');
	assert.equal(fixture.files.has(asset), false);
});

test('a save after delete preflight preserves the new file and rolls back preceding edits', async () => {
	using fixture = new BulkEditTestServices([[first, 'original'], [second, 'other']]);
	let save: Promise<unknown> | undefined;
	await assert.rejects(fixture.service.apply([
		new ResourceTextEdit(second, { range: new Range(1, 1, 1, 1), text: 'changed ' }),
		new ResourceFileEdit(first, undefined),
	], {
		progress: {
			report: step => {
				if (step && typeof step === 'object' && 'increment' in step && step.increment === 1 && !save) {
					save = fixture.files.writeFile(first, new TextEncoder().encode('new save'), { create: false, overwrite: true });
				}
			}
		}
	}), WorkspaceEditConflictError);
	await save;
	assert.equal(fixture.files.text(first), 'new save');
	assert.equal(fixture.store.text(second), 'other');
});

test('workspace moves and deletes prepare before writing and complete after the whole edit commits', async () => {
	using fixture = new BulkEditTestServices([[first, 'original'], [second, 'other']]);
	const target = URI.file('/workspace/moved.ts');
	const events: string[] = [];
	using participant = fixture.workingCopyFiles.addFileOperationParticipant({
		participate: async event => {
			events.push('prepare ' + event.operation);
			assert.equal(fixture.files.has(event.operation === 'move' ? event.source : event.resource), event.operation !== 'create');
			return async committed => {
				events.push('complete ' + event.operation);
				if (event.operation === 'create') assert.deepEqual(committed.map(operation => operation.operation), ['create', 'move']);
				else assert.equal(fixture.files.has(event.operation === 'move' ? event.source : event.resource), false);
				if (event.operation === 'move' && event.source === first) assert.equal(fixture.files.has(second), false);
			};
		},
	});
	const result = await fixture.service.apply([
		new ResourceFileEdit(first, target),
		new ResourceFileEdit(second, undefined),
	]);
	assert.ok(result.isApplied);
	assert.deepEqual(events, ['prepare move', 'prepare delete', 'complete move', 'complete delete']);
	await result.undo();
	assert.deepEqual(events.slice(4), ['prepare create', 'prepare move', 'complete create', 'complete move']);
	assert.equal(fixture.files.text(first), 'original');
	assert.equal(fixture.files.text(second), 'other');
	assert.equal(fixture.files.has(target), false);
});

test('a failed workspace edit reports rollback after compensation without completing participants', async () => {
	using fixture = new BulkEditTestServices([[first, 'original'], [second, 'other']]);
	const target = URI.file('/workspace/moved.ts');
	const failed: string[] = [];
	let completed = 0;
	using participant = fixture.workingCopyFiles.addFileOperationParticipant({
		participate: async event => {
			if (event.operation === 'delete') throw new Error('delete blocked by participant');
			return async () => { completed++; };
		},
	});
	using listener = fixture.workingCopyFiles.onDidFailWorkingCopyFileOperation(event => {
		failed.push(event.operation);
		assert.equal(fixture.files.text(first), 'original');
		assert.equal(fixture.files.has(target), false);
	});
	await assert.rejects(fixture.service.apply([
		new ResourceFileEdit(first, target),
		new ResourceFileEdit(second, undefined),
	]), /delete blocked by participant/u);
	assert.deepEqual(failed, ['move', 'delete']);
	assert.equal(completed, 0);
	assert.equal(fixture.files.text(second), 'other');
});

test('workspace move undo leaves a concurrently recreated source intact', async () => {
	using fixture = new BulkEditTestServices([[first, 'original']]);
	const result = await fixture.service.apply([new ResourceFileEdit(first, second)]);
	assert.ok(result.isApplied);
	const rename = fixture.files.rename.bind(fixture.files);
	fixture.files.rename = async (...args) => {
		await fixture.files.writeFile(first, new TextEncoder().encode('recreated'), { create: true, overwrite: false });
		return rename(...args);
	};
	await assert.rejects(result.undo(), AggregateError);
	assert.equal(fixture.files.text(first), 'recreated');
	assert.equal(fixture.files.text(second), 'original');
});

test('workspace delete undo restores exact bytes', async () => {
	const original = '\uFEFFfirst\r\nsecond\n';
	using fixture = new BulkEditTestServices([[first, original]]);
	const result = await fixture.service.apply([new ResourceFileEdit(first, undefined)]);
	assert.ok(result.isApplied);
	assert.equal(fixture.files.has(first), false);
	await result.undo();
	assert.deepEqual((await fixture.files.readFile(first)).bytes, new TextEncoder().encode(original));
});

test('workspace delete uses the revision produced by an earlier rename', async () => {
	using fixture = new BulkEditTestServices([[first, 'original']]);
	const result = await fixture.service.apply([
		new ResourceFileEdit(first, second),
		new ResourceFileEdit(second, undefined),
	]);
	assert.ok(result.isApplied);
	assert.equal(fixture.files.has(first), false);
	assert.equal(fixture.files.has(second), false);
	await result.undo();
	assert.equal(fixture.files.text(first), 'original');
	assert.equal(fixture.files.has(second), false);
});

test('workspace delete rollback does not overwrite a file recreated after deletion', async () => {
	using fixture = new BulkEditTestServices([[first, 'original'], [second, 'other']]);
	const rename = fixture.files.rename.bind(fixture.files);
	fixture.files.rename = async (...args) => {
		await fixture.files.writeFile(first, new TextEncoder().encode('recreated'), { create: true, overwrite: false });
		return rename(...args);
	};
	fixture.files.failRename = true;
	await assert.rejects(fixture.service.apply([
		new ResourceFileEdit(first, undefined),
		new ResourceFileEdit(second, URI.file('/workspace/renamed.ts')),
	]), AggregateError);
	assert.equal(fixture.files.text(first), 'recreated');
	assert.equal(fixture.files.text(second), 'other');
});

test('confirmation metadata requests preview even when ordinary preview is disabled', async () => {
	using fixture = new BulkEditTestServices([[first, '']]);
	let previews = 0;
	using handler = fixture.service.setPreviewHandler(async edits => { previews++; return edits; });
	await fixture.service.apply([new ResourceTextEdit(first, { range: new Range(1, 1, 1, 1), text: 'one' }, undefined, { needsConfirmation: true })], { showPreview: false });
	assert.deepEqual({ previews, text: fixture.store.text(first) }, { previews: 1, text: 'one' });
});

test('registered bulk edits reject missing required dependencies before use', async () => {
	using fixture = new BulkEditTestServices([[first, '']]);
	using services = new InstantiationService(new ServiceCollection(...getSingletonServiceDescriptors().filter(([id]) => id === IBulkEditService)));
	assert.throws(() => services.get(IBulkEditService), /Unknown service: textModelResourceService/);
	services.registerInstance(ITextModelResourceService, fixture.models);
	services.registerInstance(IWorkingCopyService, fixture.workingCopies);
	services.registerSingleton(IFileService, () => createTestFileService(fixture.files));
	services.registerInstance(IConfigurationService, fixture.configuration);
	assert.throws(() => services.get(IBulkEditService), /Unknown service: dialogService/);
	services.registerInstance(IDialogService, fixture.dialogs);
	assert.throws(() => services.get(IBulkEditService), /Unknown service: workingCopyFileService/);
	services.registerInstance(IWorkingCopyFileService, fixture.workingCopyFiles);
	const service = services.get(IBulkEditService);
	await service.apply(editsForTransaction(textEdit(first, 'one')));
	assert.equal(fixture.store.text(first), 'one');
});

test('registered bulk edits share the window dialog queue regardless of registration order', async () => {
	using fixture = new BulkEditTestServices([[first, 'a']]);
	const descriptors = getSingletonServiceDescriptors().filter(([id]) => id === IBulkEditService || id === IDialogService).reverse();
	using services = new InstantiationService(new ServiceCollection(...descriptors));
	services.registerInstance(ITextModelResourceService, fixture.models);
	services.registerInstance(IWorkingCopyService, fixture.workingCopies);
	services.registerSingleton(IFileService, () => createTestFileService(fixture.files));
	services.registerInstance(IConfigurationService, fixture.configuration);
	services.registerInstance(IWorkingCopyFileService, fixture.workingCopyFiles);
	const service = services.get(IBulkEditService);
	const dialogs = services.get(IDialogService);
	assert.ok(dialogs instanceof DialogService);
	assert.equal(services.get(IBulkEditService), service);
	assert.equal(services.get(IDialogService), dialogs);
	const result = await service.apply(editsForTransaction(textEdit(first, '1')), { label: 'Rename symbol', confirmBeforeUndo: true });
	assert.ok(result.isApplied);
	const undo = result.undo();
	assert.equal(dialogs.model.dialogs[0]!.request.message, 'Undo Rename symbol?');
	dialogs.model.dialogs[0]!.close({ button: DialogResult.Primary });
	await undo;
	assert.deepEqual({ text: fixture.store.text(first), pendingDialogs: dialogs.model.dialogs.length }, { text: 'a', pendingDialogs: 0 });
});

test('standard workspace edits use original coordinates and expose an exact inverse', async () => {
	using fixture = new BulkEditTestServices([[first, 'abc def']]);
	const result = await fixture.service.apply({
		edits: [
			{ resource: first, textEdit: { range: new Range(1, 1, 1, 4), text: 'long' } },
			{ resource: first, textEdit: { range: new Range(1, 5, 1, 8), text: 'XYZ' } },
		]
	});
	assert.equal(fixture.store.text(first), 'long XYZ');
	assert.ok(result.isApplied);
	await result.undo();
	assert.equal(fixture.store.text(first), 'abc def');
});

test('one undo group reverses sequential edits to the same document and every touched resource', async () => {
	using fixture = new BulkEditTestServices([[first, 'a'], [second, 'b']]);
	const one = await fixture.service.apply(editsForTransaction(textEdit(first, '1')), { undoRedoGroupId: 42 });
	const two = await fixture.service.apply(editsForTransaction({ entries: [...textEdit(first, '2').entries, ...textEdit(second, '3').entries] }), { undoRedoGroupId: 42 });
	assert.deepEqual([fixture.store.text(first), fixture.store.text(second)], ['21a', '3b']);
	assert.ok(one.isApplied && two.isApplied);
	await one.undo();
	assert.deepEqual([fixture.store.text(first), fixture.store.text(second)], ['a', 'b']);
	await assert.rejects(two.undo(), /already reverted/);
});

test('group undo checks every latest snapshot before changing any resource', async () => {
	using fixture = new BulkEditTestServices([[first, 'a'], [second, 'b']]);
	const one = await fixture.service.apply(editsForTransaction(textEdit(first, '1')), { undoRedoGroupId: 7 });
	await fixture.service.apply(editsForTransaction(textEdit(second, '2')), { undoRedoGroupId: 7 });
	using reference = await fixture.models.acquire({ resource: second }, new AbortController().signal);
	reference.model.setValue('user edit');
	assert.ok(one.isApplied);
	await assert.rejects(one.undo(), /changed before replacement/);
	assert.equal(fixture.store.text(first), '1a');
});

test('group undo restores sequential steps after more than 20 closed histories are released', async () => {
	const others = Array.from({ length: 21 }, (_, index) => URI.file(`/workspace/group-${index}.ts`));
	using fixture = new BulkEditTestServices([[first, 'a'], ...others.map(resource => [resource, 'b'] as const)]);
	const one = await fixture.service.apply(editsForTransaction(textEdit(first, '1')), { undoRedoGroupId: 8 });
	await fixture.service.apply(editsForTransaction({ entries: [...textEdit(first, '2').entries, ...others.flatMap(resource => textEdit(resource, '3').entries)] }), { undoRedoGroupId: 8 });
	assert.ok(one.isApplied);
	await one.undo();
	assert.deepEqual([fixture.store.text(first), ...others.map(resource => fixture.store.text(resource))], ['a', ...others.map(() => 'b')]);
});

test('evicted transaction histories do not hide later edits that restore the same text', async () => {
	const resources = Array.from({ length: 21 }, (_, index) => URI.file(`/workspace/conflict-${index}.ts`));
	using fixture = new BulkEditTestServices(resources.map(resource => [resource, 'a'] as const));
	const result = await fixture.service.apply(editsForTransaction({ entries: resources.flatMap(resource => textEdit(resource, '1').entries) }));
	using reference = await fixture.models.acquire({ resource: resources[20]! }, new AbortController().signal);
	reference.model.applyEdits([{ range: new Range(1, 1, 1, 1), text: '!' }]);
	reference.model.applyEdits([{ range: new Range(1, 1, 1, 2), text: '' }]);
	assert.ok(result.isApplied);
	await assert.rejects(result.undo(), /changed before replacement/);
	assert.deepEqual(resources.map(resource => fixture.store.text(resource)), resources.map(() => '1a'));
	assert.equal(reference.model.getText(), '1a');
});

test('declining undo confirmation preserves the transaction and permits a later undo', async () => {
	using fixture = new BulkEditTestServices([[first, 'a']]);
	const result = await fixture.service.apply(editsForTransaction(textEdit(first, '1')), { label: 'Rename symbol', confirmBeforeUndo: true });
	assert.ok(result.isApplied);
	fixture.dialogs.confirmed = false;
	await result.undo();
	assert.equal(fixture.store.text(first), '1a');
	assert.equal(fixture.dialogs.confirmations[0]!.message, 'Undo Rename symbol?');
	fixture.dialogs.confirmed = true;
	await result.undo();
	assert.equal(fixture.store.text(first), 'a');
});

for (const autoSave of [true, false, 'failure'] as const) {
	test(`refactoring autosave ${autoSave === 'failure' ? 'reports a save failure after commit' : autoSave ? 'saves' : 'keeps dirty'} open working copies according to configuration`, async () => {
		using fixture = new BulkEditTestServices([[first, 'a'], [second, 'b']]);
		await fixture.configuration.updateValue('files.refactoring.autoSave', autoSave !== false);
		using references = await fixture.models.acquire({ resource: first }, new AbortController().signal);
		using secondReference = await fixture.models.acquire({ resource: second }, new AbortController().signal);
		using saveListener = references.onDidChangeDirty(() => {
			if (autoSave === 'failure' && !references.isDirty && fixture.store.saved.length === 1) {
				fixture.store.failNextSave = new Error('injected autosave failure');
			}
		});
		const registrations = [references, secondReference].map(reference => fixture.workingCopies.register({
			resource: reference.resource, typeId: 'textFile', backupKind: 'text',
			get isDirty() { return reference.isDirty; },
			get hasExternalChange() { return reference.hasExternalChange; },
			onDidChangeDirty: reference.onDidChangeDirty, onDidChangeExternalChange: reference.onDidChangeExternalChange,
			onDidChangeContent: Event.None,
			backup: () => reference.model.getText(), restoreBackup: value => reference.model.setValue(value),
			save: signal => reference.save(signal), revert: signal => reference.revert(signal),
			saveAs: async () => { throw new Error('Save As is outside this scenario'); },
			dispose: () => { }, [Symbol.dispose]: () => { },
		}));
		try {
			const result = await fixture.service.apply(editsForTransaction({ entries: [...textEdit(first, '1').entries, ...textEdit(second, '2').entries] }), { respectAutoSaveConfig: true });
			assert.ok(result.isApplied);
			assert.deepEqual(fixture.store.saved, autoSave === 'failure' ? [first.toString()] : autoSave ? [first.toString(), second.toString()] : []);
			assert.deepEqual([references.isDirty, secondReference.isDirty], autoSave === 'failure' ? [false, true] : [!autoSave, !autoSave]);
			if (autoSave === 'failure') {
				assert.match(fixture.dialogs.errors[0]!, /changes were applied.*automatic saving failed/);
				await result.undo();
				assert.deepEqual([references.model.getText(), secondReference.model.getText()], ['a', 'b']);
			}
		} finally {
			for (const registration of registrations) { registration.dispose(); }
		}
	});
}

test('bulk text mutations retain the originating edit reason', async () => {
	using fixture = new BulkEditTestServices([[first, 'a']]);
	using reference = await fixture.models.acquire({ resource: first }, new AbortController().signal);
	const reason = EditSources.rename('a', 'newName');
	const reasons: unknown[] = [];
	using listener = reference.model.onDidChangeContent(event => reasons.push(...event.detailedReasons));
	await fixture.service.apply(editsForTransaction(textEdit(first, 'newName')), { reason });
	assert.ok(reasons.includes(reason));
});

class OpenFileEditFixture extends Disposable {
	private readonly window = new JSDOM('').window;
	readonly provider = new MemoryFileService([[first, 'disk'], [second, 'other']]);
	readonly files = this._register(createTestFileService(this.provider));
	private readonly services = this._register(new TestUriIdentityServices(this.files));
	readonly configuration = this._register(new InMemoryConfigurationService());
	readonly models = this._register(this.services.createInstance(BrowserTextModelService, new BrowserTextResourceStore(
		this._register(createTestTextFileService(this.files, this.configuration)),
	), {}));
	readonly copies = this._register(this.services.createInstance(BrowserWorkingCopyService));
	readonly backups = this._register(new InMemoryWorkingCopyBackupService('open-files'));
	readonly tracker = this._register(new WorkingCopyBackupTracker(this.copies, this.backups, this.window as unknown as Window));
	private readonly panes = new Map<IResourceEditorInput, EditorWorkingCopy>();
	readonly operations: WorkingCopyFileService;
	readonly service: BulkEditService;

	constructor() {
		super();
		this._register(toDisposable(() => this.window.close()));
		this.services.registerInstance(IWorkingCopyService, this.copies);
		this.services.registerInstance(IFileTextModelService, this.models);
		this.services.registerInstance(ITextModelResourceService, this.models);
		this.services.registerInstance(IWorkspaceContextService, this._register(new TestWorkspaceService({ id: 'open-files' })));
		const fixture = this;
		const group = {
			get inputs() { return [...fixture.panes.keys()]; },
			getEditorPane: (input: IResourceEditorInput) => ({ workingCopy: this.panes.get(input), id: 'testEditor' }),
			replaceEditor: async (input: IResourceEditorInput, replacement: IResourceEditorInput, beforeClose?: (pane: IEditorPane) => Promise<void>) => {
				const target = await this.open(replacement.resource, replacement);
				await beforeClose?.({ workingCopy: target } as unknown as IEditorPane);
				await group.closeEditor(input);
			},
			closeEditor: async (input: IResourceEditorInput) => {
				this.panes.get(input)?.dispose();
				return this.panes.delete(input);
			},
		};
		this.services.registerInstance(IEditorPartsService, { groups: [group] } as unknown as IEditorPartsService);
		this.operations = this._register(this.services.createInstance(WorkingCopyFileService));
		this.services.registerInstance(IWorkingCopyFileService, this.operations);
		this._register(this.services.createInstance(EditorWorkingCopyFileOperations, this.tracker));
		this.service = this._register(new BulkEditService(this.models, this.copies, this.files, this.configuration, new TestDialogService(), this.operations));
	}

	async open(resource: URI, input: IResourceEditorInput = { resource }): Promise<EditorWorkingCopy> {
		const reference = await this.models.acquire({ resource }, new AbortController().signal);
		const copy = this._register(new EditorWorkingCopy(reference, input, this.copies, undefined));
		this.panes.set(input, copy);
		return copy;
	}

	preview(edits: ResourceEdit[]): Promise<BulkFileOperations> {
		return this.services.invokeFunction(BulkFileOperations.create, edits);
	}

	contents(resource: URI): string | undefined {
		return this.copies.get(resource)[0]?.backup();
	}
}

test('preview uses disk contents for file operations and follows open drafts for text edits', async () => {
	using fixture = new OpenFileEditFixture();
	const moved = URI.joinPath(first, '../moved.ts');
	const source = await fixture.open(first);
	const removed = await fixture.open(second);
	source.restoreBackup('draft');
	removed.restoreBackup('removed draft');
	using preview = await fixture.preview([
		new ResourceTextEdit(first, { range: new Range(1, 6, 1, 6), text: ' before' }),
		new ResourceFileEdit(first, moved),
		new ResourceTextEdit(moved, { range: new Range(1, 13, 1, 13), text: ' after' }),
		new ResourceFileEdit(second, undefined),
	]);
	assert.equal(preview.canApply, true);
	assert.deepEqual(preview.entries.map(({ before, after }) => [before, after]), [
		['draft', 'draft before'], ['disk', 'disk'], ['draft before', 'draft before after'], ['other', ''],
	]);
	assert.equal(preview.hasSelectionDependencyError(), false);
	preview.updateChecked(0, false, 0);
	assert.equal(preview.hasSelectionDependencyError(), true);
	assert.equal(source.backup(), 'draft');
	assert.equal(removed.backup(), 'removed draft');
});

test('bulk move and undo hand off the latest open draft without saving it to disk', async () => {
	using fixture = new OpenFileEditFixture();
	const target = URI.file('/workspace/renamed.txt');
	const source = await fixture.open(first);
	source.restoreBackup('draft');
	await fixture.configuration.updateValue('files.refactoring.autoSave', true);
	const result = await fixture.service.apply([new ResourceFileEdit(first, target)], { respectAutoSaveConfig: true });
	assert.ok(result.isApplied);
	assert.equal(fixture.provider.text(target), 'disk');
	assert.equal(fixture.contents(first), undefined);
	assert.equal(fixture.contents(target), 'draft');
	assert.equal((await fixture.backups.resolve(target, 'textFile'))?.content, 'draft');
	assert.equal(await fixture.backups.resolve(first, 'textFile'), undefined);

	await fixture.copies.get(target)[0]!.restoreBackup('later draft');
	await result.undo();
	assert.equal(fixture.provider.text(first), 'disk');
	assert.equal(fixture.contents(first), 'later draft');
	assert.equal((await fixture.backups.resolve(first, 'textFile'))?.content, 'later draft');
	assert.equal(await fixture.backups.resolve(target, 'textFile'), undefined);
});

test('bulk delete keeps clean and dirty editors open, and undo restores disk without discarding drafts', async () => {
	using fixture = new OpenFileEditFixture();
	const dirty = await fixture.open(first);
	const clean = await fixture.open(second);
	dirty.restoreBackup('discard only from disk');
	const result = await fixture.service.apply([new ResourceFileEdit(first, undefined), new ResourceFileEdit(second, undefined)]);
	assert.ok(result.isApplied);
	assert.equal(fixture.provider.has(first), false);
	assert.equal(fixture.provider.has(second), false);
	assert.equal(fixture.copies.get(first)[0], dirty);
	assert.equal(fixture.copies.get(second)[0], clean);
	assert.equal(dirty.hasExternalChange, true);
	assert.equal(clean.hasExternalChange, true);
	assert.equal((await fixture.backups.resolve(first, 'textFile'))?.content, 'discard only from disk');

	await result.undo();
	assert.equal(fixture.provider.text(first), 'disk');
	assert.equal(fixture.provider.text(second), 'other');
	assert.equal(dirty.backup(), 'discard only from disk');
	assert.equal(dirty.hasExternalChange, false);
	assert.equal(clean.hasExternalChange, false);
	await dirty.save(new AbortController().signal);
	assert.equal(fixture.provider.text(first), 'discard only from disk');
});

test('bulk text steps on either side of a move are undone against the handed-off live editor', async () => {
	using fixture = new OpenFileEditFixture();
	const source = await fixture.open(first);
	source.restoreBackup('draft');
	const target = URI.file('/workspace/renamed.txt');
	const result = await fixture.service.apply([
		new ResourceTextEdit(first, { range: new Range(1, 1, 1, 1), text: 'before ' }),
		new ResourceFileEdit(first, target),
		new ResourceTextEdit(target, { range: new Range(1, 1, 1, 1), text: 'after ' }),
	]);
	assert.ok(result.isApplied);
	assert.equal(fixture.provider.text(target), 'disk');
	assert.equal(fixture.contents(target), 'after before draft');

	await result.undo();
	assert.equal(fixture.provider.text(first), 'disk');
	assert.equal(fixture.contents(first), 'draft');
	assert.equal(fixture.contents(target), undefined);
});

test('undo of a move followed by deletion reconnects the original orphaned draft', async () => {
	using fixture = new OpenFileEditFixture();
	const source = await fixture.open(first);
	source.restoreBackup('draft');
	const target = URI.file('/workspace/moved-then-deleted.txt');
	const result = await fixture.service.apply([new ResourceFileEdit(first, target), new ResourceFileEdit(target, undefined)]);
	assert.ok(result.isApplied);
	assert.equal(fixture.provider.has(first), false);
	assert.equal(fixture.provider.has(target), false);
	assert.equal(fixture.copies.get(first)[0], source);
	assert.equal(source.hasExternalChange, true);

	await result.undo();
	assert.equal(fixture.provider.text(first), 'disk');
	assert.equal(fixture.provider.has(target), false);
	assert.equal(fixture.copies.get(first)[0], source);
	assert.equal(source.backup(), 'draft');
	assert.equal(source.hasExternalChange, false);
});

test('a later file failure rolls back disk and editor text without handing off the open draft', async () => {
	using fixture = new OpenFileEditFixture();
	const source = await fixture.open(first);
	source.restoreBackup('draft');
	const target = URI.file('/workspace/renamed.txt');
	using failure = fixture.operations.addFileOperationParticipant({
		participate: async event => { if (event.operation === 'delete') throw new Error('blocked delete'); },
	});
	await assert.rejects(fixture.service.apply([
		new ResourceFileEdit(first, target),
		new ResourceTextEdit(target, { range: new Range(1, 1, 1, 1), text: 'transaction ' }),
		new ResourceFileEdit(second, undefined),
	]), /blocked delete/u);
	assert.equal(fixture.provider.text(first), 'disk');
	assert.equal(fixture.provider.has(target), false);
	assert.equal(fixture.copies.get(first)[0], source);
	assert.equal(source.backup(), 'draft');
	assert.equal(source.hasExternalChange, false);
	await fixture.tracker.flush();
	assert.equal((await fixture.backups.resolve(first, 'textFile'))?.content, 'draft');
	assert.equal(await fixture.backups.resolve(target, 'textFile'), undefined);
});

test('moving a closed file over an open clean editor refreshes the destination baseline', async () => {
	using fixture = new OpenFileEditFixture();
	const target = await fixture.open(second);
	const result = await fixture.service.apply([new ResourceFileEdit(first, second, { overwrite: true })]);
	assert.ok(result.isApplied);
	assert.equal(target.backup(), 'disk');
	assert.equal(target.isDirty, false);
	await result.undo();
	assert.equal(fixture.provider.text(first), 'disk');
	assert.equal(fixture.provider.text(second), 'other');
});

test('bulk move protects an independently dirty overwrite target', async () => {
	using fixture = new OpenFileEditFixture();
	const source = await fixture.open(first);
	const target = await fixture.open(second);
	source.restoreBackup('source draft');
	target.restoreBackup('target draft');
	await assert.rejects(fixture.service.apply([new ResourceFileEdit(first, second, { overwrite: true })]), /unsaved changes/u);
	assert.equal(fixture.provider.text(first), 'disk');
	assert.equal(fixture.provider.text(second), 'other');
	assert.equal(source.backup(), 'source draft');
	assert.equal(target.backup(), 'target draft');
});

test('binary files can be moved, deleted and restored byte-for-byte', async () => {
	using fixture = new BulkEditTestServices([]);
	const bytes = Uint8Array.of(255, 0, 195, 247);
	await fixture.files.writeFile(first, bytes, { create: true, overwrite: false });
	const result = await fixture.service.apply([new ResourceFileEdit(first, second), new ResourceFileEdit(second, undefined)]);
	assert.ok(result.isApplied);
	assert.equal(fixture.files.has(first), false);
	assert.equal(fixture.files.has(second), false);
	await result.undo();
	assert.deepEqual((await fixture.files.readFile(first)).bytes, bytes);
	assert.equal(fixture.files.has(second), false);
});
