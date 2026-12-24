import type { IEditorExtensionApi } from '../../../common/editor.js';
import type { DocumentEditorConfiguration, DocumentEditorControlsHost, DocumentEditorWidget } from '../../../services/documentEditor/browser/documentEditorProfile.js';
import type { DocumentCodec, DocumentTextFormat } from '../../../services/documentEditor/common/documentCodec.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import type { IResourceEditorInput, IEditorPane } from '../../../common/editor.js';
import { throwIfCancelled } from '../../../../base/common/cancellation.js';
import type { TextModelWorkingCopyReference } from '../../../services/textmodelResolver/common/textModelResourceService.js';
import { assertDefined } from '../../../../base/common/types.js';
import { MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IDimension } from '../../../../base/browser/dom.js';
import type { URI } from '../../../../base/common/uri.js';
import type { DocumentSelection } from '../../../services/documentEditor/common/documentCodec.js';
import type { DocumentNode } from '../../../services/documentEditor/common/documentCodec.js';
import type { DocumentOutline } from '../../../services/documentEditor/common/documentCodec.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IDocumentEditorTextModelService } from '../../../services/documentEditor/common/documentTypes.js';
import type { IWorkingCopy } from '../../../services/workingCopy/common/workingCopy.js';
import { DOCUMENT_EDITOR_ID } from './documentEditorInput.js';
import { h } from '../../../../base/browser/dom.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { localize } from '../../../../nls.js';

/** Workbench-only services that complement one document editor. */
export interface EditorPaneOptions extends Pick<DocumentEditorConfiguration, 'codec' | 'widget' | 'exportText' | 'createEmptyDocument' | 'importBinary' | 'artifactFormats' | 'accessibilityHelp'> {
	readonly codec: DocumentCodec;
	readonly modelCompatibility?: string;
	readonly editorId?: string;
	/** Retiring a capability freezes the view without closing its dirty working copy. */
	readonly providerSignal?: AbortSignal;
	readonly contentType: string;
	readonly onSave?: () => Promise<void | boolean>;
	readonly createEmptyDocument?: () => DocumentNode;
}

/** Workbench pane that hosts one structured document editor. */
export class DocumentEditorPane extends EditorPane implements IEditorPane {
	readonly id: string;

	private readonly modelReference = this._register(new MutableDisposable<TextModelWorkingCopyReference>());
	private inputGeneration = 0;
	private artifactLifetime = new AbortController();
	private readonly options: EditorPaneOptions;
	private editor: DocumentEditorWidget | undefined;
	private container: HTMLDivElement | undefined;
	private dimension: IDimension = { width: 0, height: 0 };

	get workingCopy(): IWorkingCopy | undefined {
		return this.modelReference.value;
	}

	constructor(
		options: EditorPaneOptions,
		@IDocumentEditorTextModelService private readonly modelService: IDocumentEditorTextModelService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
	) {
		super(options.editorId ?? DOCUMENT_EDITOR_ID, themeService, storageService);
		this.id = options.editorId ?? DOCUMENT_EDITOR_ID;
		this.options = options;
		const retire = () => {
			this.artifactLifetime.abort();
			this.editor?.setReadOnly(true);
		};
		options.providerSignal?.addEventListener('abort', retire, { once: true });
		this._register(toDisposable(() => options.providerSignal?.removeEventListener('abort', retire)));
		this._register(toDisposable(() => this.artifactLifetime.abort()));
		this._register(toDisposable(() => {
			this.container?.remove();
			this.container = undefined;
		}));
	}

	public getArtifactFormats(): NonNullable<DocumentEditorConfiguration['artifactFormats']> { return this.options.artifactFormats ?? []; }

	public exportArtifact(format: string, signal: AbortSignal): Promise<Uint8Array> {
		this.options.providerSignal?.throwIfAborted();
		if (!this.editor?.exportArtifact || !this.getArtifactFormats().some(candidate => candidate.id === format)) throw new Error(localize('document.output.unavailable', 'This document provider does not support the selected output.'));
		return this.editor.exportArtifact(format, AbortSignal.any([signal, this.artifactLifetime.signal, ...(this.options.providerSignal ? [this.options.providerSignal] : [])]));
	}

	public exportText(format: DocumentTextFormat): string {
		return this.options.exportText(this.getDocument(), format);
	}

	public getAccessibleContent(): string {
		return this.editor?.getAccessibleContent?.() ?? this.options.codec.toPlainText(this.getDocument());
	}

	public getAccessibilityHelp(): readonly string[] {
		return this.options.accessibilityHelp?.() ?? [];
	}

	public containsAccessibilityFocus(target: HTMLElement): boolean {
		return this.container?.contains(target) ?? false;
	}

