import { createTextModelFeatures } from '../../../../../editor/common/model/modelFeatures.js';
import { registerTextModelFeatures } from '../../../../../editor/common/model/textModelFeatures.js';
import type { TextResourceResolveRequest, TextResourceSaveRequest, TextResourceChangeEvent, TextResourceContent } from '../../../../services/textmodelResolver/common/textResourceStore.js';
import { TestUriIdentityServices } from '../../../../../platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { TestLanguageConfigurationService } from '../../../../../editor/test/common/modes/testLanguageConfigurationService.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test, suiteTeardown } from 'mocha';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { BrowserTextModelService } from '../../../../services/textmodelResolver/browser/browserTextModelService.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { EndOfLineSequence } from '../../../../../editor/common/model.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { TextModelConflictError, TextModelSaveCompletionError } from '../../../../services/textmodelResolver/common/textModelResourceService.js';
import { FileNotFoundError, type IFileChangeEvent } from '../../../../../platform/files/common/files.js';
import { TextFileContentSource, TextFileSaveConflictError, type TextFileSaveRequest } from '../../../../services/textfile/common/textFileService.js';
import { type ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { BrowserTextResourceStore } from '../../browser/browserTextResourceStore.js';
import { LanguageService } from '../../../../../editor/common/services/languageService.js';
import { LanguageFeaturesService } from '../../../../../editor/common/services/languageFeaturesService.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import type { LanguageTokenResult } from '../../../../../editor/common/tokens/languageTokens.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';

const uriIdentityServices = new TestUriIdentityServices();
suiteTeardown(() => uriIdentityServices.dispose());

test('file change batches normalize paths once across retained documents', async () => {
	using services = new TestUriIdentityServices();
	using changes = new Emitter<TextResourceChangeEvent>();
	let reads = 0;
	using models = services.createInstance(BrowserTextModelService, {
		onDidChange: changes.event,
		resolve: async (request: TextResourceResolveRequest) => { reads++; return { resource: request.resource, text: 'saved', revision: '1' }; },
		save: async () => ({ revision: '1' }),
	}, {});
	using references = new DisposableStore();
	for (let index = 0; index < 32; index++) references.add(await models.acquire({ resource: URI.file(`/workspace/open-${index}.txt`) }, new AbortController().signal));
	const resources = Array.from({ length: 256 }, (_, index) => URI.file(`/workspace/other-${index}.txt`));
	const identity = services.get(IUriIdentityService).extUri;
	const original = identity.getComparisonKey;
	let normalizations = 0;
	identity.getComparisonKey = function (resource) { normalizations++; return original.call(this, resource); };
	try {
		changes.fire({ resources });
		assert.ok(normalizations <= resources.length + 32, `Unexpected repeated path normalization: ${normalizations}`);
		assert.equal(reads, 32);
	} finally { identity.getComparisonKey = original; }
});

test('directory rescans refresh clean descendants while preserving dirty models and other host roots', async () => {
	using changes = new Emitter<TextResourceChangeEvent>();
	const root = URI.parse('ash-remote://wsl+6669727374/Project');
	const clean = root.joinPathSegment('nested').joinPathSegment('clean.txt');
	const dirty = root.joinPathSegment('dirty.txt');
	const adjacent = root.with({ path: '/Project-old/file.txt' });
	const otherHost = clean.with({ authority: 'wsl+7365636f6e64' });
	const disk = new Map([clean, dirty, adjacent, otherHost].map(resource => [resource.toString(), 'saved']));
	const reads = new Map<string, number>();
	using models = uriIdentityServices.createInstance(BrowserTextModelService, {
		onDidChange: changes.event,
		resolve: async (request: TextResourceResolveRequest) => {
			const key = request.resource.toString();
			reads.set(key, (reads.get(key) ?? 0) + 1);
			const text = disk.get(key)!;
			return { resource: request.resource, text, revision: text };
		},
		save: async () => ({ revision: 'unused' }),
	}, {});
	using retained = new DisposableStore();
	const references = await Promise.all([clean, dirty, adjacent, otherHost].map(async resource => retained.add(await models.acquire({ resource }, new AbortController().signal))));
	references[1].model.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'local ' }]);
	disk.set(clean.toString(), 'changed during disconnection');
	disk.set(dirty.toString(), 'external dirty change');
	changes.fire({ resources: [root.with({ path: root.path + '/' })] });
	await waitFor(() => references[0].model.getText() === 'changed during disconnection');
	assert.deepEqual(references.map(reference => reference.model.getText()), ['changed during disconnection', 'local saved', 'saved', 'saved']);
	assert.deepEqual([dirty, adjacent, otherHost].map(resource => reads.get(resource.toString())), [1, 1, 1]);
	assert.equal(references[1].isDirty, true);
});

test('stored models preserve their last baseline when a file disappears and reload when it returns', async () => {
	using changes = new Emitter<TextResourceChangeEvent>();
	const resource = URI.file('/workspace/orphan.txt');
	let disk: string | undefined = 'saved';
	let reads = 0;
	using models = uriIdentityServices.createInstance(BrowserTextModelService, {
		onDidChange: changes.event,
		isPresent: async () => disk !== undefined,
		resolve: async (request: TextResourceResolveRequest) => {
			reads++;
			if (disk === undefined) throw new FileNotFoundError(request.resource);
			return { resource: request.resource, text: disk, revision: disk };
		},
		save: async () => ({ revision: 'unused' }),
	}, {});
	const signal = new AbortController().signal;
	using first = await models.acquire({ resource }, signal);
	using second = await models.acquire({ resource }, signal);
	assert.equal(first.model, second.model);

	first.model.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'local ' }]);
	disk = undefined;
	changes.fire({ resources: [resource] });
	await models.refresh(resource);
	assert.equal(first.hasExternalChange, true);
	assert.equal(first.model.getText(), 'local saved');
	assert.equal(reads, 1, 'a dirty model only probes file presence');
	await first.revert(signal);
	assert.deepEqual([second.model.getText(), second.isDirty, second.hasExternalChange], ['saved', false, true]);
	first.dispose();
	assert.equal(models.getModel(resource), second.model);

	disk = 'recreated';
	changes.fire({ resources: [resource] });
	await models.refresh(resource);
	assert.deepEqual([second.model.getText(), second.isDirty, second.hasExternalChange], ['recreated', false, false]);
	second.dispose();
	assert.equal(models.getModel(resource), null);
});

test('Stanza text model service shares one model and preserves edits across panes', async () => {
	const textFiles = new TestTextFileService('from disk');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	const input = { resource: URI.file('C:\\project\\main.ts'), initialText: 'bootstrap' };
	const first = await models.acquire(input, new AbortController().signal);
	const second = await models.acquire({ ...input, initialText: 'stale' }, new AbortController().signal);

	assert.equal(first.model, second.model);
	assert.equal(first.model.getText(), 'bootstrap');
	assert.equal(textFiles.resolveCount, 1);
	first.model.applyEdits([{
		range: Range.fromPositions(new Position((0) + 1, (0) + 1), new Position((0) + 1, (9) + 1)),
		text: 'edited',
	}]);
	assert.equal(second.model.getText(), 'edited');

	first.dispose();
	assert.equal(second.model.getText(), 'edited');
	second.dispose();
	assert.throws(() => second.model.getText(), /disposed/);
});

test('only supplied read-only text opts into snapshot syntax on model creation', async () => {
	using languages = new LanguageService();
	using language = languages.registerLanguage({ id: 'demo' });
	using features = new LanguageFeaturesService();
	const sessions = new Map<string, boolean>();
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(new TestTextFileService('disk')), {
		languageService: languages, languageFeaturesService: features,
		createSyntaxSession: (model, snapshot) => { sessions.set(model.uri.path, snapshot); return undefined; },
	});
	const signal = new AbortController().signal;
	using snapshot = await models.acquire({ resource: URI.parse('snapshot:/review.demo'), languageId: 'demo', readOnly: true, initialText: '' }, signal);
	using live = await models.acquire({ resource: URI.file('/live.demo'), languageId: 'demo', readOnly: true }, signal);
	using writable = await models.acquire({ resource: URI.file('/editable.demo'), languageId: 'demo', initialText: 'editable' }, signal);
	assert.equal(sessions.get(snapshot.resource.path), true);
	assert.equal(sessions.get(live.resource.path), false);
	assert.equal(sessions.get(writable.resource.path), false);
});

