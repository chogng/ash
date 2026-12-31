import { registerUntitledArtifact, isUntitledArtifact } from '../../../src/ash/workbench/contrib/sessions/common/untitledArtifact.js';
import { IStorageService } from '../../../src/ash/platform/storage/common/storage.js';
import { URI } from '../../../src/ash/base/common/uri.js';
import { FileService } from '../../../src/ash/platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../src/ash/platform/files/common/inMemoryFilesystemProvider.js';
import { DocsWorkingCopy } from '../../../src/ash/sessions/contrib/docs/browser/docsWorkingCopy.js';
import { DocsLayout } from '../../../src/ash/sessions/contrib/docs/browser/docsLayout.js';
import { DocsDocument } from '../../../src/ash/sessions/contrib/docs/browser/docsDocument.js';
import '../../../src/ash/sessions/contrib/docs/browser/docsView.css';
import { renderSharedDocument } from '../../../src/ash/sessions/contrib/docs/browser/docsShare.js';
import { exportDocsDocument, getDocsExportFormats, importDocsText, importDocsDocx } from '../../../src/ash/sessions/contrib/docs/browser/docsImportExport.js';
import './chatFixtureLocalization.js';
import '../../../src/ash/sessions/browser/media/style.css';
import '../../../src/ash/platform/theme/common/sizes/baseSizes.js';
import { bindTestColorTheme } from './themeFixture.js';
import { IThemeService } from '../../../src/ash/platform/theme/common/themeService.js';
import { createTestEditorServices } from '../../../src/ash/workbench/test/common/testEditorServices.js';
import { registerCodeEditorServices } from '../../../src/ash/editor/test/browser/testCodeEditor.js';
import { TextModel } from '../../../src/ash/editor/common/model/textModel.js';
import { loadArkdown } from '../../../src/ash/workbench/contrib/markdown/browser/arkdown/arkdownRuntime.js';
import { ArkdownEditor } from '../../../src/ash/workbench/contrib/markdown/browser/arkdown/arkdownEditor.js';
import type { ArkdownEditorMode } from '../../../src/ash/workbench/contrib/markdown/common/arkdownEditor.js';
import type { DocsTypography, DocsFontFamily } from '../../../src/ash/workbench/contrib/markdown/common/arkdownTypography.js';
import type { ArkdownTextColor } from '../../../src/ash/workbench/contrib/markdown/browser/arkdown/arkdownRuntime.js';
import { DisposableStore, toDisposable } from '../../../src/ash/base/common/lifecycle.js';
import { DocsComments } from '../../../src/ash/sessions/contrib/docs/browser/docsComments.js';
import { DocsCommentState } from '../../../src/ash/workbench/contrib/markdown/common/arkdownComments.js';
import type { DocsCommentDraft } from '../../../src/ash/workbench/contrib/markdown/browser/arkdown/arkdownComments.js';
import { ArkdownComments } from '../../../src/ash/workbench/contrib/markdown/browser/arkdown/arkdownComments.js';
import { INotificationService } from '../../../src/ash/platform/notification/common/notification.js';
import { TestNotificationService } from '../../../src/ash/workbench/services/notification/test/common/testNotificationService.js';
import { IChatSessionNavigationService } from '../../../src/ash/workbench/services/chat/common/chatSessionNavigationService.js';
import { setARIAContainer } from '../../../src/ash/base/browser/ui/aria/aria.js';
import { IDialogService } from '../../../src/ash/platform/dialogs/common/dialogs.js';
import { DialogService } from '../../../src/ash/workbench/services/dialogs/common/dialogService.js';
import { readArkdownImage, type ArkdownImageSource } from '../../../src/ash/workbench/contrib/markdown/browser/arkdown/arkdownImages.js';
import { BrowserDialogHandler } from '../../../src/ash/workbench/browser/parts/dialogs/dialogHandler.js';
import { DialogHandlerContribution } from '../../../src/ash/workbench/browser/parts/dialogs/dialog.web.contribution.js';
import { DocsSelectionToolbar } from '../../../src/ash/sessions/contrib/docs/browser/docsSelectionToolbar.js';
import '../../../src/ash/sessions/contrib/docs/browser/docsEditorPane.css';

