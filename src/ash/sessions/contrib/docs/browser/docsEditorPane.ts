import { ArtifactChatInput, artifactChatInputCommand, artifactSelection } from '../../artifact/browser/artifactChatInput.js';
import { artifactDraftHome } from '../../artifact/common/artifactStorage.js';
import { docsExportSource } from './docsExport.js';
import { docsShareSource } from './docsShare.js';
import '../../../../base/browser/ui/edgeFade.css';
import { showArtifactVersions } from '../../artifact/browser/artifactVersionDialog.js';
import { DocsVersions, markdownVersions } from './docsVersions.js';
import { matchesWorkingCopyBackup } from '../../../../workbench/services/workingCopy/common/workingCopyBackupTracker.js';
import './docsEditorPane.css';
import { ArkdownEditorPane } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownEditorPane.js';
import type { ArkdownEditor } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownEditor.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { IArtifactAutoSaveService } from '../../../../workbench/services/sessions/common/artifactAutoSaveService.js';
import { addDisposableListener, h, type IDimension } from '../../../../base/browser/dom.js';
import type { IAction } from '../../../../base/common/actions.js';
import { basename, extUri } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { FloatingToolbar } from '../../../../platform/actions/browser/floatingToolbar.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import type { IWorkingCopy } from '../../../../workbench/services/workingCopy/common/workingCopy.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { DocsWorkingCopy } from './docsWorkingCopy.js';
import { openDocsPreview } from './docsDocument.js';
import type { WordPreview } from '../../../../../../extensions/office/common/api.js';
import './docsView.css';
import type { IResourceEditorInput, ISaveOptions } from '../../../../workbench/common/editor.js';
import { resourceFileName } from '../../../../workbench/browser/download.js';
import { IFileTextModelService } from '../../../../workbench/services/textmodelResolver/common/textModelResourceService.js';
import { IWorkingCopyBackupService } from '../../../../workbench/services/workingCopy/common/workingCopyBackupService.js';
import type { DocumentTextFormat } from '../../../../workbench/services/documentEditor/common/documentCodec.js';
import { DOCS_EDITOR_ID, isDocsResource } from '../common/docs.js';
import { checkDocsImageSize, readArkdownImage } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownImages.js';
import { assetDocumentId } from '../../assets/browser/assetLibraryService.js';
import type { IAssetPickerTarget } from '../../assets/browser/assetPickerWidget.js';
import { ArtifactAssetMount } from '../../artifact/browser/artifactAssets.js';
import { ArtifactPreview } from '../../artifact/browser/artifactPreview.js';
import { ArtifactEditorToolbar } from '../../artifact/browser/artifactEditorToolbar.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactContextMenu, artifactDropdownProvider } from '../../artifact/browser/artifactContextMenu.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { DocsToolbar, getDocsMenuActionViewItem } from './docsToolbar.js';
import { DocsSelectionToolbar } from './docsSelectionToolbar.js';
import { DocsComments } from './docsComments.js';
import '../../artifact/browser/artifactSurface.css';
import { exportDocsDocument, exportDocsFile, getDocsExportFormats } from './docsImportExport.js';

/** Docs presentation over Arkdown and the shared file-backed text working copy. */
export class DocsEditorPane extends EditorPane {
	readonly id = DOCS_EDITOR_ID;
	private editor!: ArkdownEditorPane;
	private artifactEditorToolbar!: ArtifactEditorToolbar;
	private root!: HTMLElement;
	private body!: HTMLElement;
	private main!: HTMLElement;
	private preview!: ArtifactPreview<WordPreview<HTMLElement>>;
	private status!: HTMLElement;
	private readonly assets = this._register(new MutableDisposable<ArtifactAssetMount>());
	private readonly copyListeners = this._register(new MutableDisposable<DisposableStore>());
	public shareSource?: ReturnType<typeof docsShareSource>;
	private documentInput: IResourceEditorInput | undefined;
	private readonly autoSaveScope = this._register(new MutableDisposable());
	private toolbar!: FloatingToolbar;
	private chatInput!: ArtifactChatInput;
	docsToolbar!: DocsToolbar;
	private contextMenu!: ArtifactContextMenu;
	private selectionToolbar!: DocsSelectionToolbar;
	comments!: DocsComments;
	public get onDidChangeEditorState() { return this.editor.onTitleAreaUpdate; }
	public get isReadonly(): boolean { return this.editor.isReadonly; }
	public get workingCopy(): IWorkingCopy | undefined { return this.editor.workingCopy; }
	public override getTitleControl(): HTMLElement | undefined { return this.artifactEditorToolbar?.domNode; }

