import './docsEditorPane.css';
import { h, type IDimension } from '../../../../base/browser/dom.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { basename, extUri } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService, IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { IWorkingCopyBackupService } from '../../../../workbench/services/workingCopy/common/workingCopyBackupService.js';
import { IWorkingCopyService } from '../../../../workbench/services/workingCopy/common/workingCopyService.js';
import type { ISessionsEditorPage } from '../../../browser/parts/editorPart.js';
import { ArtifactKindContext } from '../../../common/contextkeys.js';
import { IAgentWindowService } from '../../../services/agentWindow/common/agentWindowService.js';
import { IArtifactAutoSaveService } from '../../../services/artifactAutoSave/common/artifactAutoSaveService.js';
import { ArtifactTitleBarWidget } from '../../artifact/browser/artifactTitleBarWidget.js';
import { ArtifactToolbar, type ArtifactToolbarAction } from '../../artifact/browser/widget/artifactToolbar.js';
import { DOCX_EDITOR_ID, DocxContentFocused } from '../common/docs.js';
import { DocxView } from './docxView.js';
import { DocxWorkingCopy } from './docxWorkingCopy.js';

export class DocxEditorPane extends EditorPane implements ISessionsEditorPage {
	readonly id = DOCX_EDITOR_ID;
	private readonly inputStore = this._register(new DisposableStore());
	private titlebar!: ArtifactTitleBarWidget;
	private root!: HTMLElement;
	private pages!: HTMLElement;
	private status!: HTMLElement;
	private actions!: ReturnType<ArtifactToolbar['createActionGroup']>;
	private copy: DocxWorkingCopy | undefined;
	private view: DocxView | undefined;
	private generation = 0;
	private pageCount = 0;
	private approximate = false;
	private manualZoom = false;