const services = createTestEditorServices();
services.registerInstance(IChatSessionNavigationService, {
	appendToActiveDraft: (text: string) => { document.body.dataset.draft = text; },
} as unknown as IChatSessionNavigationService);
const dialogs = new DialogService();
const dialogHandler = new DialogHandlerContribution(dialogs.model, new BrowserDialogHandler(document.body));
services.registerInstance(IDialogService, dialogs);
const notifications = new TestNotificationService();
services.registerInstance(INotificationService, notifications);
notifications.error = error => { errors.push(String(error)); };
const fixtureTheme = bindTestColorTheme(services.get(IThemeService), document.body);
const aria = setARIAContainer(document.body);
registerCodeEditorServices(services);
const backgroundEditors = new DisposableStore();
const imageToolbarResources = new DisposableStore();
const backgroundEditorLifetimes: DisposableStore[] = [];
window.addEventListener('pagehide', () => { comments?.dispose(); imageToolbarResources.dispose(); backgroundEditors.dispose(); editor?.dispose(); model?.dispose(); fixtureTheme.dispose(); aria.dispose(); notifications.dispose(); dialogHandler.dispose(); dialogs.dispose(); services.dispose(); }, { once: true });

let model: TextModel | undefined;
let editor: ArkdownEditor | undefined;
let comments: DocsComments | undefined;
const errors: string[] = [];
let docx: DocsWorkingCopy | undefined;
const fixture = {
	async saveUntitledDraft() {
		using files = new FileService();
		using provider = new InMemoryFileSystemProvider();
		using registration = files.registerProvider('ash-userdata', provider);
		const resource = URI.parse('ash-userdata:/user/Artifacts/docs/example/document.docx');
		const storage = services.get(IStorageService);
		const signal = new AbortController().signal;
		registerUntitledArtifact(storage, resource, () => true);
		const copy = await DocsWorkingCopy.open(resource, files, document, signal, true, storage);
		await copy.save(signal);
		const blank = await files.stat(resource).then(() => false, () => true);
		copy.model.setValue('Draft');
		const recovery = copy.backup();
		copy.dispose();
		using windowServices = createTestEditorServices();
		const restored = windowServices.get(IStorageService);
		using working = await DocsWorkingCopy.open(resource, files, document, signal, true, restored, recovery);
		working.restoreBackup(recovery);
		await working.save(signal);
		const saved = !isUntitledArtifact(restored, resource);
		using reopened = await DocsWorkingCopy.open(resource, files, document, signal);
		const text = reopened.model.getValue();
		reopened.model.setValue('');
		await reopened.save(signal);
		using cleared = await DocsWorkingCopy.open(resource, files, document, signal);
		return { blank, saved, text, cleared: cleared.model.getValue() };
	},
	async roundTripDraft(bytes: number[]) {
		using files = new FileService();
		using provider = new InMemoryFileSystemProvider();
		using registration = files.registerProvider('ash-userdata', provider);
		const resource = URI.parse('ash-userdata:/user/creator/demo/docs/document.docx');
		const signal = new AbortController().signal;
		await files.createDirectory(URI.parse('ash-userdata:/user/creator/demo/docs'));
		await files.writeFileBytes(resource, new Uint8Array(bytes));
		using copy = await DocsWorkingCopy.open(resource, files, document, signal);
		const empty = copy.model.getValue();
		await copy.editFromChat(copy.editVersion, [{ type: 'append', text: '# 标题\n\n**正文**' }], signal);
		copy.model.undo();
		const undone = copy.model.getValue();
		copy.model.redo();
		using next = await DocsWorkingCopy.open(resource, files, document, signal);
		return { empty, undone, dirty: copy.isDirty, reopened: next.model.getValue(), exported: Array.from(await next.serialize(signal)) };
	},
	async openDocx(bytes: number[]) {
		backgroundEditors.clear();
		const files = backgroundEditors.add(new FileService());
		const resource = URI.file('/notes/input.docx');
		backgroundEditors.add(files.registerProvider('file', backgroundEditors.add(new InMemoryFileSystemProvider())));
		await files.createDirectory(URI.file('/notes'));
		await files.writeFileBytes(resource, new Uint8Array(bytes));
		const host = document.getElementById('root')!;
		host.replaceChildren();
		const pages = document.createElement('div');
		pages.className = 'ash-docx-pages';
		host.append(pages);
		docx = backgroundEditors.add(await DocsWorkingCopy.open(resource, files, document, new AbortController().signal));
		new DocsLayout(pages, await DocsDocument.open(new Uint8Array(bytes), document, new AbortController().signal)).render();
	},
	get docxText() { return docx!.model.getValue(); },
	insertDocx(anchor: string, text: string) {
		const model = docx!.model;
		const index = model.getValue().indexOf(anchor);
		if (index < 0) throw new Error('Missing text anchor');
		model.applyOperations([{ range: model.getRangeAt(index + anchor.length, 0), text }]);
	},
	async saveDocx() {
		await docx!.save(new AbortController().signal);
		return Array.from(await docx!.serialize(new AbortController().signal));
	},
	async backgroundHighlights(count: number) {
		backgroundEditors.clear();
		backgroundEditorLifetimes.length = 0;
		const runtime = await loadArkdown();
		for (let index = 0; index < count; index++) {
			const lifetime = backgroundEditors.add(new DisposableStore());
			backgroundEditorLifetimes.push(lifetime);
			const parent = document.createElement('div');
			parent.hidden = true;
			document.body.append(parent);
			lifetime.add(toDisposable(() => parent.remove()));
			const model = lifetime.add(new TextModel('Remote shared document'));
			const editor = lifetime.add(services.createInstance(ArkdownEditor, parent, model, runtime, 'rich', (error: unknown) => errors.push(String(error)), () => {}, undefined));
			editor.setRemoteChanges(Array.from({ length: 6 }, (_, slot) => ({ id: slot, clientId: String(slot), start: 0, end: 6, inserted: 'Remote', removed: '' })));
		}
	},
	closeBackgroundEditor() { backgroundEditorLifetimes.pop()?.dispose(); },
	async mount(source: string, mode: ArkdownEditorMode = 'rich', inFrame = false) {
		comments?.dispose(); comments = undefined; imageToolbarResources.clear(); editor?.dispose(); model?.dispose(); errors.length = 0;
		const runtime = await loadArkdown();
		model = new TextModel(source);
		let parent = document.getElementById('root')!;
		if (inFrame) {
			const frame = document.createElement('iframe');
			frame.title = 'Document window';
			parent.replaceChildren(frame);
			parent = frame.contentDocument!.body;
		}
		editor = services.createInstance(ArkdownEditor, parent, model, runtime, mode, (error: unknown) => errors.push(String(error)), () => {}, undefined);
		if (inFrame) {
			const outside = parent.ownerDocument.createElement('button');
			outside.textContent = 'Outside document';
			parent.append(outside);
		}
		editor.focus();
	},
	get source() { return model!.getValue(); },
	get plainText() { return editor!.getPlainText(); },
	get errors() { return [...errors]; },
	mode(value: ArkdownEditorMode) { editor!.setMode(value); },
	readOnly(value: boolean) { editor!.setReadOnly(value); },
	insertBlock(value: string) { editor!.insertBlock(value); },
	async insertImage(source: string, name = 'Studio.png') {
		const bytes = new Uint8Array(await (await fetch(source)).arrayBuffer());
		await editor!.insertImages(async () => [await readArkdownImage(bytes, name)]);
	},
	beginImage(source: string) {
		let resolve!: (value: readonly ArkdownImageSource[] | undefined) => void;
		const complete = editor!.insertImages(() => new Promise(done => { resolve = done; }));
		return { finish: async () => { resolve([{ source, description: 'Pending' }]); await complete; } };
	},
	get selectedImageLink() { return editor!.selectedImageLink; },
	get selectedTextLink() { return editor!.selectedTextLink; },
	get headings() { return editor!.headings.entries; },
	async sharedDocument() {
		return (await renderSharedDocument(model!.getValue(), document, new AbortController().signal)).innerHTML;
	},
	imageActionAfterReplacement(source: string) {
		const action = editor!.selectedImage?.getActions(false).alignment[1];
		model!.setValue(source);
		return action?.run();
	},
	showImageToolbar() {
		imageToolbarResources.clear();
		const toolbar = imageToolbarResources.add(services.createInstance(DocsSelectionToolbar, document.getElementById('root')!, () => editor, undefined));
		imageToolbarResources.add(editor!.onDidChangeSelection(() => toolbar.update()));
		toolbar.update();
	},
	setHeading(level: number) { editor!.setHeading(level); },
	setListKind(value: 'bullet' | 'ordered' | 'task') { editor!.setListKind(value); },
	get formatting() { return editor!.getSelectionFormatting(); },
	format(mark: '**' | '_' | '~~' | '`') { editor!.format(mark); },
	setTextColor(color: ArkdownTextColor | undefined) { editor!.setTextColor(color); },
	setHighlight(active: boolean) { editor!.setHighlight(active); },
	toggleUnderline() { editor!.toggleUnderline(); },
	indent(direction: 'increase' | 'decrease') { editor!.indentList(direction); },
	canIndent(direction: 'increase' | 'decrease') { return editor!.canIndentList(direction); },
	get selectionBounds() { return editor!.getSelectionBounds()?.toJSON(); },
	togglePageWidth() { editor!.togglePageWidth(); },
	get isPageWide() { return editor!.isPageWide; },
	get typography() { return editor!.getTypography(); },
	setTypography(part: keyof DocsTypography, family: DocsFontFamily) { editor!.setTypography(part, family); },
	get commentState() { const state = editor!.comments.snapshot; return { ...state, anchors: [...state.anchors] }; },
	captureComment() { return editor!.captureCommentSelection(); },
	createComment(body: string, draft?: DocsCommentDraft) { return editor!.comments.create(body, '11111111-1111-4111-8111-111111111111', draft); },
	replyComment(id: string, body: string) { editor!.comments.reply(id, body, '11111111-1111-4111-8111-111111111111'); },
	editComment(id: string, messageId: string, body: string) { editor!.comments.editMessage(id, messageId, body); },
	resolveComment(id: string, resolved: boolean) { editor!.comments.setState(id, resolved ? DocsCommentState.Resolved : DocsCommentState.Open); },
	deleteComment(id: string) { editor!.comments.deleteThread(id); },
	undo() { editor!.undo(); },
	redo() { editor!.redo(); },
	showComments() {
		if (!comments) { comments = services.createInstance(DocsComments, document.getElementById('root')!, document.getElementById('root')!, () => 'Draft document', () => {}); comments.setEditor(editor!); }
		comments.showAll();
	},
	requestComment() { editor!.requestComment(); },
	async switchDocument(source: string) {
		const runtime = await loadArkdown(), previous = editor, previousModel = model;
		model = new TextModel(source);
		editor = services.createInstance(ArkdownEditor, document.getElementById('root')!, model, runtime, 'rich', (error: unknown) => errors.push(String(error)), () => {}, undefined);
		previous?.dispose(); previousModel?.dispose();
		comments?.setEditor(editor); editor.focus();
	},
	async concurrentCommentReplies() {
		const lifetime = new DisposableStore();
		try {
			const runtime = await loadArkdown();
			const commentsFor = (model: TextModel) => {
				const projection = lifetime.add(runtime.createProjection());
				return new ArkdownComments(model, runtime, () => true, () => ({ start: 0, end: 0 }), () => projection.parse(model.getValue()));
			};
			const initial = lifetime.add(new TextModel('Shared words'));
			const initialComments = commentsFor(initial);
			const threadId = initialComments.create('Initial comment', '11111111-1111-4111-8111-111111111111');
			const left = lifetime.add(runtime.createBuffer(41, initial.getValue())), right = lifetime.add(runtime.createBuffer(42, ''));
			right.applyUpdate(left.encodeUpdate());
			const make = (buffer: typeof left) => {
				const model = lifetime.add(new TextModel(buffer.source));
				lifetime.add(model.onDidChangeContent(event => buffer.apply(event.changes.map(edit => ({ range: { start: edit.rangeOffset, end: edit.rangeOffset + edit.rangeLength }, text: edit.text })))));
				return commentsFor(model);
			};
			make(left).reply(threadId, 'Concurrent left', '11111111-1111-4111-8111-111111111111');
			make(right).reply(threadId, 'Concurrent right', '22222222-2222-4222-8222-222222222222');
			const a = left.encodeUpdate(), b = right.encodeUpdate();
			left.applyUpdate(b); right.applyUpdate(a);
			const model = lifetime.add(new TextModel(left.source));
			const result = commentsFor(model).snapshot;
			return { converged: left.source === right.source, invalid: result.invalid, messages: result.threads[0]?.messages.map(message => message.body) };
		} finally { lifetime.dispose(); }
	},
	async importMarkdown(source: string, files: Record<string, number[]>, resource = 'file:///notes/source.md') {
		const reads: string[] = [];
		const markdown = await importDocsText(source, 'markdown', URI.parse(resource), async target => {
			reads.push(target.toString());
			if (!files[target.toString()]) throw new Error('Fixture resource not found: ' + target.toString());
			return new Uint8Array(files[target.toString()]);
		});
		return { markdown, reads };
	},
	importDocx(bytes: number[]) { return importDocsDocx(new Uint8Array(bytes), document, new AbortController().signal); },
	get exportFormats() { return getDocsExportFormats().map(format => ({ id: format.id, label: format.label, extension: format.extension })); },
	async exportFile(format: string, replacement?: string) {
		const pending = exportDocsDocument(model!.getValue(), format, document, new AbortController().signal);
		if (replacement !== undefined) model!.setValue(replacement);
		return Array.from(await pending);
	},
	async abortedExport(format: string) {
		const controller = new AbortController(); controller.abort();
		try { await exportDocsDocument(model!.getValue(), format, document, controller.signal); return false; }
		catch (error) { return error instanceof DOMException && error.name === 'AbortError'; }
	},
	external(source: string) { model!.setValue(source); },
};
declare global { interface Window { arkdownFixture: typeof fixture; } }
window.arkdownFixture = fixture;
document.getElementById('bold')!.onclick = () => editor!.format('**');
document.body.dataset.ready = 'true';