	constructor(private readonly saveHandler: (() => Promise<void | boolean>) | undefined,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IThemeService theme: IThemeService,
		@IStorageService private readonly draftStorage: IStorageService,
		@IArtifactAutoSaveService private readonly autoSave: IArtifactAutoSaveService,
		@IFileTextModelService private readonly models: IFileTextModelService,
		@IWorkingCopyBackupService private readonly backups: IWorkingCopyBackupService,
		@IFileService private readonly files: IFileService,
		@IDialogService private readonly dialogs: IDialogService,
		@IUserDataProfileService private readonly profiles: IUserDataProfileService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
	) {
		super(DOCS_EDITOR_ID, theme, draftStorage);
	}

	override create(parent: HTMLElement): void {
		const document = parent.ownerDocument;
		this.root = h(document, 'section', { className: 'ash-docs-workspace', attributes: { 'data-artifact-mode': 'docs' } });
		const context = this._register(this.contextKeys.createScoped(this.root));
		ArtifactKindContext.bindTo(context).set('docs');
		this.artifactEditorToolbar = this._register(this.instantiation.createInstance(ArtifactEditorToolbar, document, {
			kind: 'docs', ariaLabel: localize({ bundle: 'ash.docs', key: 'actions' }, 'Docs actions'), toolbarOptions: { contextKeyService: context },
		}));
		this.artifactEditorToolbar.setTitleActions(() => {
			const input = this.documentInput;
			if (!input) return undefined;
			const title = input.label ?? basename(input.resource);
			return {
				title,
				documentActions: [...this.docsToolbar.getDocumentActions(), ...this.getDocumentMenuActions()],
				showVersions: this.versionAction(title),
				getCodeAttachment: () => ({ name: resourceFileName(basename(input.resource).replace(/\.docx$/iu, '.md'), 'text/markdown'), content: this.editor.getControl()?.getText() ?? '' }),
			};
		});
		this.body = h(document, 'div', { className: 'ash-docs-workspace-body ash-artifact-surface ash-fade-vertical' });
		const scopedInstantiation = this._register(this.instantiation.createChild(new ServiceCollection([IContextKeyService, context])));
		// The prose focus scope must inherit the document selection and command context.
		this.editor = this._register(scopedInstantiation.createInstance(ArkdownEditorPane, { id: DOCS_EDITOR_ID, onSave: this.saveHandler }));
		this._register(this.editor.onTitleAreaUpdate(() => this.refreshActions()));
		const menuOptions = {
			menuClassName: 'ash-docs-format-menu ash-docs-insert-menu',
			getMenuActionViewItem: getDocsMenuActionViewItem,
		};
		const getTitle = () => this.documentInput?.label ?? (this.documentInput ? basename(this.documentInput.resource) : '');
		this.docsToolbar = this._register(scopedInstantiation.createInstance(DocsToolbar, this.editor, getTitle, () => {
			this.preview.close(false);
			this.comments.showAll();
		}));
		const main = h(document, 'div', { className: 'ash-docs-workspace-main' }, this.body);
		this.comments = this._register(scopedInstantiation.createInstance(DocsComments, this.root, this.body, getTitle, () => this.preview.close(false)));
		this.comments.bindToolbar(this.artifactEditorToolbar);
		this.contextMenu = this._register(scopedInstantiation.createInstance(ArtifactContextMenu, {
			...menuOptions,
			getActionsContext: () => this,
		}));
		this.main = main;
		const scroll = h(document, 'section', {
			className: 'ash-docx-scroll',
			attributes: { role: 'region', 'aria-label': localize({ bundle: 'ash.docs', key: 'previewLayout' }, 'Preview Word layout'), tabindex: '0' },
		});
		this.preview = this._register(new ArtifactPreview<WordPreview<HTMLElement>>(scroll, {
			render: doc => {
				const pages = h(document, 'div', { className: 'ash-docx-pages' });
				scroll.replaceChildren(pages);
				doc.render(pages);
			},
			clear: () => scroll.replaceChildren(),
			focusEditor: () => this.editor.focus(),
		}));
		this._register(this.preview.onDidChangeOpen(open => {
			this.main.hidden = this.toolbar.root.hidden = open;
			this.refreshActions();
		}));
		this.status = h(document, 'div', { className: 'ash-docx-status' });
		this.status.hidden = true;
		this.root.append(main, this.preview.domNode, this.status);
		this.toolbar = this._register(scopedInstantiation.createInstance(FloatingToolbar, this.root, {
			menuId: Menus.ArtifactFloatingToolbar,
			...this.docsToolbar.toolbarOptions(artifactDropdownProvider(scopedInstantiation.get(IContextMenuService), menuOptions)),
			position: 'bottom-center',
			actionContext: this,
			ariaLabel: localize({ bundle: 'ash.docs', key: 'actions' }, 'Docs actions'),
			moreActionsPlacement: { beforeActionId: artifactChatInputCommand.id },
		}));
		this.chatInput = this._register(scopedInstantiation.createInstance(ArtifactChatInput, {
			toolbar: this.toolbar.element, scope: context, owner: this, focus: () => this.focus(),
			selection: () => {
				const text = this.editor.getControl()?.getSelectedText();
				return text ? artifactSelection(getTitle(), text) : undefined;
			},
		}));
		parent.append(this.root);
		this.editor.create(this.body);
		this.selectionToolbar = this._register(scopedInstantiation.createInstance(DocsSelectionToolbar, main, () => this.editor.getControl(), this.docsToolbar));
		// The source editor retains its own text-editing menu; the rich document uses Artifact actions.
		const openMenu = (event: MouseEvent | KeyboardEvent) => {
			const widget = this.editor.getControl();
			if (event.defaultPrevented || !event.target || !this.body.contains(event.target as Node) || widget?.getMode() !== 'rich') return;
			const pointer = 'clientX' in event ? event : undefined;
			event.preventDefault();
			event.stopPropagation();
			widget.syncTextSelection(pointer);
			this.docsToolbar.update();
			this.selectionToolbar.close();
			const text = (widget.hasTextSelection || !!widget.selectedTextLink?.url) && !widget.hasTableSelection && !widget.selectedImage;
			const bounds = text && widget.getSelectionBounds();
			this.contextMenu.show({
				menuId: text ? Menus.DocsTextContext : Menus.DocsContext,
				anchor: pointer ? { x: pointer.clientX, y: pointer.clientY, targetWindow: document.defaultView! }
					: bounds ? { x: bounds.left, y: bounds.bottom, targetWindow: document.defaultView! } : widget.domNode,
				autoSelectItem: !pointer,
				resolveSubmenu: item => this.docsToolbar.resolveContextSubmenu(item),
				restoreFocus: () => widget.focus(),
			});
		};
		this._register(addDisposableListener(this.body, 'contextmenu', openMenu));
		this._register(addDisposableListener(this.body, 'keydown', event => {
			if (!event.isComposing && (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) openMenu(event);
		}));
		super.create(this.root);
		this.createEditorToolbar(this.artifactEditorToolbar.domNode, parent, this.root);
		this.refreshActions();
	}

	override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		this.artifactEditorToolbar.resetTitleInteraction();
		this.hideMenus();
		if (this.workingCopy && extUri.isEqual(this.workingCopy.resource, input.resource)) return;
		this.chatInput.reset();
		this.preview.close(false);
		this.assets.clear();
		this.copyListeners.clear();
		const word = isDocsResource(input.resource);
		const backup = !word && this.models.getModel(input.resource) ? undefined : await this.backups.resolve(input.resource, word ? DOCS_EDITOR_ID : undefined);
		signal.throwIfAborted();
		if (word) {
			const managed = extUri.isEqualOrParent(input.resource, this.profiles.currentProfile.location);
			const copy = await DocsWorkingCopy.open(input.resource, this.files, this.root.ownerDocument, signal, managed, this.draftStorage,
				extUri.isEqualOrParent(input.resource, artifactDraftHome(this.profiles.currentProfile.location, 'docs')) ? backup?.content : undefined);
			try {
				if (backup && matchesWorkingCopyBackup(backup, copy)) copy.restoreBackup(backup.content);
			} catch (error) { copy.dispose(); throw error; }
			await this.editor.setInput(input, signal, copy);
			const listeners = this.copyListeners.value = new DisposableStore();
			listeners.add(copy.onDidChangeContent(() => this.preview.close(false)));
			listeners.add(copy.onDidChangeDirty(() => this.updateStatus()));
			listeners.add(copy.onDidChangeExternalChange(() => this.updateStatus()));
		} else {
			await this.editor.setInput(input, signal);
			if (backup && this.workingCopy && matchesWorkingCopyBackup(backup, this.workingCopy) && !this.workingCopy.isDirty) await this.workingCopy.restoreBackup(backup.content);
		}
		this.root.dataset.docsFormat = word ? 'docx' : 'markdown';
		this.updateStatus();
		this.documentInput = input;
		this.shareSource = docsShareSource(input.resource, () => input.label ?? basename(input.resource),
			() => this.exportText('markdown'), () => this.documentInput === input && this.isVisible() && !this.isDisposed);
		this.artifactEditorToolbar.setShareSource(this.shareSource);
		this.artifactEditorToolbar.toolbar.context = this;
		this.assets.value = this.instantiation.createInstance(ArtifactAssetMount, this, this.main, {
			documentId: assetDocumentId(input.resource),
			supportsImages: true,
			canInsert: () => !this.preview.isOpen && !this.editor.isReadonly && this.editor.getControl()?.getMode() === 'rich',
			insert: async asset => {
				const widget = this.editor.getControl();
				if (!widget) return;
				if (asset.kind === 'text') widget.insertPlainText(asset.text);
				else await widget.insertImages(async () => {
					checkDocsImageSize(asset.blob.size);
					return [await readArkdownImage(new Uint8Array(await asset.blob.arrayBuffer()), asset.title)];
				});
				if (widget === this.editor.getControl()) widget.focus();
			},
			focus: () => this.focus(),
			layout: () => this.layoutBody(),
			reveal: () => {
				if (!this.preview.isOpen) return false;
				this.preview.close(false);
				return true;
			},
		} satisfies IAssetPickerTarget);
		const widget = this.editor.getControl();
		if (widget) {
			widget.resolveTextShortcut = shortcut => this.docsToolbar.runTextShortcut(widget, shortcut);
			widget.resolveImageActions = image => this.docsToolbar.imageActions(image);
		}
		this.comments.setEditor(widget);
		if (this.workingCopy) this.autoSaveScope.value = this.autoSave.register(this.workingCopy);
		const updateTitle = () => this.artifactEditorToolbar.setTitle(input.label ?? basename(input.resource));
		if (input.onDidChangeLabel) (this.copyListeners.value ??= new DisposableStore()).add(input.onDidChangeLabel(updateTitle));
		updateTitle();
		this.artifactEditorToolbar.refreshTitleActions();
		this.refreshActions();
	}