	get titlebarContent(): HTMLElement { return this.titlebar.domNode; }
	get workingCopy(): DocxWorkingCopy | undefined { return this.copy; }

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IFileService private readonly files: IFileService,
		@IWorkingCopyService private readonly copies: IWorkingCopyService,
		@IArtifactAutoSaveService private readonly autoSave: IArtifactAutoSaveService,
		@IWorkingCopyBackupService private readonly backups: IWorkingCopyBackupService,
		@IFileDialogService private readonly fileDialogs: IFileDialogService,
		@IDialogService private readonly dialogs: IDialogService,
		@IAgentWindowService private readonly entries: IAgentWindowService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) { super(DOCX_EDITOR_ID, theme, storage); }

	override create(parent: HTMLElement): void {
		const doc = parent.ownerDocument;
		const label = localize({ bundle: 'ash.docs', key: 'actions' }, 'Docs actions');
		this.root = h(doc, 'section', { className: 'ash-docs-workspace', attributes: { 'data-artifact-mode': 'docs', 'data-docs-format': 'docx' } });
		this.titlebar = this._register(this.instantiation.createInstance(ArtifactTitleBarWidget, doc, label, undefined));
		const context = this._register(this.contextKeys.createScoped(this.root));
		ArtifactKindContext.bindTo(context).set('docs');
		const scoped = this._register(this.instantiation.createChild(new ServiceCollection([IContextKeyService, context])));
		const toolbar = this._register(scoped.createInstance(ArtifactToolbar, doc, {}));
		this.actions = toolbar.createActionGroup(label);
		toolbar.setWorkspaceContext(this);
		this.pages = h(doc, 'div', { className: 'ash-docx-pages' });
		DocxContentFocused.bindTo(this._register(context.createScoped(this.pages))).set(true);
		this.status = h(doc, 'div', { className: 'ash-docx-status', attributes: { role: 'status' } });
		const viewport = h(doc, 'div', { className: 'ash-docx-scroll', attributes: { tabindex: '0' } }, this.pages);
		this.root.append(viewport, this.status, toolbar.domNode);
		parent.append(this.root);
		super.create(this.root);
		this.registerEditorKeydown(event => {
			if ((!event.ctrlKey && !event.metaKey) || event.altKey || event.isComposing || event.key.toLowerCase() !== 's') return;
			const copy = this.copy;
			if (!copy) return;
			event.preventDefault();
			event.stopPropagation();
			const save = event.shiftKey ? this.saveCopy(copy) : this.save();
			void save.catch(error => this.dialogs.error(error instanceof Error ? error.message : String(error)));
		}, true);
		this._register(toDisposable(() => this.root.remove()));
	}

	override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		if (this.copy && extUri.isEqual(this.copy.resource, input.resource)) return;
		this.clearInput();
		const generation = this.generation;
		const owner = this.root.ownerDocument;
		const copy = await DocxWorkingCopy.open(input.resource, this.files, owner, signal);
		try {
			const backup = await this.backups.resolve(input.resource, DOCX_EDITOR_ID);
			if (backup?.typeId === DOCX_EDITOR_ID && backup.kind === 'structuredDocument') await copy.restoreBackup(backup.content);
			signal.throwIfAborted();
			if (generation !== this.generation || this.isDisposed) { copy.dispose(); return; }
			this.copy = copy;
			this.titlebar.setTitle(basename(input.resource));
			this.view = this.inputStore.add(new DocxView(this.pages, copy, layout => {
				this.pageCount = layout.pages;
				this.fitWidth();
				this.approximate = layout.approximate;
				this.refresh();
			}));
			this.inputStore.add(copy.onDidChangeDirty(() => this.refresh()));
			this.inputStore.add(copy.onDidChangeExternalChange(() => this.refresh()));
			this.inputStore.add(this.copies.register(copy));
			this.inputStore.add(this.autoSave.register(copy));
			this.inputStore.add(copy);
		} catch (error) {
			if (generation === this.generation) this.clearInput();
			copy.dispose();
			throw error;
		}
	}

	override clearInput(): void {
		this.generation++;
		this.inputStore.clear();
		this.copy = undefined;
		this.view = undefined;
		this.manualZoom = false;
		this.pages?.replaceChildren();
		this.titlebar?.closeTitleMenu();
	}

	private refresh(): void {
		const copy = this.copy;
		if (!copy) return;
		const state = copy.hasExternalChange ? localize({ bundle: 'ash.docs', key: 'docxChanged' }, 'The file changed outside Ash. Reload it or save a separate copy.')
			: copy.readonly ? localize({ bundle: 'ash.docs', key: 'docxReadonly' }, 'This Word document is read-only.')
				: copy.isDirty ? localize({ bundle: 'ash.docs', key: 'docxDirty' }, 'Unsaved changes') : localize({ bundle: 'ash.docs', key: 'docxSaved' }, 'Saved locally');
		const info = localize({ bundle: 'ash.docs', key: 'docxStatus' }, '{0} · Pages {1} · {2}%', state, this.pageCount, Math.round(100 * Number(this.pages.style.zoom || 1)));
		this.status.textContent = this.approximate ? info + ' · ' + localize({ bundle: 'ash.docs', key: 'docxApproximate' }, 'Complex content may differ from Word. Some paragraphs are read-only.') : info;
		this.status.classList.toggle('conflict', copy.hasExternalChange);
		const action = (id: string, label: string, icon: typeof Lxicon.save, run: () => unknown, enabled = true): ArtifactToolbarAction =>
		({
			id: 'sessions.docs.docx.' + id, label, tooltip: label, icon, enabled, run: async () => {
				try { await run(); }
				catch (error) { await this.dialogs.error(error instanceof Error ? error.message : String(error)); }
			}
		});
		const duplicate = action('copy', localize({ bundle: 'ash.docs', key: 'docxSaveCopy' }, 'Save a copy…'), Lxicon.copy, () => this.saveCopy(copy));
		const reload = action('reload', localize({ bundle: 'ash.docs', key: 'docxReload' }, 'Reload from disk'), Lxicon.refresh, () => this.reload(copy));
		this.titlebar.setActions([duplicate, reload]);
		this.actions.setActions([
			action('undo', localize({ bundle: 'ash.docs', key: 'docxUndo' }, 'Undo'), Lxicon.discard, () => this.view?.history(false), copy.document.canUndo),
			action('redo', localize({ bundle: 'ash.docs', key: 'docxRedo' }, 'Redo'), Lxicon.redo, () => this.view?.history(true), copy.document.canRedo),
			action('zoomOut', localize({ bundle: 'ash.docs', key: 'docxZoomOut' }, 'Zoom out'), Lxicon.zoomOut, () => this.zoom(-1)),
			action('zoomIn', localize({ bundle: 'ash.docs', key: 'docxZoomIn' }, 'Zoom in'), Lxicon.zoomIn, () => this.zoom(1)),
			action('discuss', localize({ bundle: 'ash.docs', key: 'discussion' }, 'Discuss document'), Lxicon.commentSession, () => this.entries.setConversationVisible(true)),
		]);
	}

	private fitWidth(): void {
		if (this.manualZoom) return;
		const width = this.pages.parentElement?.clientWidth ?? 0;
		const paper = Math.max(...Array.from(this.pages.children, page => (page as HTMLElement).offsetWidth));
		if (width > 0 && paper > 0) this.pages.style.zoom = String(Math.max(0.45, Math.min(1, (width - 36) / paper)));
	}

	private zoom(direction: number): void {
		this.manualZoom = true;
		const current = Math.round(Number(this.pages.style.zoom || 1) * 10);
		this.pages.style.zoom = String(Math.min(25, Math.max(3, current + direction)) / 10);
		this.refresh();
	}

	private async reload(copy: DocxWorkingCopy): Promise<void> {
		if (copy.isDirty && !(await this.dialogs.confirm({ message: localize({ bundle: 'ash.docs', key: 'docxConfirmReload' }, 'Discard unsaved changes and reload this document?') })).confirmed) return;
		if (copy === this.copy) await copy.revert(new AbortController().signal);
	}

	private async saveCopy(copy: DocxWorkingCopy): Promise<void> {
		const resource = await this.fileDialogs.showSaveDialog({
			defaultUri: copy.resource,
			filters: [{ name: localize('document.output.docx', 'Word document (DOCX)'), extensions: ['docx'] }],
		});
		if (resource && this.copy === copy) await this.saveAs(resource);
	}

	async save(): Promise<void> { await this.copy?.save(new AbortController().signal); }
	async saveAs(resource: URI): Promise<void> { await this.copy?.saveAs(resource, new AbortController().signal); }
	override focus(): void { (this.pages.querySelector<HTMLElement>('[contenteditable]') ?? this.pages.parentElement)?.focus(); }

	override layout(dimension: IDimension): void {
		this.root.style.width = dimension.width + 'px';
		this.root.style.height = dimension.height + 'px';
		this.fitWidth();
		this.refresh();
	}

	override setVisible(visible: boolean): void {
		super.setVisible(visible);
		if (visible) this.view?.render();
		else this.titlebar?.closeTitleMenu();
	}
}