test('file model acquisition waits for lexical presentation and cancellation releases only its own reference', async () => {
	using languages = new LanguageService();
	using language = languages.registerLanguage({ id: 'demo' });
	using features = new LanguageFeaturesService();
	const started = new DeferredPromise<void>();
	const result = new DeferredPromise<LanguageTokenResult>();
	let requests = 0;
	using registration = features.syntaxProvider.register({
		id: 'test.file-readiness', languageIds: ['demo'],
		provideTokens: () => { requests++; void started.complete(); return result.p; },
	});
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(new TestTextFileService('const value = 1;')), { languageService: languages, languageFeaturesService: features });
	const input = { resource: URI.file('/project/first.demo'), languageId: 'demo' };
	const controller = new AbortController();
	const cancelled = models.acquire(input, controller.signal);
	await started.p;
	const model = models.getModel(input.resource)!;
	let acquired = false;
	const opening = models.acquire(input, new AbortController().signal).then(reference => { acquired = true; return reference; });
	controller.abort();
	await assert.rejects(cancelled, isCancellationError);
	assert.deepEqual([acquired, model.isDisposed(), requests], [false, false, 1]);
	await result.complete({ tokens: [{ range: new Range(1, 1, 1, 6), tokenType: 'keyword', modifiers: [] }] });
	const reference = await opening;
	assert.deepEqual([reference.model, reference.model.tokenization.getLanguageTokens(0)[0]?.tokenType], [model, 'keyword']);
	reference.dispose();
	assert.equal(models.getModel(input.resource), null);
	assert.equal(model.isDisposed(), true);
});

test('cancelling the final file opener disposes its model during syntax loading', async () => {
	using languages = new LanguageService();
	using language = languages.registerLanguage({ id: 'demo' });
	using features = new LanguageFeaturesService();
	const started = new DeferredPromise<void>();
	using registration = features.syntaxProvider.register({
		id: 'test.cancel-readiness', languageIds: ['demo'],
		provideTokens: (_request, signal) => {
			void started.complete();
			return new Promise<LanguageTokenResult>((_resolve, reject) => signal.onCancellationRequested(() => reject(new Error('cancelled'))));
		},
	});
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(new TestTextFileService('text')), { languageService: languages, languageFeaturesService: features });
	const resource = URI.file('/project/cancel.demo');
	const controller = new AbortController();
	const opening = models.acquire({ resource, languageId: 'demo' }, controller.signal);
	await started.p;
	const model = models.getModel(resource)!;
	controller.abort();
	await assert.rejects(opening, isCancellationError);
	assert.deepEqual([models.getModel(resource), model.isDisposed()], [null, true]);
});

test('Stanza text model service creates the model with its resource and resolved language', async () => {
	const textFiles = new TestTextFileService("#!/usr/bin/env demo\nprint('ok')");
	using languageService = new LanguageService();
	using demo = languageService.registerLanguage({ id: 'demo', firstLine: '#!.*\\bdemo' });
	using rust = languageService.registerLanguage({ id: 'rust', extensions: ['.rs'] });
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), { languageService });
	const resource = URI.file('C:\\project\\script.cgi');
	const inferred = await models.acquire({ resource }, new AbortController().signal);

	assert.equal(inferred.model.uri.toString(), resource.toString());
	assert.equal(inferred.model.getLanguageId(), 'demo');
	inferred.dispose();

	const explicitResource = URI.file('C:\\project\\explicit.txt');
	const explicit = await models.acquire({ resource: explicitResource, languageId: 'rust' }, new AbortController().signal);
	assert.equal(explicit.model.getLanguageId(), 'rust');
	explicit.dispose();
});

test('Stanza text model acquisition delegates absent bootstrap content and observes cancellation', async () => {
	const textFiles = new TestTextFileService('from disk');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	const resource = URI.file('C:\\project\\main.ts');
	const reference = await models.acquire({ resource }, new AbortController().signal);
	assert.equal(reference.model.getText(), 'from disk');
	reference.dispose();

	const cancelled = new AbortController();
	cancelled.abort();
	await assert.rejects(models.acquire({ resource }, cancelled.signal), isCancellationError);
});

test('Stanza text model service restores undo and redo after the final reference is released', async () => {
	const resource = URI.file('C:\\project\\history.ts');
	const textFiles = new TestTextFileService('alpha');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	let reference = await models.acquire({ resource }, new AbortController().signal);
	reference.model.applyOperations([{ range: Range.fromPositions(new Position((0) + 1, (5) + 1)), text: '!' }]);
	await reference.save(new AbortController().signal);
	const releasedModel = reference.model;
	reference.dispose();

	reference = await models.acquire({ resource }, new AbortController().signal);
	assert.notEqual(reference.model, releasedModel);
	assert.equal(reference.model.canUndo(), true);
	reference.model.undo();
	assert.equal(reference.model.getText(), 'alpha');
	await reference.save(new AbortController().signal);
	reference.dispose();

	reference = await models.acquire({ resource }, new AbortController().signal);
	assert.equal(reference.model.canRedo(), true);
	reference.model.redo();
	assert.equal(reference.model.getText(), 'alpha!');
	reference.dispose();
});

test('Stanza text model service drops retained history when persisted content changed', async () => {
	const resource = URI.file('C:\\project\\history.ts');
	const textFiles = new TestTextFileService('alpha');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	const first = await models.acquire({ resource }, new AbortController().signal);
	first.model.applyEdits([{ range: Range.fromPositions(new Position((0) + 1, (5) + 1)), text: '!' }]);
	await first.save(new AbortController().signal);
	first.dispose();
	textFiles.setText('external');

	const reopened = await models.acquire({ resource }, new AbortController().signal);
	assert.equal(reopened.model.getText(), 'external');
	assert.equal(reopened.model.canUndo(), false);
	reopened.dispose();
});

test('reopening a shared file reserves restored redo line identities for subsequent edits', async () => {
	const resource = URI.file('C:\\project\\line-history.txt');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(new TestTextFileService('a')), {});
	const first = await models.acquire({ resource }, new AbortController().signal);
	const original = first.model;
	try {
		original.applyOperations([{ range: new Range(1, 2, 1, 2), text: '\n' }]);
		original.undo();
	} finally {
		first.dispose();
	}
	using reopened = await models.acquire({ resource }, new AbortController().signal);
	assert.notEqual(reopened.model, original);
	assert.equal(original.isDisposed(), true);
	assert.equal(reopened.model.canRedo(), true);
	reopened.model.redo();
	reopened.model.applyOperations([{ range: new Range(2, 1, 2, 1), text: '\n' }]);
	const ids = [0, 1, 2].map(index => reopened.model.getLineId(index));
	assert.equal(new Set(ids).size, 3);
	assert.deepEqual(ids.map(id => reopened.model.getLineIndex(id)), [0, 1, 2]);
	assert.equal(reopened.model.lineDocument.getText(), 'a\n\n');
});

test('localized undo and equal-length edits compare only the changed text with the saved file', async () => {
	const saved = 'a'.repeat(32768) + '文😀' + 'b'.repeat(32768);
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(new TestTextFileService(saved)), {});
	using reference = await models.acquire({ resource: URI.file('/workspace/saved.txt') }, new AbortController().signal);
	const model = reference.model;
	const buffer = model.getTextBuffer();
	const read = buffer.getTextBetweenOffsets.bind(buffer);
	const fullText = model.getText.bind(model);
	let largestRead = 0;
	let fullReads = 0;
	buffer.getTextBetweenOffsets = (start, end) => {
		largestRead = Math.max(largestRead, end - start);
		return read(start, end);
	};
	model.getText = () => { fullReads++; return fullText(); };
	try {
		const at = 32769;
		model.applyOperations([{ range: new Range(1, at, 1, at), text: 'x' }]);
		assert.equal(reference.isDirty, true);
		model.undo();
		assert.equal(reference.isDirty, false);
		model.redo();
		assert.equal(reference.isDirty, true);
		model.undo();
		model.applyOperations([{ range: new Range(1, at, 1, at + 1), text: '字' }]);
		assert.equal(reference.isDirty, true);
		model.applyOperations([{ range: new Range(1, at, 1, at + 1), text: '文' }]);
		assert.equal(reference.isDirty, false);
		assert.equal(fullReads, 0);
		assert.ok(largestRead <= 1, `Compared ${largestRead} UTF-16 units`);
	} finally {
		buffer.getTextBetweenOffsets = read;
		model.getText = fullText;
	}
});

