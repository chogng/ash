import '../../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { SymbolKind, type IWorkspaceSymbol } from '../../../../../../editor/common/languages.js';
import { ContextKeyService, IContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IsSessionsWindowContext } from '../../../../../common/contextkeys.js';
import { captureChatDraft, resolveChatContextAttachment } from '../../../../../services/chat/common/chatContextService.js';
import { markLocalAttachment, restoreChatVariableEntry } from '../../../common/attachments/chatVariableEntries.js';
import { validateOpenAgentsWindow } from '../../../../../../platform/native/common/nativeHost.js';
import { FileKind, IFileService } from '../../../../../../platform/files/common/files.js';
import { ImageResizeService } from '../../../../../../platform/imageResize/browser/imageResizeService.js';
import { IImageResizeService } from '../../../../../../platform/imageResize/common/imageResizeService.js';
import { getSingletonServiceDescriptors } from '../../../../../../platform/instantiation/common/extensions.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { createBinaryDiffEditorInput, createDiffEditorInput } from '../../../../../common/editor/diffEditorInput.js';
import { IWorkingCopyService } from '../../../../../services/workingCopy/common/workingCopyService.js';
import '../../../browser/chat.shared.contribution.js';
import { IChatAttachmentResolveService } from '../../../browser/attachments/chatAttachmentResolveService.js';
import { ChatContextService, IChatContextService } from '../../../browser/contextContrib/chatContextService.js';
import { ChatContextPickService, IChatContextPickService } from '../../../browser/attachments/chatContextPickService.js';
import { IExtensionService } from '../../../../../services/extensions/common/extensionService.js';

function services(resources: DisposableStore, read: () => Promise<string>, options: { readonly text?: string; readonly files?: IFileService; readonly workingCopies?: IWorkingCopyService; } = {}): InstantiationService {
	const owner = resources.add(new InstantiationService());
	const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IChatAttachmentResolveService)![1];
	owner.registerCollection(new ServiceCollection([IChatAttachmentResolveService, descriptor]));
	owner.registerInstance(IFileService, options.files ?? { hasProvider: () => true, stat: async () => ({ kind: FileKind.File }), readFile: async () => ({ content: await read() }) } as unknown as IFileService);
	owner.registerInstance(IContextKeyService, resources.add(new ContextKeyService()));
	owner.registerInstance(IImageResizeService, new ImageResizeService());
	owner.registerInstance(IWorkingCopyService, options.workingCopies ?? {
		get: () => options.text === undefined ? [] : [{ backupKind: 'text', isDirty: true, backup: () => options.text }],
	} as unknown as IWorkingCopyService);
	owner.registerInstance(IChatContextPickService, new ChatContextPickService());
	owner.registerInstance(IExtensionService, { activateByEvent: async () => { } } as unknown as IExtensionService);
	owner.registerInstance(IChatContextService, resources.add(owner.createInstance(ChatContextService)));
	return owner;
}

test('Agent Window file references survive drafts and submission without reading saved files', async () => {
	using resources = new DisposableStore();
	const owner = services(resources, async () => assert.fail('No disk reads'));
	IsSessionsWindowContext.bindTo(owner.get(IContextKeyService)).set(true);
	const resolver = owner.get(IChatAttachmentResolveService);
	const resource = URI.file('/home/Empty File.txt');
	const file = await resolver.resolveResourceAttachContext(resource, false);
	assert.equal(file.kind, 'file');
	assert.equal(file.resource, resource);
	assert.equal(file.fileReference, true);
	const expected = { name: 'Empty File.txt', content: 'File: file:///home/Empty%20File.txt' };
	assert.deepEqual(await resolveChatContextAttachment(file), expected);
	assert.deepEqual(await (await resolver.resolveEditorAttachContext({ resource }))!.resolve(), expected);
	const draft = await captureChatDraft(file.name, [{ ...file, reference: { start: 0, end: file.name.length } }]);
	const entry = validateOpenAgentsWindow({ draft })!.draft!.contexts[0]!;
	assert.equal(entry.content, '');
	const restored = restoreChatVariableEntry(entry);
	assert.equal(restored.fileReference, true);
	assert.deepEqual(await resolveChatContextAttachment(restored), { ...expected, reference: entry.reference });
	const legacy = restoreChatVariableEntry({ ...entry, fileReference: undefined, content: 'Original snapshot' });
	assert.equal((await legacy.resolve()).content, 'Original snapshot');
	assert.throws(() => validateOpenAgentsWindow({ draft: { ...draft, contexts: [{ ...entry, resource: 'command:other' }] } }));
});