	override clearInput(): void {
		this.chatInput?.reset();
		this.shareSource = undefined;
		this.comments?.setEditor(undefined);
		this.artifactEditorToolbar?.setShareSource(undefined);
		this.assets.clear(); this.copyListeners.clear(); this.preview?.close(false); this.artifactEditorToolbar?.resetTitleInteraction(); this.hideMenus(); this.autoSaveScope.clear(); this.documentInput = undefined; this.editor.clearInput();
	}
	override layout(dimension: IDimension): void {
		this.root.style.width = `${dimension.width}px`;
		this.root.style.height = `${dimension.height}px`;
		this.layoutBody();
	}
	private layoutBody(): void {
		this.editor.layout({ width: this.body.clientWidth, height: this.body.clientHeight });
		this.comments?.layout();
		this.selectionToolbar?.update();
	}
	override focus(): void { if (this.preview.isOpen) this.preview.focus(); else this.editor.focus(); }
	override setVisible(visible: boolean): void { super.setVisible(visible); this.editor.setVisible(visible); this.assets.value?.setActive(visible); if (!visible) { this.artifactEditorToolbar?.resetTitleInteraction(); this.hideMenus(); } }
	override getControl(): ArkdownEditor | undefined { return this.editor.getControl(); }
	get isDirty(): boolean { return this.editor.isDirty; }
	get hasExternalChange(): boolean { return this.editor.hasExternalChange; }
	async save(options?: ISaveOptions): Promise<void> { await this.editor.save(options); }
	async saveAs(resource: URI): Promise<void> { await this.editor.saveAs(resource); }
	containsAccessibilityFocus(target: HTMLElement): boolean { return this.containsEditorElement(target) || this.editor.containsAccessibilityFocus(target); }
	getAccessibleContent(): string { return [this.editor.getAccessibleContent(), this.comments?.getAccessibleContent()].filter(Boolean).join('\n\n'); }
	getAccessibilityHelp(): readonly string[] {
		return [...this.editor.getAccessibilityHelp(), this.comments.help,
		localize('sessions.artifacts.links.docsHelp', 'Select text and press <keybinding:sessions.docs.link> to paste a web or email link or search headings. Use the arrow keys and Enter to choose a destination. Escape cancels. Use Open link to go to a heading.'),
		localize({ bundle: 'ash.docs', key: 'exportHelp' }, 'Export offers Word document, PDF document and Markdown file. Export creates a separate file from the current document, including unsaved edits. PDF contains rendered page images.'), localize({ bundle: 'ash.docs', key: 'imageHelp' }, 'Insert image opens a local PNG, JPEG, GIF or WebP file. Images can also be pasted or dropped and are embedded in the document. Use Tab to focus an image. Use the toolbar for alignment or press <keybinding:sessions.docs.image.link> to link to a heading or a web address. More provides link actions, Copy image, Edit image description, Set image size and Delete image. Drag a side handle to resize proportionally. Focus a handle and use Left or Right to change width, Shift for larger steps, Home for the minimum and End to fit the text column. Escape cancels a drag or returns to the document. Delete removes the selected image. Image edits support undo and redo. Each local image can be up to 8 MB.'), localize({ bundle: 'ash.docs', key: 'editingToolsHelp' }, 'The bottom toolbar provides Typography, Table, Image, Checklist, Dropdown, More and Ask Ash. Use Tab to reach it and arrow keys to choose an action. Typography independently sets serif or sans fonts for all headings and body text in this document. Changes save with the document and support undo. The selection toolbar has Text style for paragraph and heading levels. More contains lists, code blocks, dividers, dates and page width. More Actions in the top toolbar and the document context menu provide Markdown source and Discuss document. Page width changes only this editor view. Checklist is an insertion action; the selection list menu reports the current list format. Dropdown inserts a labeled choice block; its selection saves with the document and supports undo. Discuss document opens the chat. Ask Ash on the bottom toolbar opens a message box. Enter sends to the document chat. Escape hides the box. Ask Ash in the context menu adds the selection or document to the chat draft. Selecting text opens a formatting toolbar above the selection. The selection toolbar provides underline, text colors, highlight and list indentation. Control or Command+U toggles underline. In list text, Tab and Shift+Tab increase or decrease indentation. Default clears text color; No highlight clears the highlight. Right-click the selection or press Shift+F10 to open its context menu. Use arrow keys to choose an action. Escape closes the menu and returns to the selection. Right-click outside a selection to open the document context menu.'), localize({ bundle: 'ash.docs', key: 'commentsHelp' }, 'Select text and choose Add comment, or press Control or Command+Alt+M, to open the comment input beside the selection. At a comment, this shortcut opens its thread. Select a discussion from Show all comments to open it beside the marked text. Add comment in the list starts a document comment. Tab reaches the reply, edit, delete, resolve and reopen controls. Enter posts a comment; Shift+Enter or Alt+Enter inserts a new line. Escape closes the popup. Unsent replies are retained. Comment changes save with the document and support undo and redo. Read-only documents allow reading comments. The accessible view includes all comment threads.')];
	}
	exportText(format: DocumentTextFormat): string { return (format === 'markdown' ? this.editor.getControl()?.getText() : this.editor.getControl()?.getPlainText()) ?? ''; }
	async exportSource(format: string): Promise<string | Uint8Array> {
		if (format === 'docx' && this.workingCopy instanceof DocsWorkingCopy) return this.workingCopy.serialize(new AbortController().signal);
		return this.exportText('markdown');
	}
	getArtifactFormats() { return getDocsExportFormats(); }
	async exportArtifact(format: string, signal: AbortSignal): Promise<Uint8Array> {
		if (format === 'docx' && this.workingCopy instanceof DocsWorkingCopy) return this.workingCopy.serialize(signal);
		return exportDocsDocument(this.exportText('markdown'), format, this.root.ownerDocument, signal);
	}