test('dirty comparison follows disjoint edits, EOL changes and a new save baseline', async () => {
	const original = '甲乙\r\n中间\r\n尾巴😀';
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(new TestTextFileService(original)), {});
	const signal = new AbortController().signal;
	using reference = await models.acquire({ resource: URI.file('/workspace/baseline.txt') }, signal);
	const model = reference.model;
	let baseline = original;
	const check = () => assert.equal(reference.isDirty, model.getText() !== baseline);
	model.applyOperations([{ range: new Range(1, 1, 1, 2), text: '' }, { range: new Range(3, 2, 3, 2), text: '甲' }]);
	check();
	model.pushEOL(EndOfLineSequence.LF);
	check();
	model.undo();
	check();
	model.undo();
	check();
	model.redo();
	baseline = model.getText();
	await reference.save(signal);
	check();
	model.undo();
	check();
	model.redo();
	check();
});

test('Stanza text model references track dirty content, save snapshots, and explicitly revert', async () => {
	const textFiles = new TestTextFileService('from disk');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	const reference = await models.acquire({ resource: URI.file('C:\\project\\main.ts') }, new AbortController().signal);
	let dirtyChanges = 0;
	using listener = reference.onDidChangeDirty(() => dirtyChanges += 1);

	reference.model.applyEdits([{
		range: Range.fromPositions(new Position((0) + 1, (0) + 1), new Position((0) + 1, (4) + 1)),
		text: 'saved',
	}]);
	assert.equal(reference.isDirty, true);
	assert.equal(dirtyChanges, 1);

	await reference.save(new AbortController().signal);
	assert.deepEqual(textFiles.savedTexts, ['saved disk']);
	assert.equal(reference.isDirty, false);
	assert.equal(dirtyChanges, 2);

	reference.model.applyEdits([{
		range: Range.fromPositions(new Position((0) + 1, (5) + 1)),
		text: ' locally',
	}]);
	assert.equal(reference.isDirty, true);
	textFiles.setText('external\r\ncontent');
	await reference.revert(new AbortController().signal);
	assert.equal(reference.model.getText(), 'external\r\ncontent');
	assert.equal(reference.model.canUndo(), false);
	assert.equal(reference.model.canRedo(), false);
	assert.equal(reference.isDirty, false);
	assert.equal(dirtyChanges, 4);
});

test('discarding an untitled text model restores its initial content without reading a workspace file', async () => {
	const textFiles = new TestTextFileService('unrelated file');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	using reference = await models.acquire({ resource: URI.parse('untitled:/draft'), initialText: '' }, new AbortController().signal);
	reference.model.applyEdits([{ range: Range.fromPositions(new Position(1, 1)), text: 'unsaved draft' }]);
	assert.equal(reference.isDirty, true);
	await reference.revert(new AbortController().signal);
	assert.deepEqual({ text: reference.model.getText(), dirty: reference.isDirty, resolves: textFiles.resolveCount }, {
		text: '', dirty: false, resolves: 1,
	});
});

test('initial untitled content is dirty and discarding it leaves an empty document', async () => {
	const textFiles = new TestTextFileService('unrelated file');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	using reference = await models.acquire({ resource: URI.parse('untitled:/template'), initialText: 'template body' }, new AbortController().signal);
	assert.deepEqual({ text: reference.model.getText(), dirty: reference.isDirty }, { text: 'template body', dirty: true });

	await reference.revert(new AbortController().signal);
	assert.deepEqual({ text: reference.model.getText(), dirty: reference.isDirty, resolves: textFiles.resolveCount }, {
		text: '', dirty: false, resolves: 1,
	});
});

test('Save As acknowledges an untitled draft only after the destination write succeeds', async () => {
	const textFiles = new TestTextFileService('unrelated file');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	const signal = new AbortController().signal;
	using reference = await models.acquire({ resource: URI.parse('untitled:/draft'), initialText: 'draft' }, signal);
	const transitions: boolean[] = [];
	using listener = reference.onDidChangeDirty(() => transitions.push(reference.isDirty));
	await reference.saveAs(URI.file('/workspace/draft.txt'), signal);
	assert.deepEqual({ text: reference.model.getText(), dirty: reference.isDirty, saved: textFiles.savedTexts, transitions }, { text: 'draft', dirty: false, saved: ['draft'], transitions: [false] });
});

test('Save As retains unsaved edits made to the draft while its destination write is pending', async () => {
	const textFiles = new TestTextFileService('unrelated file');
	const started = deferred<void>();
	const release = deferred<void>();
	const save = textFiles.save.bind(textFiles);
	textFiles.save = async request => { started.resolve(); await release.promise; return save(request); };
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	const signal = new AbortController().signal;
	using reference = await models.acquire({ resource: URI.parse('untitled:/draft'), initialText: 'draft' }, signal);
	const saving = reference.saveAs(URI.file('/workspace/draft.txt'), signal);
	await started.promise;
	reference.model.setValue('new draft');
	release.resolve();
	await saving;
	assert.deepEqual({ text: reference.model.getText(), dirty: reference.isDirty, saved: textFiles.savedTexts }, { text: 'new draft', dirty: true, saved: ['draft'] });
});

test('failed Save As keeps the untitled draft dirty', async () => {
	const textFiles = new TestTextFileService('unrelated file');
	textFiles.save = async () => { throw new Error('destination is unavailable'); };
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	const signal = new AbortController().signal;
	using reference = await models.acquire({ resource: URI.parse('untitled:/draft'), initialText: 'draft' }, signal);
	await assert.rejects(reference.saveAs(URI.file('/workspace/draft.txt'), signal), /destination is unavailable/);
	assert.deepEqual({ text: reference.model.getText(), dirty: reference.isDirty }, { text: 'draft', dirty: true });
});

for (const editDuringSaveAs of [false, true]) {
	test(`Save As preserves a target edited ${editDuringSaveAs ? 'during acquisition' : 'before the request'}`, async () => {
		const source = URI.file('/source.txt');
		const target = URI.file('/target.txt');
		const writes: TextResourceSaveRequest[] = [];
		using models = uriIdentityServices.createInstance(BrowserTextModelService, {
			onDidChange: Event.None,
			resolve: async ({ resource }: TextResourceResolveRequest) => ({
				resource,
				text: resource.path === source.path ? 'source on disk' : 'target on disk',
				encoding: resource.path === source.path ? 'utf16le' : 'utf8',
				revision: 'initial',
			}),
			save: async (request: TextResourceSaveRequest) => {
				writes.push(request);
				return { revision: 'saved' };
			},
		}, {});
		const signal = new AbortController().signal;
		using sourceReference = await models.acquire({ resource: source }, signal);
		using targetReference = await models.acquire({ resource: target }, signal);
		sourceReference.model.setValue('source draft');
		const pendingSave = editDuringSaveAs ? sourceReference.saveAs(target, signal) : undefined;
		targetReference.model.setValue('target draft');
		const targetVersion = targetReference.model.version;

		await assert.rejects(pendingSave ?? sourceReference.saveAs(target, signal), /Cannot save as 'target\.txt' because it has unsaved changes/u);
		assert.equal(writes.length, 0);
		assert.equal(sourceReference.model.getText(), 'source draft');
		assert.equal(sourceReference.isDirty, true);
		assert.equal(targetReference.model.getText(), 'target draft');
		assert.equal(targetReference.model.version, targetVersion);
		assert.equal(targetReference.isDirty, true);
		assert.equal(models.getEncodingSupport(target)?.getEncoding(), 'utf8');

		await targetReference.revert(signal);
		await sourceReference.saveAs(target, signal);
		assert.equal(writes.length, 1);
		assert.equal(writes[0].resource.toString(), target.toString());
		assert.equal(writes[0].text, 'source draft');
		assert.equal(writes[0].encoding, 'utf16le');
	});
}