test('Open text editors skip file metadata and only snapshot unsaved or selected text', async () => {
	using resources = new DisposableStore();
	const resource = URI.file('/workspace/a.ts');
	let backups = 0;
	const copy = { backupKind: 'text', isDirty: false, backup: () => { backups++; return 'open text'; } };
	const owner = services(resources, async () => assert.fail('Open editors must not read disk'), {
		workingCopies: { get: (uri: URI) => uri.toString() === resource.toString() ? [copy] : [] } as unknown as IWorkingCopyService,
		files: {
			hasProvider: () => true,
			stat: async () => assert.fail('An open text file needs no directory lookup'),
		} as unknown as IFileService,
	});
	IsSessionsWindowContext.bindTo(owner.get(IContextKeyService)).set(true);
	const resolver = owner.get(IChatAttachmentResolveService);
	const saved = await resolver.resolveEditorAttachContext({ resource });
	assert.equal(saved?.fileReference, true);
	assert.equal(backups, 0);
	const version = await resolver.resolveEditorAttachContext({ resource: URI.file('/workspace/history.png'), readOnly: true, initialText: 'displayed text' });
	assert.equal((await version!.resolve()).content, 'displayed text');
	const selection = await resolver.resolveEditorAttachContext({ resource: resource.with({ fragment: '1,1-1,5' }) });
	assert.equal((await selection!.resolve()).content, 'open');
	copy.isDirty = true;
	const dirty = await resolver.resolveEditorAttachContext({ resource });
	assert.equal((await dirty!.resolve()).content, 'open text');
	assert.equal(backups, 2);
});

test('Agent Window file references carry local read consent only from a native selection, including restored drafts', async () => {
	using resources = new DisposableStore();
	const owner = services(resources, async () => assert.fail('No disk reads'));
	IsSessionsWindowContext.bindTo(owner.get(IContextKeyService)).set(true);
	const resolver = owner.get(IChatAttachmentResolveService);
	for (const directory of [false, true]) {
		const resource = URI.file('/outside/Shared');
		const entry = await resolver.resolveResourceAttachContext(resource, directory);
		assert.equal((await resolveChatContextAttachment(entry)).localAttachment, undefined);
		const selected = markLocalAttachment(entry);
		const draft = await captureChatDraft(entry.name, [selected]);
		const restored = restoreChatVariableEntry(validateOpenAgentsWindow({ draft })!.draft!.contexts[0]!);
		for (const attachment of [selected, restored]) {
			assert.deepEqual((await resolveChatContextAttachment(attachment)).localAttachment, {
				kind: directory ? 'directory' : 'file', uri: resource.toString(),
			});
		}
		assert.throws(() => validateOpenAgentsWindow({ draft: { ...draft, contexts: [{ ...draft.contexts[0], resource: 'ash-remote://host/Shared' }] } }));
	}
});

test('Agent Window keeps unsaved edits, explicit editor versions and code selections as content', async () => {
	using resources = new DisposableStore();
	const owner = services(resources, async () => assert.fail('No disk reads'), { text: 'Unsaved changes' });
	IsSessionsWindowContext.bindTo(owner.get(IContextKeyService)).set(true);
	const resolver = owner.get(IChatAttachmentResolveService);
	const resource = URI.file('/workspace/a.ts');
	assert.equal((await (await resolver.resolveResourceAttachContext(resource, false)).resolve()).content, 'Unsaved changes');
	assert.equal((await (await resolver.resolveEditorAttachContext({ resource }))!.resolve()).content, 'Unsaved changes');
	assert.equal((await (await resolver.resolveEditorAttachContext({ resource, readOnly: true, initialText: 'Version' }))!.resolve()).content, 'Version');
	const selection = await resolver.resolveResourceAttachContext(URI.parse('file:///workspace/a.ts#1,1-1,8'), false);
	assert.equal((await selection.resolve()).content, 'Unsaved');
});

test('A selected folder is a URI reference without a workspace lookup or file read', async () => {
	using resources = new DisposableStore();
	const resolver = services(resources, async () => assert.fail('A folder reference must not read files')).get(IChatAttachmentResolveService);
	const resource = URI.file('/home/Empty Folder');
	const folder = await resolver.resolveResourceAttachContext(resource, true);
	assert.equal(folder.kind, 'directory');
	assert.equal(folder.resource, resource);
	assert.equal(folder.name, 'Empty Folder');
	assert.deepEqual(await folder.resolve(), { name: 'Empty Folder', content: 'Directory: file:///home/Empty%20Folder' });
	await assert.rejects(resolver.resolveResourceAttachContext(resource, true, AbortSignal.abort()), isCancellationError);
});

test('Registered attachment resolver requires its real services before creation', () => {
	using owner = new InstantiationService();
	const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IChatAttachmentResolveService)![1];
	assert.throws(() => owner.createInstance(descriptor), /Unknown service: fileService/u);
});

