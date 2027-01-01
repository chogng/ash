import { type MenuId, Action2, type IAction2Options, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService, type IScopedContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ArtifactLinkProperties } from './artifactProperties.js';
import type { IShareSource } from '../../share/browser/share.js';
import type { ArtifactVersionTarget } from './artifactVersionHistory.js';
import { showArtifactVersions } from './artifactVersionDialog.js';
import { h, type IDimension, getActiveElement } from '../../../../base/browser/dom.js';
import type { IAction } from '../../../../base/common/actions.js';
import { MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { extUri } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IEditorPartsService } from '../../../../workbench/browser/parts/editor/editorParts.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { draftExportSource } from './artifactDraftExport.js';
import { type ArtifactEditorToolbarOptions, ArtifactEditorToolbar } from './artifactEditorToolbar.js';
import { assetDocumentId } from '../../assets/browser/assetLibraryService.js';
import type { IAssetPickerTarget } from '../../assets/browser/assetPickerWidget.js';
import { ArtifactAssetMount } from './artifactAssets.js';
import type { ArtifactComments } from './artifactComments.js';
import { IArtifactPinService } from './artifactPinService.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { draftCodec, IArtifactDraftService, type ArtifactDraft } from '../common/artifactDraftService.js';
import './artifactSurface.css';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';

const panes = new WeakMap<Element, ArtifactDraftEditor>();

export interface ArtifactDraftWidget extends IDisposable {
	readonly isDisposed: boolean;
	readonly comments: ArtifactComments;
	readonly domNode: HTMLElement;
	readonly source: ArtifactDraft;
	readonly scope: IContextKeyService;
	readonly shareSource: IShareSource;
	readonly documentActions?: readonly IAction[];
	layout?(width: number): void;
	revealLocation(href: string): boolean;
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
	protected readonly editorToolbarOptions?: ArtifactEditorToolbarOptions;
	public readonly id: string;
	protected abstract createWidget(document: Document, title: string, source: W['source']): W;
	protected abstract versions(store: IArtifactDraftService, source: W['source']): ArtifactVersionTarget;
	private body!: HTMLElement;
	private scope!: IScopedContextKeyService;
	protected artifactEditorToolbar!: ArtifactEditorToolbar;
	private readonly assets = this._register(new MutableDisposable<ArtifactAssetMount>());
	private readonly widget = this._register(new MutableDisposable<W>());
	private readonly titleObserver = this._register(new MutableDisposable());
	private source: W['source'] | undefined;
	public get editorWidget(): W | undefined { return this.widget.value; }
	public getExportSource(widget: W) {
		return draftExportSource(this.instantiation, widget.source, () => this.widget.value === widget && this.isVisible());
	}

	public createLinkProperties(container: HTMLElement, menu: MenuId, label: string, widget: W): ArtifactLinkProperties {
		return this.instantiation.createInstance(ArtifactLinkProperties, container, menu, label, widget.scope, widget);
	}

	public override getTitleControl(): HTMLElement | undefined { return this.artifactEditorToolbar?.domNode; }

	constructor(
		private readonly kind: W['source']['kind'],
		@IInstantiationService protected readonly instantiation: IInstantiationService,
		@IArtifactDraftService private readonly store: IArtifactDraftService,
		@IArtifactPinService private readonly pins: IArtifactPinService,
		@IEditorPartsService private readonly editorParts: IEditorPartsService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) {
		const { editorId } = draftCodec(kind);
		super(editorId, theme, storage);
		this.id = editorId;
	}

