import type { ArtifactVersionTarget } from './artifactVersionHistory.js';
import { ArtifactVersionController } from './artifactVersionController.js';
import { h, type IDimension } from '../../../../base/browser/dom.js';
import { Action } from '../../../../base/common/actions.js';
import { MutableDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { extUri } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IEditorPartsService } from '../../../../workbench/browser/parts/editor/editorParts.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import type { IArtifactWorkspace } from './artifactWorkspaceRegistry.js';
import { assetDocumentId } from '../../assets/browser/assetLibraryService.js';
import type { IAssetPickerTarget } from '../../assets/browser/assetPickerWidget.js';
import { ArtifactAssetMount } from './artifactAssets.js';
import { ArtifactEditorToolbar } from './artifactEditorToolbar.js';
import { ArtifactTitleActions } from './artifactTitleActions.js';
import { IArtifactPinService } from './artifactPinService.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { draftCodec, IArtifactDraftService, type ArtifactDraft } from '../common/artifactDraftService.js';
import './widget/artifactSurface.css';

const panes = new WeakMap<Element, ArtifactDraftEditor>();

export interface ArtifactDraftWidget extends IDisposable {
	readonly domNode: HTMLElement;
	readonly source: ArtifactDraft;
	layout?(width: number): void;
	canInsertAssetText(): boolean;
	insertAssetText(text: string): void;
	hideMenus(): void;
	setTitle(title: string): void;
	focus(): void;
	getAccessibilityHelp(): string;
	getAccessibleContent(): string;
}

/** Opens a registered draft through the normal editor lifecycle. */
export abstract class ArtifactDraftEditor<W extends ArtifactDraftWidget = ArtifactDraftWidget> extends EditorPane {
	protected readonly editorToolbarOptions?: IArtifactWorkspace['editorToolbarOptions'];
	protected abstract readonly kind: ArtifactDraft['kind'];
	protected abstract readonly exportFormat: { readonly name: string; readonly label: string; readonly extension: string; };
	protected abstract createWidget(document: Document, title: string, source: ArtifactDraft): W;
	protected abstract versions(source: ArtifactDraft): ArtifactVersionTarget;
	private body!: HTMLElement;
	protected artifactEditorToolbar!: ArtifactEditorToolbar;
	private readonly assets = this._register(new MutableDisposable<ArtifactAssetMount>());
	private readonly widget = this._register(new MutableDisposable<W>());
	private readonly titleObserver = this._register(new MutableDisposable());
	private source: ArtifactDraft | undefined;
	public get editorWidget(): W | undefined { return this.widget.value; }
	public override getTitleControl(): HTMLElement | undefined { return this.artifactEditorToolbar?.domNode; }

	constructor(
		public readonly id: string,
		@IInstantiationService protected readonly instantiation: IInstantiationService,
		@IArtifactDraftService protected readonly store: IArtifactDraftService,
		@IFileDialogService private readonly dialogs: IFileDialogService,
		@IFileService private readonly files: IFileService,
		@INotificationService private readonly notifications: INotificationService,
		@IArtifactPinService private readonly pins: IArtifactPinService,
		@IEditorPartsService private readonly editorParts: IEditorPartsService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) { super(id, theme, storage); }

	override create(parent: HTMLElement): void {
		this.body = h(parent.ownerDocument, 'div', { className: 'ash-artifact-draft-pane ash-artifact-surface' });
		parent.append(this.body);
		super.create(this.body);
		this.artifactEditorToolbar = this._register(this.instantiation.createInstance(ArtifactEditorToolbar, parent.ownerDocument, {
			kind: this.kind, toolbarOptions: this.editorToolbarOptions, ariaLabel: localize('sessions.artifacts.workspaceActions', 'Workspace actions'),
		}));
		this.createEditorToolbar(this.artifactEditorToolbar.domNode, parent, this.body);
		panes.set(this.body, this);
		panes.set(this.artifactEditorToolbar.domNode, this);
		const titleActions = this.instantiation.createInstance(ArtifactTitleActions);
		const exportDraft = this._register(new Action(this.id + '.export',
			this.exportFormat.label, '', true, () => this.exportDraft()));
		this._register(titleActions.onDidChangeHandoffAvailability(() => {
			this.artifactEditorToolbar.closeTitleMenu();
			this.artifactEditorToolbar.refreshTitleActions();
		}));
		this.artifactEditorToolbar.setTitleActions(() => {
			const source = this.source;
			if (!source) return [];
			return titleActions.getActions({
				title: this.getDocumentTitle(source), identity: { type: source.kind, id: source.id },
				exportActions: [exportDraft],
				showVersions: () => this.instantiation.createInstance(ArtifactVersionController).show(this.getDocumentTitle(source), this.versions(source)),
				getCodeAttachment: () => ({ name: `${this.getDocumentTitle(source)}.${this.exportFormat.extension}`, content: source.exportText() }),
				rename: () => this.artifactEditorToolbar.beginRename(),
				popOut: async () => {
					const editor = this.group?.editors.find(editor => extUri.isEqual(editor.input.resource, this.store.resource(source)));
					if (editor) await this.editorParts.openEditorsInNewWindow([editor], 'move');
				},
				delete: async () => {
					await this.store.delete(source);
					this.pins.setPinned({ type: source.kind, id: source.id }, false);
					if (this.source === source) await this.group?.closeEditor({ resource: this.store.resource(source), editorId: this.id });
				},
			});
		}, () => {
			const source = this.source;
			return source ? title => this.store.rename(source, title) : undefined;
		});
	}

