import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../src/ash/base/common/async.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../src/ash/base/common/lifecycle.js';
import { URI } from '../../../../src/ash/base/common/uri.js';
import { FileService } from '../../../../src/ash/platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../src/ash/platform/files/common/inMemoryFilesystemProvider.js';
import type { IPdfDocument, IPdfService, PdfAnnotation, PdfAnnotationEdit, PdfHistoryRaster, PdfPage } from '../../../../src/ash/platform/pdf/common/pdfService.js';
import { IUriIdentityService } from '../../../../src/ash/platform/uriIdentity/common/uriIdentity.js';
import { TestUriIdentityServices } from '../../../../src/ash/platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { BrowserWorkingCopyService } from '../../../../src/ash/workbench/services/workingCopy/browser/browserWorkingCopyService.js';
import { WorkingCopyBackupTracker } from '../../../../src/ash/workbench/services/workingCopy/browser/workingCopyBackupTracker.js';
import { InMemoryWorkingCopyBackupService } from '../../../../src/ash/workbench/services/workingCopy/common/workingCopyBackupService.js';
import { PdfDocumentModel } from '../../browser/pdfDocumentModel.js';

const resource = URI.file('/paper.pdf');
const signal = new AbortController().signal;
const note = { kind: 'note', bounds: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, contents: 'Saved note' } satisfies PdfAnnotationEdit;

test('A writable PDF saves to the original even when opened with a read-only hint', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	using model = new PdfDocumentModel({ resource, readOnly: true }, files, pdf, {
		_serviceBrand: undefined,
		async showSaveDialog() { assert.fail('A writable PDF saves directly'); },
	});
	await model.open();
	assert.equal(model.savesCopy, false);
	await model.render(1, note);
	await model.save(signal);
	assert.equal(model.isDirty, false);
	using reopened = await openPdf(files);
	assert.equal(reopened.current?.annotations[0]?.contents, note.contents);
});

test('PDF snapshots can be annotated and saved without changing the source', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	const source = (await files.readFileBytes(resource)).bytes;
	const copy = URI.file('/reviewed.pdf');
	let target: URI | undefined;
	using model = new PdfDocumentModel({ resource, readOnly: true, initialBytes: source }, files, pdf, {
		_serviceBrand: undefined,
		async showSaveDialog(options) {
			assert.equal(options.defaultUri?.path, '/paper.pdf');
			return target;
		},
	});
	await model.open();
	await model.render(1, note);
	await model.save(signal);
	assert.equal(model.isDirty, true);
	target = copy;
	await model.save(signal);
	assert.equal(model.isDirty, false);
	assert.deepEqual((await files.readFileBytes(resource)).bytes, source);
	using reopened = await pdf.open((await files.readFileBytes(copy)).bytes, signal);
	assert.equal((await reopened.page(1, 1600, signal)).annotations[0]?.contents, note.contents);
});

test('Cancels active and queued preview reads while leaving the working copy editable', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	const started = new DeferredPromise<void>();
	const renders: [number, number][] = [];
	using model = await openPdf(files, {
		_serviceBrand: undefined,
		async open(bytes, signal) {
			const document = await pdf.open(bytes, signal);
			const page = document.page.bind(document);
			document.page = async (number, dimension, signal, edit) => {
				renders.push([number, dimension]);
				if (number === 2) {
					void started.complete();
					await new Promise<void>((_, reject) => {
						signal.addEventListener('abort', () => reject(signal.reason), { once: true });
					});
				}
				return page(number, dimension, signal, edit);
			};
			return document;
		},
	});
	const first = new AbortController();
	const queued = new AbortController();
	const running = model.render(2, undefined, { dimension: 1600, signal: first.signal });
	const runningCancelled = assert.rejects(running, { name: 'AbortError' });
	await started.p;
	const pending = model.render(3, undefined, { dimension: 1600, signal: queued.signal });
	const pendingCancelled = assert.rejects(pending, { name: 'AbortError' });
	first.abort();
	queued.abort();
	await Promise.all([runningCancelled, pendingCancelled]);
	assert.equal(model.current?.page, 1);
	await model.render(4, undefined, { dimension: 2048 });
	await model.render(4, note);
	assert.deepEqual(renders, [[1, 1600], [2, 1600], [4, 2048], [4, 1600]]);
	assert.equal(model.isDirty, true);
});