	private versionAction(title: string): (() => Promise<void>) | undefined {
		const copy = this.workingCopy;
		if (!copy || this.editor.isReadonly) return undefined;
		const canEdit = () => this.workingCopy === copy && !this.editor.isReadonly;
		if (copy instanceof DocsWorkingCopy) {
			return copy.supportsVersions ? () => this.instantiation.createInstance(DocsVersions).showDocument(title, copy, canEdit) : undefined;
		}
		const home = artifactDraftHome(this.profiles.currentProfile.location, 'docs');
		if (!extUri.isEqualOrParent(copy.resource, home) || !/\.md$/iu.test(copy.resource.path)) return undefined;
		const model = this.models.getModel(copy.resource);
		return model ? () => this.instantiation.invokeFunction(showArtifactVersions, title, markdownVersions(copy, model, canEdit)) : undefined;
	}

	private refreshActions(): void {
		if (!this.docsToolbar) return;
		this.docsToolbar.update();
		this.selectionToolbar?.update();
	}

	private getDocumentMenuActions(): readonly IAction[] {
		const editing = this.editor.getEditingActions();
		const actions = this.editor.getActions().filter(action => !editing.some(edit => edit.id === action.id));
		const copy = this.workingCopy;
		if (copy instanceof DocsWorkingCopy) {
			const action = (id: string, label: string, icon: typeof Lxicon.copyLarge, run: () => Promise<void>): IAction =>
				({ id: 'sessions.docs.' + id, label, tooltip: label, icon, enabled: true, run });
			actions.push(action('preview', this.preview.isOpen ? localize({ bundle: 'ash.docs', key: 'closeLayout' }, 'Close Word preview') : localize({ bundle: 'ash.docs', key: 'previewLayout' }, 'Preview Word layout'), Lxicon.preview, () => this.togglePreview(copy)));
			if (copy.hasExternalChange) {
				actions.push(action('reload', localize({ bundle: 'ash.docs', key: 'docxReload' }, 'Reload from disk'), Lxicon.refresh, async () => {
					if (copy.isDirty && !(await this.dialogs.confirm({ message: localize({ bundle: 'ash.docs', key: 'docxConfirmReload' }, 'Discard unsaved changes and reload this document?') })).confirmed) return;
					if (copy === this.workingCopy) await copy.revert(new AbortController().signal);
				}));
			}
		}
		return actions;
	}
	private updateStatus(): void {
		const copy = this.workingCopy;
		this.status.hidden = !(copy instanceof DocsWorkingCopy) || !copy.savedRevision && !copy.isDirty;
		if (!(copy instanceof DocsWorkingCopy)) return;
		this.status.classList.toggle('conflict', copy.hasExternalChange);
		this.status.textContent = copy.hasExternalChange ? localize({ bundle: 'ash.docs', key: 'docxChanged' }, 'The file changed outside Ash. Reload it or save a separate copy.')
			: copy.isReadonly ? localize({ bundle: 'ash.docs', key: 'docxReadonly' }, 'This Word document is read-only.')
				: copy.isDirty ? localize({ bundle: 'ash.docs', key: 'docxDirty' }, 'Unsaved changes') : localize({ bundle: 'ash.docs', key: 'docxSaved' }, 'Saved locally');
	}