	override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		this.clearInput();
		const catalog = this.store.forKind(this.kind);
		await catalog.ready;
		signal.throwIfAborted();
		const source = [...catalog.drafts.get().values()].find(draft => extUri.isEqual(this.store.resource(draft), input.resource));
		if (!source) throw new Error(localize({ bundle: 'ash.artifacts', key: 'draftMissing' }, 'The artifact could not be opened.'));
		this.source = source;
		this.body.classList.add(draftCodec(source.kind).paneClass);
		const document = this.body.ownerDocument;
		const title = this.getDocumentTitle(source);
		const widget = this.widget.value = this.createWidget(document, title, source);
		this.body.append(widget.domNode);
		this.assets.value = this.instantiation.createInstance(ArtifactAssetMount, widget, this.body, {
			documentId: assetDocumentId(input.resource),
			supportsImages: false,
			canInsert: () => widget.canInsertAssetText(),
			insert: asset => { if (asset.kind === 'text') widget.insertAssetText(asset.text); },
			focus: () => widget.focus(),
			layout: () => widget.layout?.(widget.domNode.clientWidth - 48),
		} satisfies IAssetPickerTarget);
		this.artifactEditorToolbar.toolbar.context = widget;
		this.artifactEditorToolbar.scope.setContext(ArtifactKindContext.key, source.kind);
		widget.layout?.(this.body.clientWidth - 48);
		this.titleObserver.value = autorun(reader => {
			source.title.read(reader);
			const title = this.getDocumentTitle(source);
			widget.setTitle(title);
			this.artifactEditorToolbar.setTitle(title, source.kind);
			this.artifactEditorToolbar.refreshTitleActions();
		});
	}

	override clearInput(): void {
		if (this.artifactEditorToolbar) {
			this.artifactEditorToolbar.resetTitleInteraction();
			this.artifactEditorToolbar.scope.setContext(ArtifactKindContext.key, undefined);
			this.artifactEditorToolbar.toolbar.context = undefined;
		}
		this.titleObserver.clear();
		this.assets.clear();
		this.widget.clear();
		this.source = undefined;
	}
	override setVisible(visible: boolean): void {
		if (!visible) {
			this.artifactEditorToolbar.resetTitleInteraction();
			this.widget.value?.hideMenus();
		}
		this.assets.value?.setActive(visible);
		super.setVisible(visible);
	}
	override layout(dimension: IDimension): void {
		this.body.style.width = `${dimension.width}px`;
		this.body.style.height = `${dimension.height}px`;
		const widget = this.widget.value;
		widget?.layout?.((widget.domNode.clientWidth || dimension.width) - 48);
	}
	override focus(): void { this.widget.value?.focus(); }
	public static getFocused(element: HTMLElement): ArtifactDraftEditor | undefined {
		const root = element.closest('.ash-artifact-draft-pane, .ash-artifact-editor-header');
		return root ? panes.get(root) : undefined;
	}
	public getAccessibilityHelp(): string { return this.widget.value?.getAccessibilityHelp() ?? ''; }
	public getAccessibleContent(): string { return this.widget.value?.getAccessibleContent() ?? ''; }

	private getDocumentTitle(source: ArtifactDraft): string {
		return source.title.get() ?? localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle(source.kind));
	}
	private async exportDraft(): Promise<void> {
		const source = this.source;
		if (!source) return;
		try {
			const resource = await this.dialogs.showSaveDialog({
				title: this.exportFormat.label,
				filters: [{ name: this.exportFormat.name, extensions: [this.exportFormat.extension] }],
			});
			if (!resource || this.isDisposed) return;
			if (extUri.isEqual(resource, this.store.resource(source))) {
				throw new Error(localize('document.output.sourceTarget', 'Choose a separate output file to preserve the open document.'));
			}
			await this.files.writeFile({ resource, content: source.exportText() });
		} catch (error) { this.notifications.error(error instanceof Error ? error : String(error)); }
	}
}