test('Discarding a closing PDF cancels queued rendering and deletes its durable annotation draft', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	const dom = new JSDOM();
	store.add(toDisposable(() => dom.window.close()));
	const identity = store.add(new TestUriIdentityServices(files)).get(IUriIdentityService);
	using backups = new InMemoryWorkingCopyBackupService('pdf-test');
	using copies = new BrowserWorkingCopyService(identity);
	using tracker = new WorkingCopyBackupTracker(copies, backups, dom.window as unknown as Window);
	const started = new DeferredPromise<void>();
	const requests: string[] = [];
	using model = await openPdf(files, {
		_serviceBrand: undefined,
		async open(bytes) {
			requests.push('open');
			return new class extends TestPdfDocument {
				override async page(number: number, dimension: number, signal: AbortSignal, edit?: PdfAnnotationEdit) {
					requests.push(`page ${number}`);
					if (number === 2) {
						void started.complete();
						await new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
					}
					return super.page(number, dimension, signal, edit);
				}
			}(JSON.parse(new TextDecoder().decode(bytes)));
		},
	});
	using registration = copies.register(model);
	await model.render(1, note);
	await model.save(signal);
	await model.render(1, { ...note, contents: 'Discarded' });
	await tracker.flush();
	assert.ok(await backups.resolve(resource));
	const running = assert.rejects(model.render(2), { name: 'AbortError' });
	await started.p;
	const queued = assert.rejects(model.render(3), { name: 'AbortError' });
	const beforeClose = requests.slice();
	const changes: unknown[] = [];
	using listener = model.onDidChangeDocument(change => changes.push(change));
	model.discardChangesForClose();
	registration.dispose();
	model.dispose();
	assert.equal(await tracker.resolveBackup(resource, model.typeId), undefined);
	await Promise.all([running, queued]);
	assert.deepEqual(changes, ['state']);
	assert.deepEqual(requests, beforeClose);
	assert.equal(await backups.resolve(resource), undefined);
	using reopened = await openPdf(files);
	assert.deepEqual(reopened.current?.annotations.map(annotation => annotation.contents), [note.contents]);
});

test('PDF reconnect replays a committed edit once when its image read is interrupted', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	let generation = 0;
	let interruptImage = false;
	let opens = 0;
	const pageRequests: (PdfHistoryRaster['kind'] | 'page')[] = [];
	const reconnectingPdf: IPdfService = {
		_serviceBrand: undefined,
		async open(bytes) {
			const openedIn = generation;
			opens++;
			return new class extends TestPdfDocument {
				readonly supportsHistoryRaster = true;
				get isStale() { return generation !== openedIn; }
				override async page(number: number, dimension: number, signal: AbortSignal, edit?: PdfAnnotationEdit, _base?: PdfPage, history?: PdfHistoryRaster) {
					pageRequests.push(history?.kind ?? 'page');
					return super.page(number, dimension, signal, edit);
				}
				override async image(): Promise<Uint8Array> {
					if (interruptImage) {
						interruptImage = false;
						generation++;
						throw new Error('PDF connection closed during image read');
					}
					return super.image();
				}
			}(JSON.parse(new TextDecoder().decode(bytes)));
		},
	};
	using model = await openPdf(files, reconnectingPdf);
	interruptImage = true;
	const { page } = await model.render(2, note);
	assert.equal(opens, 2);
	assert.equal(page.page, 2);
	assert.deepEqual(page.annotations.map(annotation => annotation.contents), [note.contents]);
	assert.equal(model.isDirty, true);
	assert.equal(JSON.parse(model.backup()).edits.length, 1);
	await model.undo();
	assert.equal(model.current?.annotations.length, 0);
	await model.redo();
	generation++;
	pageRequests.length = 0;
	await model.save(signal);
	assert.deepEqual(pageRequests, ['replay']);
	assert.equal(model.current?.page, 2);
	assert.equal(model.isDirty, false);
	using saved = await openPdf(files);
	assert.deepEqual(saved.current?.annotations.map(annotation => annotation.contents), [note.contents]);

	await model.undo();
	generation++;
	pageRequests.length = 0;
	const opensBeforeSave = opens;
	await model.save(signal);
	assert.equal(opens, opensBeforeSave);
	assert.deepEqual(pageRequests, []);
	assert.equal(new TextDecoder().decode((await files.readFileBytes(resource)).bytes), '[]');
});