	private async togglePreview(copy: DocsWorkingCopy): Promise<void> {
		if (this.preview.isOpen) { this.preview.close(); return; }
		const version = copy.editVersion;
		const signal = new AbortController().signal;
		const document = await openDocsPreview(await copy.serialize(signal), this.root.ownerDocument, signal);
		if (this.isDisposed || !this.isVisible() || this.workingCopy !== copy || copy.editVersion !== version || this.preview.isOpen) return;
		this.hideMenus();
		this.chatInput.hide();
		this.preview.open(document);
	}

	private hideMenus(): void {
		this.comments?.setReviewing(false);
		this.toolbar?.actions.hideDropdown();
		this.contextMenu?.hide();
		this.selectionToolbar?.close();
	}
	public getExportSource() {
		const input = this.documentInput;
		if (!input) return undefined;
		return docsExportSource(input.label ?? basename(input.resource),
			() => !this.isDisposed && this.documentInput === input && this.isVisible(), format => this.exportFile(format));
	}

	private async exportFile(format: string): Promise<void> {
		const input = this.documentInput;
		if (!input || !this.editor.getControl()) return;
		const source = await this.exportSource(format);
		if (this.isDisposed || this.documentInput !== input) return;
		await this.instantiation.invokeFunction(exportDocsFile, source, input.resource, format, this.root.ownerDocument,
			() => !this.isDisposed && this.documentInput === input);
	}
}