test('Stanza text model save tolerates its final reference closing before I/O completes', async () => {
	const pending = deferred<void>();
	const textFiles: ITextFileService = {
		_serviceBrand: undefined,
		onDidSave: Event.None,
		onDidChangeFiles: inertFileChanges,
		async resolve(request) {
			return {
				resource: request.resource,
				text: 'from disk',
				source: TextFileContentSource.FileSystem,
				revision: 'revision-1',
				encoding: 'utf8',
			};
		},
		async save() {
			await pending.promise;
			return { revision: 'revision-2' };
		},
	};
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	const reference = await models.acquire({ resource: URI.file('C:\\project\\main.ts') }, new AbortController().signal);
	reference.model.applyEdits([{
		range: Range.fromPositions(new Position((0) + 1, (0) + 1)),
		text: 'edited ',
	}]);
	const saving = reference.save(new AbortController().signal);
	reference.dispose();
	pending.resolve();
	await saving;
});

test('Stanza text model preserves the source CRLF convention when saving', async () => {
	const textFiles = new TestTextFileService('first\r\nsecond');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	const reference = await models.acquire({ resource: URI.file('C:\\project\\main.ts') }, new AbortController().signal);
	assert.equal(reference.model.getText(), 'first\r\nsecond');
	reference.model.applyEdits([{
		range: Range.fromPositions(new Position((0) + 1, (0) + 1), new Position((0) + 1, (5) + 1)),
		text: 'saved',
	}]);

	await reference.save(new AbortController().signal);
	assert.deepEqual(textFiles.savedTexts, ['saved\r\nsecond']);
});

test('Stanza text model refuses to overwrite externally changed content', async () => {
	const textFiles = new TestTextFileService('from disk');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	const reference = await models.acquire({ resource: URI.file('C:\\project\\main.ts') }, new AbortController().signal);
	reference.model.applyEdits([{
		range: Range.fromPositions(new Position((0) + 1, (0) + 1)),
		text: 'local ',
	}]);
	textFiles.setText('external change');

	await assert.rejects(reference.save(new AbortController().signal), error => error instanceof TextModelConflictError);
	assert.equal(reference.isDirty, true);
	assert.deepEqual(textFiles.savedTexts, []);
});

test('external JSON writes preserve shared dirty references and mark conflicts only after rejected saves', async () => {
	const resource = URI.file('/profile/keybindings.json');
	const source = '[{"key":"ctrl+alt+y","command":"workbench.action.openKeyboardShortcuts"}]';
	const files = new TestTextFileService('[]');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(files), {});
	using first = await models.acquire({ resource }, new AbortController().signal);
	using second = await models.acquire({ resource }, new AbortController().signal);
	files.setText(source);
	await models.refresh(resource);
	assert.deepEqual([first.model.getText(), first.isDirty], [source, false]);
	first.model.setValue('// unsaved\n' + source);
	const version = first.model.version;
	const conflicts: boolean[] = [];
	using listener = second.onDidChangeExternalChange(() => conflicts.push(second.hasExternalChange));
	files.setText('[]');
	await models.refresh(resource);
	assert.deepEqual([first.hasExternalChange, second.hasExternalChange, first.model.getText(), first.model.version, conflicts], [false, false, '// unsaved\n' + source, version, []]);
	await assert.rejects(first.save(new AbortController().signal), TextModelConflictError);
	assert.deepEqual([first.hasExternalChange, second.hasExternalChange, files.savedTexts, first.isDirty, first.model.getText(), conflicts], [true, true, [], true, '// unsaved\n' + source, [true]]);
});

for (const initialText of [undefined, 'bootstrap']) {
	test(`a stale background read cannot replace text or revision acknowledged by an overlapping save (${initialText ?? 'mixed EOL'})`, async () => {
		const resource = URI.file('/project/concurrent-save.txt');
		const files = new TestTextFileService(initialText === undefined ? 'first\r\nsecond\nthird\n' : 'saved', text => createHash('sha256').update(text).digest('hex'));
		const started = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		let delayRead = false;
		using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore({
			_serviceBrand: undefined,
			onDidSave: Event.None,
			onDidChangeFiles: files.onDidChangeFiles,
			resolve: async (request: TextResourceResolveRequest) => {
				const content = await files.resolve(request);
				if (delayRead) { await started.complete(); await release.p; }
				return content;
			},
			save: request => files.save(request),
		}), {});
		using reference = await models.acquire({ resource, ...(initialText === undefined ? {} : { initialText }) }, new AbortController().signal);
		const expectedText = initialText ?? 'first\nsecond\nthird\n';
		const version = reference.model.version;
		delayRead = true;
		const refreshing = models.refresh(resource);
		try {
			await started.p;
			await reference.save(new AbortController().signal);
		} finally {
			await release.complete();
			await refreshing;
		}
		assert.deepEqual([reference.model.getText(), reference.model.version, reference.isDirty, reference.hasExternalChange], [expectedText, version, false, false]);
		reference.model.setValue('later edit');
		await reference.save(new AbortController().signal);
		assert.deepEqual([files.savedTexts, reference.hasExternalChange, reference.isDirty], [[expectedText, 'later edit'], false, false]);
	});
}

for (const completionFails of [false, true]) {
	test(`stale reads preserve save recovery ownership and allow explicit retry (${completionFails})`, async () => {
		const resource = URI.file('/project/recovery-save.txt');
		const files = new TestTextFileService('first\r\nsecond\nthird\n', text => createHash('sha256').update(text).digest('hex'));
		const reading = new DeferredPromise<void>();
		const releaseRead = new DeferredPromise<void>();
		const completing = new DeferredPromise<void>();
		const releaseCompletion = new DeferredPromise<void>();
		let delayRead = false;
		let fail = completionFails;
		const failure = new Error('backup completion failed');
		using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore({
			_serviceBrand: undefined,
			onDidSave: Event.None,
			onDidChangeFiles: files.onDidChangeFiles,
			resolve: async (request: TextResourceResolveRequest) => {
				const content = await files.resolve(request);
				if (delayRead) { await reading.complete(); await releaseRead.p; }
				return content;
			},
			save: request => files.save(request),
		}), {});
		using first = await models.acquire({ resource }, new AbortController().signal);
		using second = await models.acquire({ resource }, new AbortController().signal);
		using participant = models.addSaveCompletionParticipant({
			prepare: async (model, _signal, recovery) => {
				recovery.acknowledge(model.version);
				return async () => {
					await completing.complete();
					await releaseCompletion.p;
					if (fail) throw failure;
				};
			},
		});
		delayRead = true;
		const refreshing = models.refresh(resource);
		await reading.p;
		const saving = first.save(new AbortController().signal).then(() => undefined, error => error as unknown);
		try {
			await completing.p;
			await releaseRead.complete();
			await refreshing;
			assert.deepEqual([second.model.getText(), second.isDirty, second.hasExternalChange, models.hasPendingSaveRecovery(resource)], ['first\nsecond\nthird\n', false, false, true]);
			first.model.setValue('later edit');
		} finally {
			await releaseRead.complete();
			await releaseCompletion.complete();
			await Promise.all([saving, refreshing]);
		}
		const result = await saving;
		if (completionFails) {
			assert.ok(result instanceof TextModelSaveCompletionError && result.fileSaved && result.cause === failure);
			await assert.rejects(models.waitForSaveRecovery(resource), error => error === result);
		} else {
			assert.equal(result, undefined);
			await models.waitForSaveRecovery(resource);
		}
		assert.deepEqual([second.model.getText(), second.isDirty, second.hasExternalChange, models.hasPendingSaveRecovery(resource)], ['later edit', true, false, completionFails]);
		fail = false;
		await first.save(new AbortController().signal);
		assert.deepEqual([files.savedTexts, second.isDirty, second.hasExternalChange, models.hasPendingSaveRecovery(resource)], [['first\nsecond\nthird\n', 'later edit'], false, false, false]);
	});
}

test('refresh waiting for a save cannot read ahead of another queued save', async () => {
	const resource = URI.file('/project/queued-save.txt');
	const files = new TestTextFileService('saved');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(files), {});
	using reference = await models.acquire({ resource }, new AbortController().signal);
	const firstStarted = new DeferredPromise<void>();
	const secondStarted = new DeferredPromise<void>();
	const firstCheckpoint = new DeferredPromise<void>();
	const secondCheckpoint = new DeferredPromise<void>();
	let checkpoints = 0;
	using participant = models.addSaveCompletionParticipant({
		prepare: async () => {
			if (++checkpoints === 1) { await firstStarted.complete(); await firstCheckpoint.p; }
			else { await secondStarted.complete(); await secondCheckpoint.p; }
			return undefined;
		},
	});
	const firstSaving = reference.save(new AbortController().signal);
	await firstStarted.p;
	const refreshing = models.refresh(resource);
	const secondSaving = reference.save(new AbortController().signal);
	try {
		await firstCheckpoint.complete();
		await secondStarted.p;
		await Promise.all([firstSaving, refreshing]);
		assert.deepEqual([files.resolveCount, files.savedTexts, reference.isDirty, models.hasPendingSaveRecovery(resource)], [1, ['saved'], false, true]);
	} finally {
		await firstCheckpoint.complete();
		await secondCheckpoint.complete();
		await Promise.all([firstSaving, secondSaving, refreshing]);
	}
	await models.refresh(resource);
	assert.deepEqual([files.resolveCount, files.savedTexts, reference.hasExternalChange, models.hasPendingSaveRecovery(resource)], [2, ['saved', 'saved'], false, false]);
});