test('PDF reconnect reopens an uncached clean file only at its original revision', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	await files.writeFileBytes(resource, new TextEncoder().encode('[]'.padEnd(2 * 1024 * 1024)), { create: false, overwrite: true });
	let generation = 0;
	const snapshots: TestPdfDocument[] = [];
	using model = await openPdf(files, {
		_serviceBrand: undefined,
		async open(bytes) {
			const openedIn = generation;
			const snapshot = new class extends TestPdfDocument {
				get isStale() { return generation !== openedIn; }
			}(JSON.parse(new TextDecoder().decode(bytes)));
			snapshots.push(snapshot);
			return snapshot;
		},
	});
	generation++;
	await model.render(2);
	assert.equal(snapshots.length, 2);
	assert.equal(snapshots[0]?.isDisposed, true);
	assert.equal(model.current?.page, 2);
	await files.writeFileBytes(resource, new TextEncoder().encode('[]'), { create: false, overwrite: true });
	generation++;
	await assert.rejects(model.render(1), /The PDF file changed/);
	assert.equal(snapshots[2]?.isDisposed, true);
	assert.equal(model.current?.page, 2);
	assert.equal(model.isDirty, false);
});

test('A large PDF captures its original snapshot only when the first edit needs it', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	const original = new TextEncoder().encode('[]'.padEnd(2 * 1024 * 1024));
	await files.writeFileBytes(resource, original, { create: false, overwrite: true });
	let exports = 0;
	using model = await openPdf(files, {
		_serviceBrand: undefined,
		async open(bytes, signal) {
			const document = await pdf.open(bytes, signal);
			document.export = async () => {
				exports++;
				return bytes;
			};
			return document;
		},
	});
	await model.render(1);
	assert.equal(exports, 0);
	await files.writeFileBytes(resource, new TextEncoder().encode('[]'), { create: false, overwrite: true });
	await model.render(1, note);
	await model.render(1, { ...note, contents: 'Second note' });
	assert.equal(exports, 1);
	assert.equal(JSON.parse(model.backup()).source, Buffer.from(original).toString('base64'));
	await model.undo();
	assert.deepEqual(model.current?.annotations.map(annotation => annotation.contents), [note.contents]);
});

test('Erasing new PDF annotations clears the dirty state without losing undo or writing the file', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	const original = await files.readFileBytes(resource);
	using model = await openPdf(files);
	const ink = { kind: 'ink', points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.3 }] } satisfies PdfAnnotationEdit;
	await model.render(1, ink);
	await model.render(1, note);
	await model.render(1, { kind: 'delete', index: 0 });
	assert.equal(model.isDirty, true);
	await model.render(1, { kind: 'delete', index: 0 });
	assert.equal(model.isDirty, false);
	await model.save(signal);
	assert.deepEqual(await files.readFileBytes(resource), original);
	await model.undo();
	assert.equal(model.isDirty, true);
	assert.equal(model.current?.annotations[0]?.contents, note.contents);
	await model.redo();
	assert.equal(model.isDirty, false);
});

test('Restoring the contents of an imported PDF note clears the dirty state, including after draft recovery', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	using writer = await openPdf(files);
	await writer.render(1, note);
	await writer.save(signal);
	using model = await openPdf(files);
	await model.render(1, { kind: 'update', index: 0, contents: 'Changed' });
	using recovered = await openPdf(files);
	await recovered.restoreBackup(model.backup());
	assert.equal(recovered.isDirty, true);
	await recovered.render(1, { kind: 'update', index: 0, contents: note.contents });
	assert.equal(recovered.isDirty, false);
	await recovered.undo();
	assert.equal(recovered.isDirty, true);
});

test('PDF compares saved ink paths and the original annotations when edits branch', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	using model = await openPdf(files);
	const ink = { kind: 'ink', points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.3 }] } satisfies PdfAnnotationEdit;
	await model.render(1, ink);
	await model.save(signal);
	await model.undo();
	await model.render(1, { ...ink, points: [...ink.points].reverse() });
	assert.equal(model.isDirty, true);
	using reopened = await openPdf(files);
	await reopened.render(1, note);
	await reopened.render(1, { kind: 'delete', index: 1 });
	assert.equal(reopened.isDirty, false);
	await reopened.render(1, { kind: 'delete', index: 0 });
	assert.equal(reopened.isDirty, true);
	await reopened.undo();
	assert.equal(reopened.isDirty, false);
});