	protected getControlsHost(): DocumentEditorControlsHost | undefined { return undefined; }

	/** A conversion populates the already-open untitled working copy without acquiring a second model. */
	public restoreDraft(document: DocumentNode): void {
		const reference = this.requireWorkingCopy();
		if (reference.resource.scheme !== 'untitled') throw new Error('Only an untitled document accepts a converted draft');
		reference.restoreBackup(this.options.codec.serialize(document));
	}

	public override create(parent: HTMLElement): void {
		if (this.container) throw new ReferenceError('Document editor pane has already been created');
		const container = h(parent.ownerDocument, 'div');
		container.className = 'stanza-structured-editor-pane';
		parent.append(container);
		super.create(container);
		this.container = container;
		const controls = this.getControlsHost();
		const editor = this._register(this.instantiation.createInstance(this.options.widget));
		this.editor = editor;
		editor.create(container, controls);
	}

	public override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		this.requireContainer();
		this.options.providerSignal?.throwIfAborted();
		const editor = this.requireEditor();
		const generation = ++this.inputGeneration;
		this.artifactLifetime.abort();
		this.artifactLifetime = new AbortController();
		const reference = await this.modelService.acquire({
			resource: input.resource,
			contentType: this.options.contentType,
			initialText: input.initialText,
			codec: this.options.codec,
			modelCompatibility: this.options.modelCompatibility,
			createEmptyDocument: this.options.createEmptyDocument,
			onSave: this.options.onSave,
		}, signal);
		if (signal.aborted || this.options.providerSignal?.aborted || this.isDisposed || generation !== this.inputGeneration) {
			reference.dispose();
			throwIfCancelled(signal, 'Document editor input loading was cancelled');
			this.options.providerSignal?.throwIfAborted();
			return;
		}
		try {
			editor.setModel(reference.model, input);
		} catch (error) {
			reference.dispose();
			throw error;
		}
		this.modelReference.value = reference;
		editor.layout(this.dimension);
	}

	public override clearInput(): void {
		this.inputGeneration += 1;
		this.artifactLifetime.abort();
		this.requireEditor().clearInput();
		this.modelReference.clear();
	}

	public override layout(dimension: IDimension): void {
		this.dimension = { width: Math.max(0, dimension.width), height: Math.max(0, dimension.height) };
		this.requireEditor().layout(this.dimension);
	}

	public override setVisible(visible: boolean): void {
		// Capture selection before hiding removes focus; restore only after layout becomes visible.
		if (!visible) this.editor?.setVisible?.(false);
		super.setVisible(visible);
		if (visible) this.editor?.setVisible?.(true);
	}

	public override focus(): void {
		this.requireEditor().focus();
	}

	getExtensionApi(id: string): IEditorExtensionApi | undefined {
		const api = this.editor?.getExtensionApi?.(id);
		if (!api || this.isDisposed || this.options.providerSignal?.aborted) return undefined;
		const lifetime = this.artifactLifetime.signal;
		return {
			version: api.version, readOnly: api.readOnly, invoke: async (payload, signal) => {
				const request = AbortSignal.any([signal, lifetime, ...(this.options.providerSignal ? [this.options.providerSignal] : [])]);
				request.throwIfAborted();
				return api.invoke(payload, request);
			}
		};
	}

	async save(): Promise<void> {
		await this.requireWorkingCopy().save(new AbortController().signal);
	}

	async saveAs(resource: URI): Promise<void> {
		await this.requireWorkingCopy().saveAs(resource, new AbortController().signal);
	}

	async revert(): Promise<void> {
		await this.requireWorkingCopy().revert(new AbortController().signal);
	}

	get isDirty(): boolean {
		return this.modelReference.value?.isDirty ?? false;
	}

	get hasExternalChange(): boolean {
		return this.modelReference.value?.hasExternalChange ?? false;
	}

	getDocument(): DocumentNode {
		return this.requireEditor().getDocument();
	}

	/** Returns the current structured-document selection of the hosted editor. */
	getDocumentSelection(): DocumentSelection | undefined {
		return this.requireEditor().getDocumentSelection();
	}

	getOutline(): DocumentOutline {
		return this.requireEditor().getOutline();
	}

	private requireWorkingCopy(): TextModelWorkingCopyReference {
		const reference = this.modelReference.value;
		assertDefined(reference, new ReferenceError('Document editor pane has no active working copy'));
		return reference;
	}

	private requireContainer(): HTMLDivElement {
		assertDefined(this.container, new ReferenceError('Document editor pane has not been created'));
		return this.container;
	}

	private requireEditor(): DocumentEditorWidget {
		const editor = this.editor;
		assertDefined(editor, new ReferenceError('Document editor pane has not been created'));
		return editor;
	}
}