test('Stanza text model reloads clean external changes and reports dirty-model conflicts only on save', async () => {
	const resource = URI.file('C:\\project\\main.ts');
	const textFiles = new TestTextFileService('from disk');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	const reference = await models.acquire({ resource }, new AbortController().signal);

	textFiles.setText('external clean');
	textFiles.fireExternalChange(resource);
	await waitFor(() => reference.model.getText() === 'external clean');
	assert.equal(reference.isDirty, false);
	assert.equal(reference.hasExternalChange, false);

	const stableVersion = reference.model.version;
	textFiles.fireExternalChange(resource);
	await waitFor(() => textFiles.resolveCount === 3);
	assert.equal(reference.model.version, stableVersion);
	assert.equal(reference.hasExternalChange, false);

	reference.model.applyEdits([{
		range: Range.fromPositions(new Position((0) + 1, (0) + 1)),
		text: 'local ',
	}]);
	textFiles.setText('external dirty');
	textFiles.fireExternalChange(resource);
	await models.refresh(resource);
	assert.deepEqual([reference.hasExternalChange, textFiles.resolveCount, reference.model.getText()], [false, 3, 'local external clean']);
	await assert.rejects(reference.save(new AbortController().signal), TextModelConflictError);
	assert.equal(reference.hasExternalChange, true);
	await reference.revert(new AbortController().signal);
	assert.equal(reference.model.getText(), 'external dirty');
	assert.equal(reference.hasExternalChange, false);
});

test('file invalidations and focus checks skip dirty models without advancing their saved revision', async () => {
	const resource = URI.file('/project/main.ts');
	const textFiles = new TestTextFileService('first\r\nsecond\nthird\n');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	using reference = await models.acquire({ resource }, new AbortController().signal);
	const conflicts: boolean[] = [];
	using listener = reference.onDidChangeExternalChange(() => conflicts.push(reference.hasExternalChange));
	reference.model.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'local ' }]);

	textFiles.fireExternalChange();
	await models.refresh(resource);
	assert.deepEqual([reference.isDirty, reference.hasExternalChange, textFiles.resolveCount, conflicts], [true, false, 1, []]);

	textFiles.setText('external');
	await models.refresh(resource);
	assert.deepEqual([reference.isDirty, reference.hasExternalChange, textFiles.resolveCount, conflicts], [true, false, 1, []]);
	await assert.rejects(reference.save(new AbortController().signal), TextModelConflictError);
	await models.refresh(resource);
	assert.deepEqual([reference.hasExternalChange, conflicts, textFiles.savedTexts, textFiles.resolveCount], [true, [true], [], 1]);
});

test('read-only supplied snapshots stay unchanged across filesystem invalidations and focus refresh', async () => {
	const resource = URI.parse('ash-thread-change:/conversation/checkpoint/file.txt#after');
	const textFiles = new TestTextFileService('live file');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	using reference = await models.acquire({ resource, initialText: 'checkpoint text', readOnly: true }, new AbortController().signal);
	textFiles.setText('new branch content');
	textFiles.fireExternalChange();
	textFiles.fireExternalChange(resource);
	await models.refresh(resource);
	assert.deepEqual([reference.model.getText(), reference.isDirty, textFiles.resolveCount], ['checkpoint text', false, 1]);
});

test('concurrent first readers share content resolution while cancellation releases only the departing waiter', async () => {
	const resource = URI.file('/project/shared.ts');
	const started = new DeferredPromise<void>();
	const result = new DeferredPromise<TextResourceContent>();
	let reads = 0;
	let remoteSignal: AbortSignal | undefined;
	using models = uriIdentityServices.createInstance(BrowserTextModelService, {
		onDidChange: Event.None,
		resolve: async (_request: TextResourceResolveRequest, signal: AbortSignal) => { reads++; remoteSignal = signal; void started.complete(); return result.p; },
		save: async () => ({ revision: undefined }),
	}, {});
	const controller = new AbortController();
	const cancelled = models.acquire({ resource }, controller.signal);
	await started.p;
	const survivor = models.acquire({ resource }, new AbortController().signal);
	// Wait until the second acquisition has reached resolution, without timing assumptions.
	await new Promise<void>(resolve => queueMicrotask(() => queueMicrotask(resolve)));
	controller.abort();
	await assert.rejects(cancelled, isCancellationError);
	assert.deepEqual([reads, remoteSignal?.aborted], [1, false]);
	await result.complete({ resource, text: 'shared', revision: '1' });
	using reference = await survivor;
	assert.equal(reference.model.getText(), 'shared');
});

test('abandoned shared reads abort their operation and a retry cannot publish a late result', async () => {
	const resource = URI.file('/project/retry.ts');
	const started = new DeferredPromise<void>();
	const old = new DeferredPromise<TextResourceContent>();
	let firstSignal: AbortSignal | undefined;
	let reads = 0;
	using models = uriIdentityServices.createInstance(BrowserTextModelService, {
		onDidChange: Event.None,
		resolve: async (_request: TextResourceResolveRequest, signal: AbortSignal) => {
			if (++reads === 1) { firstSignal = signal; void started.complete(); return old.p; }
			return { resource, text: 'current', revision: '2' };
		},
		save: async () => ({ revision: undefined }),
	}, {});
	const controller = new AbortController();
	const abandoned = models.acquire({ resource }, controller.signal);
	await started.p;
	controller.abort();
	await assert.rejects(abandoned, isCancellationError);
	assert.equal(firstSignal?.aborted, true);
	using current = await models.acquire({ resource }, new AbortController().signal);
	await old.complete({ resource, text: 'stale', revision: '1' });
	assert.deepEqual([reads, current.model.getText(), models.getModels().length], [2, 'current', 1]);
});

test('failed background file checks preserve clean and dirty editor states', async () => {
	const resource = URI.file('/project/unavailable.ts');
	using changes = new Emitter<IFileChangeEvent>();
	const failure = new Error('File service is unavailable');
	let unavailable = false;
	const textFiles: ITextFileService = {
		_serviceBrand: undefined,
		onDidSave: Event.None,
		onDidChangeFiles: changes.event,
		resolve: async () => {
			if (unavailable) throw failure;
			return { resource, text: 'saved', revision: '1', encoding: 'utf8', source: TextFileContentSource.FileSystem };
		},
		save: async () => ({ revision: '1' }),
	};
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	using reference = await models.acquire({ resource }, new AbortController().signal);
	unavailable = true;
	const errors: unknown[][] = [];
	const logged = deferred<void>();
	const originalError = console.error;
	console.error = (...args: unknown[]) => { errors.push(args); logged.resolve(); };
	try {
		changes.fire({ resources: undefined });
		await logged.promise;
		assert.deepEqual([reference.isDirty, reference.hasExternalChange, reference.model.getText(), errors], [false, false, 'saved', [['Could not refresh open file', failure]]]);
	} finally {
		console.error = originalError;
	}
	reference.model.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'local ' }]);
	await models.refresh(resource);
	assert.deepEqual([reference.isDirty, reference.hasExternalChange, reference.model.getText()], [true, false, 'local saved']);
	unavailable = false;
	await models.refresh(resource);
	assert.equal(reference.hasExternalChange, false);
});