test('PDF recovery retains drawing and text drafts and saves their replayed annotations', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	using model = await openPdf(files);
	await model.render(1, { kind: 'ink', points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.3 }] });
	await model.render(1, { kind: 'text', bounds: note.bounds, contents: 'Review 文本' });
	using recovered = await openPdf(files);
	recovered.restoreBackup(model.backup());
	const { page } = await recovered.render(1);
	assert.deepEqual(page.annotations.map(annotation => [annotation.kind, annotation.contents]), [['Ink', ''], ['FreeText', 'Review 文本']]);
	assert.equal(recovered.isDirty, true);
	await recovered.save(signal);
	using reopened = await openPdf(files);
	assert.deepEqual(reopened.current?.annotations, page.annotations);
});

test('PDF recovery rejects out-of-page and oversized drawing data', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	using model = await openPdf(files);
	await model.render(1, note);
	for (const points of [[{ x: -0.1, y: 0.2 }, { x: 0.2, y: 0.3 }], Array.from({ length: 1025 }, () => ({ x: 0.1, y: 0.2 }))]) {
		const backup = JSON.parse(model.backup());
		backup.edits = [{ page: 1, edit: { kind: 'ink', points } }];
		assert.throws(() => model.restoreBackup(JSON.stringify(backup)), /Invalid aspdf recovery data/);
	}
});

for (const format of ['current', 'legacy'] as const) {
	test(`PDF ${format} recovery retains an unsaved undo until a normal save`, async () => {
		using store = new DisposableStore();
		const files = await createFiles(store);
		const dom = new JSDOM();
		store.add(toDisposable(() => dom.window.close()));
		const identity = store.add(new TestUriIdentityServices(files)).get(IUriIdentityService);
		const backups = store.add(new InMemoryWorkingCopyBackupService('pdf-test'));

		{
			using model = await openPdf(files);
			using copies = new BrowserWorkingCopyService(identity);
			using registration = copies.register(model);
			using tracker = new WorkingCopyBackupTracker(copies, backups, dom.window as unknown as Window);
			await model.render(1, note);
			await model.save(signal);
			assert.equal(model.isDirty, false);
			await model.undo();
			assert.equal(model.isDirty, true);
			await tracker.flush();
		}

		const backup = await backups.resolve(resource);
		assert.ok(backup);
		if (format === 'legacy') {
			const { source, edits, revision } = JSON.parse(backup.content);
			await backups.store({ ...backup, content: JSON.stringify({ source, edits, revision }) });
		}

		using recovered = await openPdf(files);
		using copies = new BrowserWorkingCopyService(identity);
		using registration = copies.register(recovered);
		using tracker = new WorkingCopyBackupTracker(copies, backups, dom.window as unknown as Window);
		assert.deepEqual(recovered.current?.annotations.map(annotation => annotation.contents), ['Saved note']);
		const recovery = await backups.resolve(resource);
		assert.ok(recovery);
		recovered.restoreBackup(recovery.content);
		const { page } = await recovered.render(1);
		assert.deepEqual(page.annotations, []);
		assert.equal(recovered.isDirty, true);
		await tracker.flush();
		assert.ok(await backups.resolve(resource));

		await recovered.save(signal);
		assert.equal(recovered.isDirty, false);
		await tracker.flush();
		assert.equal(await backups.resolve(resource), undefined);
		using reopened = await openPdf(files);
		assert.deepEqual(reopened.current?.annotations, []);
	});
}

test('PDF undo after recovery recognizes the saved annotation history', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	using model = await openPdf(files);
	await model.render(1, note);
	await model.save(signal);
	await model.render(1, { ...note, contents: 'Unsaved note' });

	using recovered = await openPdf(files);
	recovered.restoreBackup(model.backup());
	await recovered.render(1);
	assert.equal(recovered.isDirty, true);
	await recovered.undo();
	assert.deepEqual(recovered.current?.annotations.map(annotation => annotation.contents), ['Saved note']);
	assert.equal(recovered.isDirty, false);
});