test('custom editor context resolves through its provider before binary file fallback and remains a snapshot', async () => {
	using resources = new DisposableStore();
	const owner = services(resources, async () => { assert.fail('The provider owns this document'); });
	const contexts = owner.get(IChatContextService);
	let source = 'First PDF text';
	contexts.registerChatResourceContextProvider('test.pdf', { viewType: 'pdf' }, {
		provideChatContext: async resource => ({ handle: 1, label: 'PDF', resourceUri: resource }),
		resolveChatContext: async item => ({ ...item, value: source }),
	});
	const result = await owner.get(IChatAttachmentResolveService).resolveEditorAttachContext({
		resource: URI.file('/report.pdf'), editorId: 'pdf', contentType: 'application/octet-stream', initialBytes: new Uint8Array([1]),
	});
	assert.ok(result);
	source = 'Changed after selection';
	contexts.unregisterChatContextProvider('test.pdf');
	assert.deepEqual(await result.resolve(), { name: 'PDF', content: 'First PDF text' });
});

test('Editor context reads the modified working copy and freezes the selected content', async () => {
	using resources = new DisposableStore();
	const owner = services(resources, async () => { assert.fail('A dirty editor must not read disk'); }, { text: 'Unsaved modified text' });
	const resolver = owner.get(IChatAttachmentResolveService);
	const modified = URI.file('/workspace/modified.ts');
	const input = createDiffEditorInput({ resource: URI.file('/workspace/original.ts') }, { resource: modified, initialText: 'Initial text' });
	const attachment = await resolver.resolveEditorAttachContext(input);
	assert.equal(attachment!.resource?.toString(), modified.toString());
	assert.deepEqual(await attachment!.resolve(), { name: 'modified.ts', content: 'Unsaved modified text' });
});

test('Editor context retains providerless snapshots and rejects binary editor inputs', async () => {
	using resources = new DisposableStore();
	const owner = services(resources, async () => { assert.fail('A versioned snapshot must not read disk'); });
	const resolver = owner.get(IChatAttachmentResolveService);
	const resource = URI.parse('git-change:/staged/file.ts');
	const attachment = await resolver.resolveEditorAttachContext({ resource, initialText: 'Index snapshot', readOnly: true });
	assert.deepEqual(await attachment!.resolve(), { name: 'file.ts', content: 'Index snapshot' });
	assert.equal(await resolver.resolveEditorAttachContext({ resource, initialBytes: new Uint8Array([0, 1]) }), undefined);
	const binary = createBinaryDiffEditorInput({ resource: URI.file('/workspace/before.bin') }, { resource: URI.file('/workspace/after.bin') });
	assert.equal(await resolver.resolveEditorAttachContext(binary), undefined);
});

test('Cancelling resource preparation rejects even when its file provider finishes late', async () => {
	using resources = new DisposableStore();
	const read = new DeferredPromise<string>();
	const started = new DeferredPromise<void>();
	const owner = services(resources, async () => { await started.complete(); return read.p; });
	const controller = new AbortController();
	const pending = owner.get(IChatAttachmentResolveService).resolveResourceAttachContext(URI.file('/workspace/file.ts'), false, controller.signal);
	await started.p;
	controller.abort();
	await read.complete('Late text');
	await assert.rejects(pending, isCancellationError);
});

test('Resource images exceeding the processing limit are rejected before their bytes are read', async () => {
	using resources = new DisposableStore();
	const owner = services(resources, async () => { assert.fail('Images must not use text decoding'); }, {
		files: {
			hasProvider: () => true,
			stat: async () => ({ sizeBytes: 20 * 1024 * 1024 + 1 }),
			readFileBytes: async () => { assert.fail('Oversized images must not allocate their bytes'); },
		} as unknown as IFileService,
	});
	await assert.rejects(owner.get(IChatAttachmentResolveService).resolveResourceAttachContext(URI.file('/workspace/large.PNG'), false), /20 MB image limit/u);
});

test('Open editor resolution skips providerless pages without losing versioned text snapshots', async () => {
	using resources = new DisposableStore();
	const owner = services(resources, async () => { assert.fail('Providerless pages must not be read as files'); }, {
		files: { hasProvider: () => false } as unknown as IFileService,
	});
	const resolver = owner.get(IChatAttachmentResolveService);
	assert.equal(await resolver.resolveEditorAttachContext({ resource: URI.parse('ash-welcome:/welcome') }), undefined);
	const snapshot = await resolver.resolveEditorAttachContext({ resource: URI.parse('git-change:/index/file.ts'), initialText: 'Index text' });
	assert.deepEqual(await snapshot!.resolve(), { name: 'file.ts', content: 'Index text' });
});