test('a background read that overlaps local edits leaves the saved revision and editor state untouched', async () => {
	const resource = URI.file('/project/concurrent.txt');
	const textFiles = new TestTextFileService('saved');
	const started = deferred<void>();
	const proceed = deferred<void>();
	let delayRead = false;
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore({
		_serviceBrand: undefined,
		onDidSave: Event.None,
		onDidChangeFiles: textFiles.onDidChangeFiles,
		resolve: async (request: TextResourceResolveRequest) => {
			if (delayRead) {
				started.resolve();
				await proceed.promise;
			}
			return textFiles.resolve(request);
		},
		save: request => textFiles.save(request),
	}), {});
	using reference = await models.acquire({ resource }, new AbortController().signal);
	textFiles.setText('external');
	delayRead = true;
	const refreshing = models.refresh(resource);
	await started.promise;
	reference.model.applyOperations([{ range: new Range(1, 1, 1, 1), text: 'local ' }]);
	proceed.resolve();
	await refreshing;
	assert.deepEqual([reference.model.getText(), reference.isDirty, reference.hasExternalChange], ['local saved', true, false]);
	await assert.rejects(reference.save(new AbortController().signal), TextModelConflictError);
	assert.equal(reference.hasExternalChange, true);
});

test('simultaneous focus refreshes share one read and publish one model update', async () => {
	const resource = URI.file('/project/shared-refresh.txt');
	using changes = new Emitter<TextResourceChangeEvent>();
	const started = new DeferredPromise<void>();
	const content = new DeferredPromise<TextResourceContent>();
	let reads = 0;
	using models = uriIdentityServices.createInstance(BrowserTextModelService, {
		onDidChange: changes.event,
		resolve: async () => {
			if (++reads === 1) return { resource, text: 'initial', revision: '1' };
			await started.complete();
			return content.p;
		},
		save: async () => ({ revision: 'saved' }),
	}, {});
	using reference = await models.acquire({ resource }, new AbortController().signal);
	const first = models.refresh(resource);
	const second = models.refresh(resource);
	const third = models.refresh(resource);
	await started.p;
	assert.equal(reads, 2);
	await content.complete({ resource, text: 'latest', revision: '2' });
	await Promise.all([first, second, third]);
	assert.equal(reads, 2);
	assert.equal(reference.model.getValue(), 'latest');
	assert.equal(reference.isDirty, false);
});

test('watcher bursts retire a stale read and request one fresh read without replaying writes', async () => {
	const resource = URI.file('/project/invalidated-refresh.txt');
	using changes = new Emitter<TextResourceChangeEvent>();
	const started = new DeferredPromise<void>();
	const content = new DeferredPromise<TextResourceContent>();
	let reads = 0;
	let writes = 0;
	let staleSignal: AbortSignal | undefined;
	using models = uriIdentityServices.createInstance(BrowserTextModelService, {
		onDidChange: changes.event,
		resolve: async (_request: TextResourceResolveRequest, signal: AbortSignal) => {
			if (++reads === 1) return { resource, text: 'initial', revision: '1' };
			if (reads === 2) { staleSignal = signal; await started.complete(); return content.p; }
			return { resource, text: 'latest', revision: '3' };
		},
		save: async (request: TextResourceSaveRequest) => {
			writes++;
			assert.equal(request.expectedRevision, '3');
			return { revision: '4' };
		},
	}, {});
	using reference = await models.acquire({ resource }, new AbortController().signal);
	const observed: string[] = [];
	using listener = reference.model.onDidChangeContent(() => observed.push(reference.model.getValue()));
	const refreshing = models.refresh(resource);
	await started.p;
	for (let index = 0; index < 3; index++) changes.fire({ resources: [resource] });
	assert.equal(staleSignal?.aborted, true);
	assert.equal(reads, 2);
	await content.complete({ resource, text: 'obsolete', revision: '2' });
	await refreshing;
	assert.equal(reads, 3);
	assert.deepEqual(observed, ['latest']);
	reference.model.setValue('local edit');
	await reference.save(new AbortController().signal);
	assert.equal(writes, 1);
});

test('closing the last view aborts its refresh and ignores a provider that returns after cancellation', async () => {
	const resource = URI.file('/project/closed-refresh.txt');
	using changes = new Emitter<TextResourceChangeEvent>();
	const started = new DeferredPromise<void>();
	const content = new DeferredPromise<TextResourceContent>();
	let reads = 0;
	let readSignal: AbortSignal | undefined;
	using models = uriIdentityServices.createInstance(BrowserTextModelService, {
		onDidChange: changes.event,
		resolve: async (_request: TextResourceResolveRequest, signal: AbortSignal) => {
			if (++reads === 1) return { resource, text: 'initial', revision: '1' };
			readSignal = signal;
			await started.complete();
			return content.p;
		},
		save: async () => ({ revision: '2' }),
	}, {});
	const reference = await models.acquire({ resource }, new AbortController().signal);
	const refreshing = models.refresh(resource);
	await started.p;
	reference.dispose();
	assert.equal(readSignal?.aborted, true);
	await content.complete({ resource, text: 'late', revision: '2' });
	await refreshing;
	assert.deepEqual(models.getModels(), []);
	assert.equal(reads, 2);
});

test('undoing local edits clears a rejected-save conflict when the model returns to its saved state', async () => {
	const resource = URI.file('/project/undo-conflict.txt');
	const textFiles = new TestTextFileService('saved');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	using reference = await models.acquire({ resource }, new AbortController().signal);
	reference.model.applyOperations([{ range: new Range(1, 1, 1, 1), text: 'local ' }]);
	textFiles.setText('external');
	await assert.rejects(reference.save(new AbortController().signal), TextModelConflictError);
	reference.model.undo();
	assert.deepEqual([reference.model.getText(), reference.isDirty, reference.hasExternalChange], ['saved', false, false]);
	await models.refresh(resource);
	assert.deepEqual([reference.model.getText(), reference.isDirty, reference.hasExternalChange], ['external', false, false]);
});

test('workspace rescans do not read untitled documents or mark them conflicted', async () => {
	const textFiles = new TestTextFileService('unrelated');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	using reference = await models.acquire({ resource: URI.parse('untitled:/draft'), initialText: 'draft' }, new AbortController().signal);
	textFiles.fireExternalChange();
	await models.refresh(reference.resource);
	assert.deepEqual([reference.isDirty, reference.hasExternalChange, textFiles.resolveCount], [true, false, 1]);
});


test('file publication waits for its checkpoint and save acknowledgement waits for recovery completion', async () => {
	const files = new TestTextFileService('original');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(files), {});
	using first = await models.acquire({ resource: URI.file('/save/main.ts') }, new AbortController().signal);
	using second = await models.acquire({ resource: first.resource }, new AbortController().signal);
	const preparing = new DeferredPromise<void>();
	const checkpoint = new DeferredPromise<void>();
	const completing = new DeferredPromise<void>();
	const completion = new DeferredPromise<void>();
	const snapshots: string[] = [];
	using participant = models.addSaveCompletionParticipant({
		prepare: async model => {
			snapshots.push(model.getText());
			await preparing.complete();
			await checkpoint.p;
			return async savedText => { snapshots.push(savedText); await completing.complete(); await completion.p; };
		}
	});
	first.model.setValue('saved');
	let acknowledged = false;
	const saving = first.save(new AbortController().signal).then(() => { acknowledged = true; });
	try {
		await preparing.p;
		assert.deepEqual([files.savedTexts, second.isDirty, acknowledged], [[], true, false]);
		await checkpoint.complete();
		await completing.p;
		assert.deepEqual([files.savedTexts, second.isDirty, acknowledged, snapshots], [['saved'], false, false, ['saved', 'saved']]);
	} finally {
		await checkpoint.complete();
		await completion.complete();
		await saving;
	}
});

test('a rejected checkpoint does not publish the file and retry saves current user text', async () => {
	const files = new TestTextFileService('original');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(files), {});
	using reference = await models.acquire({ resource: URI.file('/save/main.ts') }, new AbortController().signal);
	const rejection = new Error('checkpoint failed');
	let fail = true;
	using participant = models.addSaveCompletionParticipant({
		prepare: async () => {
			if (fail) throw rejection;
			return async () => { };
		}
	});
	reference.model.setValue('first edit');
	await assert.rejects(reference.save(new AbortController().signal), error => error === rejection);
	assert.deepEqual([files.savedTexts, reference.isDirty], [[], true]);
	reference.model.setValue('newer edit');
	fail = false;
	await reference.save(new AbortController().signal);
	assert.deepEqual([files.savedTexts, reference.model.getText(), reference.isDirty], [['newer edit'], 'newer edit', false]);
});