test('PDF save retains the draft when recovery cannot reopen the original bytes', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	using model = await openPdf(files);
	await model.render(1, note);
	await model.save(signal);
	await model.undo();
	const annotated = await files.readFileBytes(resource);
	const error = new Error('Cannot reopen backup source');
	const failingPdf: IPdfService = {
		_serviceBrand: undefined,
		async open(bytes, signal): Promise<IPdfDocument> {
			if (new TextDecoder().decode(bytes) === '[]') throw error;
			return pdf.open(bytes, signal);
		},
	};

	using recovered = await openPdf(files, failingPdf);
	const backup = model.backup();
	recovered.restoreBackup(backup);
	await assert.rejects(recovered.save(signal), failure => failure === error);
	assert.equal(recovered.isDirty, true);
	assert.equal(recovered.backup(), backup);
	assert.deepEqual(await files.readFileBytes(resource), annotated);
});

for (const [editCount, saveAt] of [[1000, undefined], [1001, undefined], [1001, 500], [1001, 1000]] as const) {
	test(`PDF backs up ${editCount} edits to one note with save at ${saveAt ?? 'no edit'}`, async () => {
		using store = new DisposableStore();
		const files = await createFiles(store);
		using model = await openPdf(files);
		await editNote(model, editCount, saveAt);
		assert.equal(model.isDirty, true);
		const backup = model.backup();
		const data = JSON.parse(backup);
		assert.equal(data.edits.length, editCount === 1000 ? 1000 : 1);

		using recovered = await openPdf(files);
		assert.equal(recovered.current?.annotations[0]?.contents, saveAt === undefined ? undefined : `Edit ${saveAt}`);
		recovered.restoreBackup(backup);
		assert.equal((await recovered.render(1)).page.annotations[0]?.contents, `Edit ${editCount}`);
		assert.equal(recovered.isDirty, true);
		await recovered.undo();
		assert.equal(recovered.current?.annotations[0]?.contents, `Edit ${editCount - 1}`);
		assert.equal(recovered.isDirty, saveAt !== 1000);
		assert.equal(recovered.canUndo, editCount === 1000);
		await recovered.redo();
		await recovered.save(signal);
		assert.equal(recovered.isDirty, false);
		using reopened = await openPdf(files);
		assert.equal(reopened.current?.annotations[0]?.contents, `Edit ${editCount}`);
	});
}

test('PDF compacts an oversized legacy backup after recovering every edit', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	using model = await openPdf(files);
	await editNote(model, 1000, 500);
	const { version, source, edits, revision, savedEdits } = JSON.parse(model.backup());
	const legacy = { source, edits: [...edits, { page: 1, edit: noteUpdate(1001) }], revision, savedEdits };

	using recovered = await openPdf(files);
	assert.throws(() => recovered.restoreBackup(JSON.stringify({ ...legacy, version })), /Invalid aspdf recovery data/);
	recovered.restoreBackup(JSON.stringify(legacy));
	assert.equal((await recovered.render(1)).page.annotations[0]?.contents, 'Edit 1001');
	assert.equal(recovered.isDirty, true);
	const backup = recovered.backup();
	assert.equal(JSON.parse(backup).edits.length, 1000);
	using recoveredAgain = await openPdf(files);
	recoveredAgain.restoreBackup(backup);
	assert.equal((await recoveredAgain.render(1)).page.annotations[0]?.contents, 'Edit 1001');
	assert.equal(recoveredAgain.isDirty, true);
});

test('PDF preserves live undo and recognizes equivalent saved content on a recovered branch', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	using model = await openPdf(files);
	await editNote(model, 1001, 1001);
	await model.undo();
	assert.equal(model.current?.annotations[0]?.contents, 'Edit 1000');
	await model.undo();
	assert.equal(model.current?.annotations[0]?.contents, 'Edit 999');
	await model.redo();
	await model.redo();
	assert.equal(model.isDirty, false);
	await model.undo();
	await model.undo();
	await model.render(1, { kind: 'update', index: 0, contents: 'New branch' });
	await model.render(1, noteUpdate(1001));

	assert.equal(model.isDirty, false);
	using recovered = await openPdf(files);
	recovered.restoreBackup(model.backup());
	assert.equal((await recovered.render(1)).page.annotations[0]?.contents, 'Edit 1001');
	assert.equal(recovered.isDirty, false);
	await recovered.undo();
	assert.equal(recovered.current?.annotations[0]?.contents, 'New branch');
	assert.equal(recovered.isDirty, true);
});