test('Open untitled editors capture unsaved content through the resolver without a file provider', async () => {
	using resources = new DisposableStore();
	const options = { text: 'Unsaved untitled content' };
	const owner = services(resources, async () => { assert.fail('Untitled content must never read disk'); }, options);
	const resolver = owner.get(IChatAttachmentResolveService);
	const resource = URI.parse('untitled:/Untitled-1');
	const captured = await resolver.resolveEditorAttachContext({ resource, initialText: 'Initial content' });
	options.text = 'Later edits';
	assert.equal(captured!.resource, resource);
	assert.equal((await captured!.resolve()).content, 'Unsaved untitled content');
	const readonly = await resolver.resolveUntitledEditorAttachContext({ resource, initialText: 'Displayed snapshot', readOnly: true });
	assert.equal((await readonly!.resolve()).content, 'Displayed snapshot');
});

test('Symbol admission captures the declaration range while Search retains revision validation', async () => {
	using resources = new DisposableStore();
	const options = { text: 'before\nfunction captured() {}\nafter' };
	const owner = services(resources, async () => { assert.fail('Symbol attachment must read unsaved source'); }, options);
	const symbol: IWorkspaceSymbol = {
		name: 'captured', kind: SymbolKind.Function, location: { uri: URI.file('/workspace/source.ts'), range: new Range(2, 10, 2, 18) },
		data: { source: 'codebaseSymbols', declarationRange: new Range(2, 1, 2, 23) },
	};
	const resolver = owner.get(IChatAttachmentResolveService);
	const [captured] = await resolver.resolveSymbolsAttachContext([symbol]);
	options.text = 'Changed after capture';
	assert.equal(captured!.resource!.fragment, '2,1-2,23');
	assert.equal((await captured!.resolve()).content, 'Symbol: captured\nSource: file:///workspace/source.ts#2,1-2,23\n\nfunction captured() {}');
	await assert.rejects(resolver.resolveSymbolsAttachContext([{ ...symbol, data: { source: 'codebaseSymbols', sourceRevision: 'sha256:stale' } }]), /source changed/u);
});


suite('Displayed editor attachment versions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	for (const diff of [false, true]) test(`${diff ? 'diff' : 'file'} readonly content wins over another working copy at the same URI`, async () => {
		using resources = new DisposableStore();
		const owner = services(resources, async () => { assert.fail('A readonly editor snapshot must not read disk'); }, { text: 'Different unsaved working copy' });
		const displayed = { resource: URI.file('/workspace/version.ts'), initialText: 'Displayed readonly version', readOnly: true };
		const input = diff ? resources.add(createDiffEditorInput({ resource: URI.file('/workspace/before.ts'), initialText: 'Before', readOnly: true }, displayed)) : displayed;
		const attachment = await owner.get(IChatAttachmentResolveService).resolveEditorAttachContext(input);
		assert.deepEqual(await attachment!.resolve(), { name: 'version.ts', content: 'Displayed readonly version' });
	});
});

suite('Dropped source ranges', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	for (const eol of ['\n', '\r\n', '\r']) test(`source range captures the working copy with ${JSON.stringify(eol)} and keeps its original URI`, async () => {
		using resources = new DisposableStore();
		const text = ['first line', 'let captured = 42;', 'last line'].join(eol);
		const owner = services(resources, async () => { assert.fail('Dirty source ranges must not read disk'); }, { text });
		const source = URI.parse('file:///workspace/source.ts#2,5-3,5');
		const attachment = await owner.get(IChatAttachmentResolveService).resolveResourceAttachContext(source, false);
		assert.equal(attachment.resource?.toString(), source.toString());
		assert.equal(attachment.kind, 'codeSelection');
		assert.deepEqual(await attachment.resolve(), { name: 'source.ts (2-3)', content: 'captured = 42;' + eol + 'last' });
	});

	test('a resolved drop never rereads the source after file contents change', async () => {
		using resources = new DisposableStore();
		let content = 'old captured line';
		const reads: string[] = [];
		const owner = services(resources, async () => content, {
			files: {
				hasProvider: () => true,
				readFile: async (resource: URI) => { reads.push(resource.toString()); return { content }; },
			} as unknown as IFileService
		});
		const source = URI.parse('file:///workspace/source.ts#1,5-1,13');
		const attachment = await owner.get(IChatAttachmentResolveService).resolveResourceAttachContext(source, false);
		content = 'new contents after the drop';
		assert.equal((await attachment.resolve()).content, 'captured');
		assert.equal((await attachment.resolve()).content, 'captured');
		assert.deepEqual(reads, ['file:///workspace/source.ts']);
	});

	for (const range of ['1,1-9,1', '2,1-1,2', '1,1-1,200', '1,7-2,4', '1,4-1,2']) test(`unavailable source range ${range} rejects without a misleading whole-file snapshot`, async () => {
		using resources = new DisposableStore();
		const owner = services(resources, async () => 'first\nsecond');
		await assert.rejects(owner.get(IChatAttachmentResolveService).resolveResourceAttachContext(URI.parse(`file:///workspace/source.ts#${range}`), false), /source range/u);
	});
});