for (const editedDuringCompletion of [false, true]) {
	test(`post-publication failure keeps the real baseline and retry preserves later edits (${editedDuringCompletion})`, async () => {
		const files = new TestTextFileService('original');
		using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(files), {});
		using reference = await models.acquire({ resource: URI.file('/save/main.ts') }, new AbortController().signal);
		const started = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		const failure = new Error('backup deletion failed');
		let fail = true;
		using participant = models.addSaveCompletionParticipant({
			prepare: async () => async () => {
				if (fail) { await started.complete(); await release.p; throw failure; }
			}
		});
		reference.model.setValue('saved');
		const saving = reference.save(new AbortController().signal);
		const rejected = assert.rejects(saving, error => error instanceof TextModelSaveCompletionError && error.fileSaved && error.cause === failure);
		await started.p;
		if (editedDuringCompletion) reference.model.setValue('later edit');
		await release.complete();
		await rejected;
		assert.deepEqual([files.savedTexts, reference.model.getText(), reference.isDirty], [['saved'], editedDuringCompletion ? 'later edit' : 'saved', editedDuringCompletion]);
		fail = false;
		await reference.save(new AbortController().signal);
		assert.deepEqual([files.savedTexts, reference.isDirty], [['saved', editedDuringCompletion ? 'later edit' : 'saved'], false]);
	});
}

test('cancellation during checkpoint settles recovery before releasing the queue without publishing', async () => {
	const files = new TestTextFileService('original');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(files), {});
	using reference = await models.acquire({ resource: URI.file('/save/main.ts') }, new AbortController().signal);
	const started = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	let completed = false;
	using participant = models.addSaveCompletionParticipant({
		prepare: async () => {
			await started.complete();
			await release.p;
			return async () => { completed = true; };
		}
	});
	reference.model.setValue('user edit');
	const controller = new AbortController();
	const saving = reference.save(controller.signal);
	const rejected = assert.rejects(saving, isCancellationError);
	await started.p;
	controller.abort();
	await release.complete();
	await rejected;
	assert.deepEqual([files.savedTexts, reference.isDirty, completed], [[], true, false]);
});

test('recovery completion still runs after publication even when cancellation arrives or editing participants are skipped', async () => {
	const files = new TestTextFileService('original');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(files), {});
	using reference = await models.acquire({ resource: URI.file('/save/main.ts') }, new AbortController().signal);
	const started = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	const calls: string[] = [];
	using editing = models.addSaveParticipant({ participate: async () => { calls.push('editing'); } });
	using recovery = models.addSaveCompletionParticipant({
		prepare: async model => {
			calls.push('checkpoint:' + model.getText());
			return async text => { await started.complete(); await release.p; calls.push('completed:' + text); };
		}
	});
	reference.model.setValue('saved');
	const controller = new AbortController();
	const saving = reference.save(controller.signal, { skipSaveParticipants: true });
	await started.p;
	controller.abort();
	await release.complete();
	await saving;
	assert.deepEqual([files.savedTexts, calls, reference.isDirty], [['saved'], ['checkpoint:saved', 'completed:saved'], false]);
});

class TestTextFileService implements ITextFileService {
	declare readonly _serviceBrand: undefined;
	readonly onDidSave = Event.None;
	resolveCount = 0;
	readonly savedTexts: string[] = [];
	private readonly fileChanges = new Emitter<IFileChangeEvent>();
	private revision = 1;
	readonly onDidChangeFiles = this.fileChanges.event;

	constructor(private text: string, private readonly revisionOfText?: (text: string) => string) { }

	async resolve(request: { resource: URI; bootstrapText?: string; }) {
		this.resolveCount += 1;
		return {
			resource: request.resource,
			text: request.bootstrapText ?? this.text,
			source: request.bootstrapText === undefined ? TextFileContentSource.FileSystem : TextFileContentSource.Bootstrap,
			revision: request.bootstrapText === undefined ? this.currentRevision() : undefined,
			encoding: 'utf8' as const,
		};
	}

	async save(request: TextFileSaveRequest): Promise<{ readonly revision: string | undefined; }> {
		if (request.expectedRevision !== undefined && request.expectedRevision !== this.currentRevision()) {
			throw new TextFileSaveConflictError(request.resource);
		}
		this.savedTexts.push(request.text);
		this.text = request.text;
		this.revision += 1;
		return { revision: this.currentRevision() };
	}

	setText(text: string): void {
		this.text = text;
		this.revision += 1;
	}

	fireExternalChange(resource?: URI): void {
		this.fileChanges.fire(Object.freeze({ resources: resource ? Object.freeze([resource]) : undefined }));
	}

	private currentRevision(): string {
		return this.revisionOfText?.(this.text) ?? `revision-${this.revision}`;
	}
}

function inertFileChanges() {
	return {
		dispose() { },
		[Symbol.dispose]() { },
	};
}

async function waitFor(predicate: () => boolean): Promise<void> {
	for (let attempt = 0; attempt < 20; attempt += 1) {
		if (predicate()) return;
		await new Promise(resolve => setTimeout(resolve, 0));
	}
	assert.fail('Timed out waiting for Stanza external file synchronization');
}

function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void; } {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(resolver => {
		resolve = resolver;
	});
	return { promise, resolve };
}

test('Workbench file models observe their hosts language configuration registrations', async () => {
	using configurations = new TestLanguageConfigurationService();
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(new TestTextFileService('{value}')), {
		languageConfigurationService: configurations,
	});
	using reference = await models.acquire({ resource: URI.file('/example.ts'), languageId: 'typescript' }, new AbortController().signal);
	const pairs = reference.model.bracketPairs;
	assert.equal(pairs.matchBracket(new Position(1, 1)), null);
	const registration = configurations.register('typescript', { brackets: [['{', '}']] });
	assert.deepEqual(pairs.matchBracket(new Position(1, 1)), [new Range(1, 1, 1, 2), new Range(1, 7, 1, 8)]);
	registration.dispose();
	assert.equal(pairs.matchBracket(new Position(1, 1)), null);
});


test('file model observers see one shared model, language changes and final release', async () => {
	using languages = new LanguageService();
	using typescript = languages.registerLanguage({ id: 'typescript' });
	using rust = languages.registerLanguage({ id: 'rust' });
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(new TestTextFileService('content')), { languageService: languages });
	const resource = URI.parse('untitled:/observer');
	const events: string[] = [];
	using added = models.onModelAdded(model => { assert.equal(models.getModel(resource), model); events.push('added:' + model.getLanguageId()); });
	using changed = models.onModelLanguageChanged(event => events.push(event.oldLanguageId + '->' + event.model.getLanguageId()));
	using removed = models.onModelRemoved(model => { assert.equal(models.getModel(resource), null); assert.equal(model.getValue(), 'content'); assert.ok(model.getVersionId() > 0); events.push('removed'); });
	const first = await models.acquire({ resource, languageId: 'typescript' }, new AbortController().signal);
	const second = await models.acquire({ resource }, new AbortController().signal);
	first.model.setLanguage(languages.createById('rust'));
	first.dispose();
	assert.equal(models.getModel(resource), second.model);
	second.dispose();
	assert.deepEqual(events, ['added:typescript', 'typescript->rust', 'removed']);
	using reopened = await models.acquire({ resource, languageId: 'typescript' }, new AbortController().signal);
	models.dispose();
	assert.equal(models.getModel(resource), null);
	assert.deepEqual(events.slice(3), ['added:typescript', 'removed']);
});

test('mixed line endings reload as a clean model and save with the model EOL', async () => {
	const resource = URI.file('C:\\project\\mixed.txt');
	const textFiles = new TestTextFileService('original\n');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	using reference = await models.acquire({ resource }, new AbortController().signal);
	textFiles.setText('first\r\nsecond\nthird\n');
	await models.refresh(resource);
	assert.deepEqual({ text: reference.model.getText(), dirty: reference.isDirty }, { text: 'first\nsecond\nthird\n', dirty: false });
	await reference.save(new AbortController().signal);
	assert.deepEqual(textFiles.savedTexts, ['first\nsecond\nthird\n']);
});

test('saving an explicit model EOL change does not restore the original file EOL', async () => {
	const textFiles = new TestTextFileService('first\r\nsecond');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	using reference = await models.acquire({ resource: URI.file('C:\\project\\eol.txt') }, new AbortController().signal);
	reference.model.pushEOL(EndOfLineSequence.LF);
	await reference.save(new AbortController().signal);
	assert.deepEqual(textFiles.savedTexts, ['first\nsecond']);
});