test('PDF preserves the last recoverable draft when checkpoint export fails and can retry the edit', async () => {
	using store = new DisposableStore();
	const files = await createFiles(store);
	const error = new Error('Checkpoint export failed');
	const pdfWithExportFailure: IPdfService = {
		_serviceBrand: undefined,
		async open(bytes, signal): Promise<IPdfDocument> {
			const document = await pdf.open(bytes, signal);
			const exportBytes = document.export.bind(document);
			let failNextExport = true;
			document.export = async (page, signal) => {
				if (failNextExport) {
					failNextExport = false;
					throw error;
				}
				return exportBytes(page, signal);
			};
			return document;
		},
	};
	using model = await openPdf(files, pdfWithExportFailure);
	await editNote(model, 1000);
	const backup = model.backup();
	await assert.rejects(model.render(1, noteUpdate(1001)), failure => failure === error);
	assert.equal((await model.render(1)).page.annotations[0]?.contents, 'Edit 1000');
	assert.equal(model.backup(), backup);

	await model.render(1, noteUpdate(1001));
	using recovered = await openPdf(files);
	recovered.restoreBackup(model.backup());
	assert.equal((await recovered.render(1)).page.annotations[0]?.contents, 'Edit 1001');
});

async function editNote(model: PdfDocumentModel, editCount: number, saveAt?: number): Promise<void> {
	await model.render(1, { ...note, contents: 'Edit 1' });
	for (let edit = 2; edit <= editCount; edit++) {
		await model.render(1, noteUpdate(edit));
		if (edit === saveAt) await model.save(signal);
	}
}

function noteUpdate(edit: number): PdfAnnotationEdit {
	return { kind: 'update', index: 0, contents: `Edit ${edit}` };
}

async function createFiles(store: DisposableStore): Promise<FileService> {
	const files = store.add(new FileService());
	const provider = store.add(new InMemoryFileSystemProvider());
	store.add(files.registerProvider(resource.scheme, provider));
	await files.writeFileBytes(resource, new TextEncoder().encode('[]'));
	return files;
}

async function openPdf(files: FileService, pdfService: IPdfService = pdf): Promise<PdfDocumentModel> {
	const model = new PdfDocumentModel({ resource }, files, pdfService, {
		_serviceBrand: undefined,
		async showSaveDialog() { throw new Error('Writable PDFs save directly'); },
	});
	try {
		await model.open();
		await model.render(1);
		return model;
	} catch (error) {
		model.dispose();
		throw error;
	}
}

const pdf: IPdfService = {
	_serviceBrand: undefined,
	async open(bytes): Promise<IPdfDocument> {
		return new TestPdfDocument(JSON.parse(new TextDecoder().decode(bytes)));
	},
};

/** Represents the PDF service's page snapshots and exported bytes without a native worker. */
class TestPdfDocument extends Disposable implements IPdfDocument {
	constructor(private readonly annotations: PdfAnnotation[]) { super(); }

	async page(page: number, _dimension: number, _signal: AbortSignal, edit?: PdfAnnotationEdit): Promise<PdfPage> {
		if (edit?.kind === 'delete') {
			assert.ok(this.annotations[edit.index]);
			this.annotations.splice(edit.index, 1);
			for (let i = edit.index; i < this.annotations.length; i++) { this.annotations[i] = { ...this.annotations[i], index: i }; }
		} else if (edit?.kind === 'update') {
			const annotation = this.annotations[edit.index];
			assert.ok(annotation);
			this.annotations[edit.index] = { ...annotation, contents: edit.contents };
		} else if (edit?.kind === 'ink') {
			this.annotations.push({ kind: 'Ink', bounds: note.bounds, contents: '', author: '', index: this.annotations.length });
		} else if (edit?.kind === 'text') {
			this.annotations.push({ ...edit, kind: 'FreeText', author: '', index: this.annotations.length });
		} else if (edit) {
			assert.equal(edit.kind, 'note');
			this.annotations.push({ ...edit, author: '', index: this.annotations.length });
		}
		return {
			page, revision: 0, sha256: '', pageCount: 1, width: 1, height: 1, widthPoints: 1, heightPoints: 1,
			text: '', textTruncated: false, characters: [], annotations: this.annotations.slice(), annotationsTruncated: false,
			imageSize: 0, imageSha256: '', fileSize: 0,
		};
	}

	async image(): Promise<Uint8Array> { return new Uint8Array(); }

	async export(page: PdfPage): Promise<Uint8Array> {
		return new TextEncoder().encode(JSON.stringify(page.annotations));
	}
}