	override create(parent: HTMLElement): void {
		this.body = h(parent.ownerDocument, 'div', { className: 'ash-artifact-draft-pane ash-artifact-surface' });
		parent.append(this.body);
		super.create(this.body);
		this.scope = this._register(this.contextKeys.createScoped(this.body));
		this.artifactEditorToolbar = this._register(this.instantiation.createInstance(ArtifactEditorToolbar, parent.ownerDocument, {
			kind: this.kind, toolbarOptions: { ...this.editorToolbarOptions, contextKeyService: this.scope },
			ariaLabel: localize('sessions.artifacts.workspaceActions', 'Workspace actions'),
		}));
		this.createEditorToolbar(this.artifactEditorToolbar.domNode, parent, this.body);
		panes.set(this.body, this);
		panes.set(this.artifactEditorToolbar.domNode, this);
		this._register(toDisposable(() => {
			panes.delete(this.body);
			panes.delete(this.artifactEditorToolbar.domNode);
		}));
		this.artifactEditorToolbar.setTitleActions(() => {
			const source = this.source;
			if (!source) return undefined;
			return {
				title: this.getDocumentTitle(source), identity: { type: source.kind, id: source.id }, documentResource: this.store.resource(source),
				documentActions: this.widget.value?.documentActions,
				showVersions: () => this.showVersions(source),
				getCodeAttachment: () => ({ name: `${this.getDocumentTitle(source)}.${draftCodec(source.kind).exportFormat.extension}`, content: source.exportText() }),
				popOut: async () => {
					const editor = this.group?.editors.find(entry => extUri.isEqual(entry.editor.resource, this.store.resource(source)));
					if (editor) await this.editorParts.openEditorsInNewWindow([editor], 'move');
				},
				delete: async () => {
					await this.store.delete(source);
					this.pins.setPinned({ type: source.kind, id: source.id }, false);
					if (this.source === source) await this.group?.closeEditor({ resource: this.store.resource(source), editorId: this.id });
				},
			};
		}, () => {
			const source = this.source;
			return source ? title => this.store.rename(source, title) : undefined;
		});
	}

	override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		this.clearInput();
		const source = await this.store.forKind(this.kind).resolve(input.resource);
		signal.throwIfAborted();
		if (!source || source.kind !== this.kind) throw new Error(localize({ bundle: 'ash.artifacts', key: 'draftMissing' }, 'The artifact could not be opened.'));
		this.source = source;
		this.body.classList.add(draftCodec(source.kind).paneClass);
		const document = this.body.ownerDocument;
		const title = this.getDocumentTitle(source);
		this.scope.setContext(ArtifactKindContext.key, source.kind);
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
		this.artifactEditorToolbar.setShareSource(widget.shareSource);
		widget.layout?.(this.body.clientWidth - 48);
		this.titleObserver.value = autorun(reader => {
			source.title.read(reader);
			const title = this.getDocumentTitle(source);
			widget.setTitle(title);
			this.artifactEditorToolbar.setTitle(title);
			this.artifactEditorToolbar.refreshTitleActions();
		});
	}

	override clearInput(): void {
		if (this.artifactEditorToolbar) {
			this.artifactEditorToolbar.resetTitleInteraction();
			this.artifactEditorToolbar.scope.setContext(ArtifactKindContext.key, undefined);
			this.artifactEditorToolbar.toolbar.context = undefined;
			this.artifactEditorToolbar.setShareSource(undefined);
		}
		this.titleObserver.clear();
		this.assets.clear();
		this.widget.clear();
		this.source = undefined;
	}
	override setVisible(visible: boolean): void {
		if (!visible) {
			this.artifactEditorToolbar.resetTitleInteraction();
			this.widget.value?.comments.setReviewing(false);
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
	public getAccessibilityHelp(): string {
		const widget = this.widget.value;
		return widget ? [widget.getAccessibilityHelp(), widget.comments.help].join('\n') : '';
	}
	public getAccessibleContent(): string { return this.widget.value?.getAccessibleContent() ?? ''; }

	protected async showVersions(source: W['source']): Promise<void> {
		if (this.source === source) await this.instantiation.invokeFunction(showArtifactVersions, this.getDocumentTitle(source), this.versions(this.store, source));
	}

	private getDocumentTitle(source: ArtifactDraft): string {
		return source.title.get() ?? localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle(source.kind));
	}
}

export type RegisterDraftAction<T> = (desc: IAction2Options, run: (editor: T, accessor: ServicesAccessor, target?: unknown) => unknown) => void;

/** Menus pass their originating split. Keybindings resolve the focused pane at invocation time. */
export function draftActionRegistrar<T extends ArtifactDraftWidget>(matches: (value: unknown) => value is T): RegisterDraftAction<T> {
	return (desc, run) => registerAction2(class extends Action2 {
		constructor() { super(desc); }
		override run(accessor: ServicesAccessor, editor?: unknown, target?: unknown) {
			if (editor === undefined) {
				const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement | null;
				const pane = (focused && ArtifactDraftEditor.getFocused(focused)) ?? accessor.get(IEditorService).activeEditorPane;
				if (pane instanceof ArtifactDraftEditor) editor = pane.editorWidget;
			}
			if (!matches(editor) || editor.isDisposed || !editor.scope.contextMatchesRules(desc.precondition)) return undefined;
			const pane = ArtifactDraftEditor.getFocused(editor.domNode);
			if (!pane?.isVisible() || pane.editorWidget !== editor) return undefined;
			return run(editor, accessor, target);
		}
	});
}