test('external file reload is one undo step and retains earlier saved edits', async () => {
	const resource = URI.file('C:\\project\\reload.txt');
	const textFiles = new TestTextFileService('first\nsecond');
	using models = uriIdentityServices.createInstance(BrowserTextModelService, new BrowserTextResourceStore(textFiles), {});
	using reference = await models.acquire({ resource }, new AbortController().signal);
	reference.model.applyOperations([{ range: new Range(1, 6, 1, 6), text: '!' }]);
	await reference.save(new AbortController().signal);
	const dirtyEvents: boolean[] = [];
	using listener = reference.onDidChangeDirty(() => dirtyEvents.push(reference.isDirty));
	textFiles.setText('external\r\nsecond');
	await models.refresh(resource);
	assert.deepEqual({ text: reference.model.getText(), dirty: reference.isDirty, events: dirtyEvents }, {
		text: 'external\r\nsecond', dirty: false, events: [],
	});
	reference.model.undo();
	assert.deepEqual({ text: reference.model.getText(), dirty: reference.isDirty }, { text: 'first!\nsecond', dirty: true });
	reference.model.undo();
	assert.equal(reference.model.getText(), 'first\nsecond');
	reference.model.redo();
	reference.model.redo();
	assert.deepEqual({ text: reference.model.getText(), dirty: reference.isDirty }, { text: 'external\r\nsecond', dirty: false });
});

test('encoding saves retain the captured codec and later encoding changes remain dirty', async () => {
	const { EncodingMode } = await import('../../../../services/textfile/common/textfiles.js');
	const started = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	const writes: { text: string; encoding: string | undefined; expectedRevision: string | undefined; }[] = [];
	using models = uriIdentityServices.createInstance(BrowserTextModelService, {
		onDidChange: Event.None,
		resolve: async (request: TextResourceResolveRequest) => ({ resource: request.resource, text: '中文', revision: 'initial', encoding: 'utf8' }),
		save: async (request: TextResourceSaveRequest) => {
			writes.push({ text: request.text, encoding: request.encoding, expectedRevision: request.expectedRevision });
			if (writes.length === 1) { await started.complete(); await release.p; }
			return { revision: `saved-${writes.length}` };
		},
	}, {});
	using reference = await models.acquire({ resource: URI.file('/encoding.txt') }, new AbortController().signal);
	const support = models.getEncodingSupport(reference.resource)!;
	const first = support.setEncoding('gbk', EncodingMode.Encode);
	await started.p;
	assert.equal(reference.isDirty, true);
	const second = support.setEncoding('utf16le', EncodingMode.Encode);
	reference.model.applyEdits([{ range: new Range(1, 3, 1, 3), text: '!' }]);
	await release.complete();
	await Promise.all([first, second]);
	assert.deepEqual(writes, [{ text: '中文', encoding: 'gbk', expectedRevision: 'initial' }, { text: '中文', encoding: 'utf16le', expectedRevision: 'saved-1' }]);
	assert.equal(support.getEncoding(), 'utf16le');
	assert.equal(reference.isDirty, true);
	await reference.save(new AbortController().signal);
	assert.equal(reference.isDirty, false);
});

test('failed encoding saves preserve dirty preference and revert restores persisted encoding', async () => {
	const { EncodingMode } = await import('../../../../services/textfile/common/textfiles.js');
	const reads: (string | undefined)[] = [];
	using models = uriIdentityServices.createInstance(BrowserTextModelService, {
		onDidChange: Event.None,
		resolve: async (request: TextResourceResolveRequest) => { reads.push(request.encoding); return { resource: request.resource, text: '🦀', revision: 'initial', encoding: 'utf8' }; },
		save: async () => { throw new Error('unmappable'); },
	}, {});
	using reference = await models.acquire({ resource: URI.file('/encoding.txt') }, new AbortController().signal);
	const support = models.getEncodingSupport(reference.resource)!;
	await assert.rejects(support.setEncoding('gbk', EncodingMode.Encode), /unmappable/);
	assert.equal(reference.isDirty, true);
	assert.equal(support.getEncoding(), 'gbk');
	assert.equal(reference.model.getText(), '🦀');
	await reference.revert(new AbortController().signal);
	assert.equal(reference.isDirty, false);
	assert.equal(support.getEncoding(), 'utf8');
	assert.deepEqual(reads, [undefined, 'utf8']);
});

test('reopening with encoding refuses dirty edits including edits arriving during the read', async () => {
	const { EncodingMode } = await import('../../../../services/textfile/common/textfiles.js');
	const started = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	using models = uriIdentityServices.createInstance(BrowserTextModelService, {
		onDidChange: Event.None,
		resolve: async (request: TextResourceResolveRequest) => {
			if (request.encoding) { await started.complete(); await release.p; }
			return { resource: request.resource, text: request.encoding ? 'decoded' : 'original', revision: 'initial', encoding: request.encoding ?? 'utf8' };
		},
		save: async () => ({ revision: 'saved' }),
	}, {});
	using reference = await models.acquire({ resource: URI.file('/encoding.txt') }, new AbortController().signal);
	const support = models.getEncodingSupport(reference.resource)!;
	const decoding = support.setEncoding('gbk', EncodingMode.Decode);
	await started.p;
	reference.model.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'user ' }]);
	await release.complete();
	await assert.rejects(decoding, /document changed/);
	assert.equal(reference.model.getText(), 'user original');
	assert.equal(support.getEncoding(), 'utf8');
	assert.equal(reference.isDirty, true);
	await assert.rejects(support.setEncoding('gbk', EncodingMode.Decode), /Save or revert/);
});

test('untitled encoding preferences reach Save As and encoding reload keeps a leading content BOM', async () => {
	const { EncodingMode } = await import('../../../../services/textfile/common/textfiles.js');
	const writes: (string | undefined)[] = [];
	using models = uriIdentityServices.createInstance(BrowserTextModelService, {
		onDidChange: Event.None,
		resolve: async (request: TextResourceResolveRequest) => ({ resource: request.resource, text: request.bootstrapText ?? '\uFEFFcontent', revision: undefined, encoding: request.encoding ?? 'utf8' }),
		save: async (request: TextResourceSaveRequest) => { writes.push(request.encoding); return { revision: 'saved' }; },
	}, {});
	using reference = await models.acquire({ resource: URI.parse('untitled:/encoding.txt'), initialText: 'draft' }, new AbortController().signal);
	await models.getEncodingSupport(reference.resource)!.setEncoding('utf16be', EncodingMode.Encode);
	assert.equal(writes.length, 0);
	await reference.saveAs(URI.file('/saved.txt'), new AbortController().signal);
	assert.deepEqual(writes, ['utf16be']);
	assert.equal(reference.isDirty, false);
	using persisted = await models.acquire({ resource: URI.file('/encoding.txt') }, new AbortController().signal);
	await models.getEncodingSupport(persisted.resource)!.setEncoding('utf16le', EncodingMode.Decode);
	assert.equal(persisted.model.getText(), '\uFEFFcontent');
	assert.equal(models.getEncodingSupport(persisted.resource)!.getEncoding(), 'utf16le');
});

test('an explicit editor input encoding reaches the first file read and later saves', async () => {
	const reads: (string | undefined)[] = [];
	const writes: (string | undefined)[] = [];
	using models = uriIdentityServices.createInstance(BrowserTextModelService, {
		onDidChange: Event.None,
		resolve: async (request: TextResourceResolveRequest) => { reads.push(request.encoding); return { resource: request.resource, text: '中文', encoding: request.encoding, revision: 'initial' }; },
		save: async (request: TextResourceSaveRequest) => { writes.push(request.encoding); return { revision: 'saved' }; },
	}, {});
	using reference = await models.acquire({ resource: URI.file('/legacy.txt'), encoding: 'gbk' }, new AbortController().signal);
	assert.equal(reference.model.getText(), '中文');
	assert.deepEqual(reads, ['gbk']);
	assert.equal(models.getEncodingSupport(reference.resource)!.getEncoding(), 'gbk');
	await reference.save(new AbortController().signal);
	assert.deepEqual(writes, ['gbk']);
});

const modelFeatures = registerTextModelFeatures(createTextModelFeatures);
suiteTeardown(() => modelFeatures.dispose());
