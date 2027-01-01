import '../../artifact/browser/artifactSurface.css';
import { h, type IDimension } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { extUri } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { parseArtifactKey } from '../../../../platform/artifactIntegrations/common/artifactLink.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { IEditorPartsService } from '../../../../workbench/browser/parts/editor/editorParts.js';
import type { IEditorPane, IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ArtifactAssetMount } from '../../artifact/browser/artifactAssets.js';
import { ArtifactEditorToolbar } from '../../artifact/browser/artifactEditorToolbar.js';
import type { ArtifactExportSource } from '../../artifact/browser/artifactExport.js';
import { ArtifactExportSection } from '../../artifact/browser/artifactExportSection.js';
import { IArtifactPinService } from '../../artifact/browser/artifactPinService.js';
import { ArtifactPropertiesViewPane } from '../../artifact/browser/artifactProperties.js';
import { withArtifactSource } from '../../artifact/browser/artifactSource.js';
import { showArtifactVersions } from '../../artifact/browser/artifactVersionDialog.js';
import type { IAssetPickerTarget } from '../../assets/browser/assetPickerWidget.js';
import { canvasDocumentResource, CanvasWorkspaceId, parseCanvasResource } from '../../canvas/common/canvasKinds.js';
import { canvasVersions } from '../../canvasEditor/browser/controller/canvasFileActions.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/workingCopy/canvasWorkingCopy.js';
import { ICanvasWorkingCopyService } from '../../canvasEditor/browser/workingCopy/canvasWorkingCopyService.js';
import { MotionEditor } from './motionEditor.js';
import { motionExports } from './motionExport.js';

export const MOTION_EDITOR_ID = 'sessions.editor.motion';

export function isMotionResource(resource: URI): boolean {
	const target = parseCanvasResource(resource);
	if (!target) return false;
	return 'kind' in target ? target.kind === 'motion' : target.mode === CanvasWorkspaceId.Motion;
}

const panes = new WeakMap<Element, MotionEditorPane>();

/** Standalone editor pane for Motion films, independent of CanvasWorkspace and CanvasEditorWidget. */
export class MotionEditorPane extends EditorPane {
	readonly id = MOTION_EDITOR_ID;
	private readonly inputResources = this._register(new MutableDisposable<DisposableStore>());
	private readonly inputChanged = this._register(new Emitter<void>());
	readonly onDidChangeInput = this.inputChanged.event;
	private header!: HTMLElement;
	private root: HTMLElement | undefined;
	private toolbar: ArtifactEditorToolbar | undefined;
	private assets: ArtifactAssetMount | undefined;
	private editor: MotionEditor | undefined;
	private document: CanvasWorkingCopy | undefined;
	private announced = false;

	get activeEditor(): MotionEditor | undefined { return this.editor; }
	get activeDocument(): CanvasWorkingCopy | undefined { return this.document; }

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ICanvasWorkingCopyService private readonly copies: ICanvasWorkingCopyService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IArtifactPinService private readonly pins: IArtifactPinService,
		@IEditorPartsService private readonly editorParts: IEditorPartsService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
	) {
		super(MOTION_EDITOR_ID, themeService, storageService);
	}

	override create(parent: HTMLElement): void {
		super.create(parent);
		this.header = h(parent.ownerDocument, 'header');
		this.createEditorToolbar(this.header, parent);
	}

	override getTitleControl(): HTMLElement | undefined { return this.toolbar?.domNode; }

	override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		this.clearInput();
		const resources = this.inputResources.value = new DisposableStore();
		try {
			const reference = await this.copies.acquire(input.resource, signal);
			if (resources.isDisposed) {
				reference?.dispose();
				return;
			}
			if (reference) resources.add(reference);
			signal.throwIfAborted();
			if (!reference || reference.object.kind !== 'motion') {
				throw new Error(localize('sessions.artifacts.linkUnavailable', 'This artifact is unavailable.'));
			}
			const document = this.document = reference.object;
			const ownerDocument = this.header.ownerDocument;
			const root = this.root = h(ownerDocument, 'section', {
				className: 'ash-motion-workspace',
				attributes: { 'data-artifact-mode': 'motion', role: 'region', 'aria-label': document.editorLabel },
			});
			const content = h(ownerDocument, 'div', { className: 'ash-motion-workspace-content' });
			root.append(content);
			resources.add(toDisposable(() => root.remove()));

			const scope = resources.add(this.contextKeys.createScoped(root));
			ArtifactKindContext.bindTo(scope).set('motion');
			scope.createKey('sessionsMotionFocused', true);
			const headerScope = resources.add(this.contextKeys.createScoped(this.header));
			headerScope.createKey('sessionsMotionFocused', true);

			const scopedInstantiation = resources.add(this.instantiation.createChild(new ServiceCollection([IContextKeyService, scope])));
			const editor = this.editor = resources.add(scopedInstantiation.createInstance(MotionEditor, ownerDocument, document));
			content.append(editor.domNode);

			const toolbar = this.toolbar = resources.add(scopedInstantiation.createInstance(ArtifactEditorToolbar, ownerDocument, {
				ariaLabel: localize('sessions.artifacts.workspaceActions', 'Workspace actions'),
				workspace: editor, kind: 'motion', container: this.header, toolbarOptions: { contextKeyService: scope },
			}));
			const identity = document.workspaceKey ? parseArtifactKey(document.workspaceKey) : undefined;
			const editable = () => !!document.artifactKind && !document.isBusy;
			toolbar.setTitleActions(() => ({
				title: document.name, identity,
				documentResource: canvasDocumentResource(document.resource, document.model.value.documentId),
				showVersions: document.artifactKind ? async () => {
					await document.loadAllPages();
					await this.instantiation.invokeFunction(showArtifactVersions, document.name, canvasVersions(document));
				} : undefined,
				getCodeAttachment: async () => {
					await document.loadAllPages();
					await document.loadVideoSources();
					return { name: `${document.name}.ash.json`, content: document.backup() };
				},
				popOut: async () => {
					const entry = this.group?.editors.find(item => extUri.isEqual(item.editor.resource, document.resource));
					if (entry) await this.editorParts.openEditorsInNewWindow([entry], 'move');
				},
				delete: editable() ? async () => {
					root.inert = true;
					try { await this.copies.deleteArtifactDocument(document); }
					catch (error) {
						root.inert = false;
						throw error;
					}
					if (identity) this.pins.setPinned(identity, false);
					if (!resources.isDisposed) {
						this.document = undefined;
						await this.group?.closeEditor(input, { skipConfirmation: true });
					}
				} : undefined,
			}), () => editable() ? title => document.rename(title) : undefined);

			const updateTitle = () => {
				toolbar.setTitle(document.editorLabel);
				root.setAttribute('aria-label', document.editorLabel);
			};
			resources.add(Event.any(document.onDidChangeLabel, document.onDidChangeContent)(updateTitle));
			updateTitle();

			const assets = this.assets = resources.add(scopedInstantiation.createInstance(ArtifactAssetMount, editor, content, {
				get documentId() { return document.model.value.documentId; },
				supportsImages: true,
				dropTarget: editor.domNode,
				canInsert: event => editor.canInsertAsset(event),
				insert: (asset, event) => editor.insertAsset(asset, event),
				focus: () => editor.focus(),
				layout: () => editor.comments.layout(),
			} satisfies IAssetPickerTarget));
			let documentId = document.model.value.documentId;
			resources.add(document.model.onDidChange(() => {
				if (documentId === document.model.value.documentId) return;
				documentId = document.model.value.documentId;
				assets.restorePinnedCollection();
			}));

			panes.set(root, this);
			panes.set(this.header, this);
			resources.add(toDisposable(() => {
				panes.delete(root);
				panes.delete(this.header);
			}));

			this.getContainer()!.append(root);
			assets.setActive(this.isVisible());
			editor.setVisible(this.isVisible());
			this.inputChanged.fire();
		} catch (error) {
			if (!resources.isDisposed) this.clearInput();
			throw error;
		}
	}

	async confirmClose(): Promise<boolean> { return !await this.document?.confirmDiscard(); }

	override clearInput(): void {
		this.toolbar?.resetTitleInteraction();
		this.inputResources.clear();
		this.toolbar = undefined;
		this.root = undefined;
		this.assets = undefined;
		this.editor = undefined;
		this.document = undefined;
		this.announced = false;
		this.inputChanged.fire();
	}

	override setVisible(visible: boolean): void {
		super.setVisible(visible);
		if (visible && !this.announced && this.document) {
			this.announced = true;
			status(localize('sessions.artifacts.entered', '{0} workspace', this.document.editorLabel));
		}
		if (!visible) this.toolbar?.resetTitleInteraction();
		this.assets?.setActive(visible);
		this.editor?.setVisible(visible);
	}

	override layout(dimension: IDimension): void {
		if (this.root) {
			this.root.style.width = `${dimension.width}px`;
			this.root.style.height = `${dimension.height}px`;
		}
		this.editor?.comments.layout();
	}

	override focus(): void { this.editor?.focus(); }

	getExportSource(): ArtifactExportSource | undefined {
		const doc = this.document;
		const editor = this.editor;
		if (!doc || !editor) return undefined;
		const id = doc.model.value.documentId;
		return {
			title: doc.name,
			formats: withArtifactSource(motionExports(doc, editor), {
				kind: 'motion',
				get enabled() { return !doc.isFileBusy; },
				save: title => doc.exportSource(title),
			}),
			isCurrent: () => this.document === doc && this.editor === editor && this.isVisible() && !doc.isDisposed && doc.model.value.documentId === id && doc.model.value.shapes.length > 0,
		};
	}

	getAccessibilityHelp(): string {
		const editorHelp = this.editor?.getAccessibilityHelp();
		return [
			localize('sessions.artifacts.help', 'Press Enter on the Artifact menu in the editor toolbar to open the available actions. Use Up and Down to move through the menu and Escape to return to the menu button. If Rename is available, choose it to edit the artifact name. Press Enter to save or Escape to cancel. In an artifact editor, the window title bar contains the open tabs, Add Tab, Maximize editor, Restore split view and Toggle Side Panel. Add Tab lists the available artifact types. Open Properties to choose a format and export the artifact. Toggle Side Panel hides the editor and returns focus to the chat. Use it again to restore the same tabs. The properties button opens the properties panel for the current artifact. Your library returns to the catalog and retains each workspace. The window title bar Back and Forward buttons revisit pages and restore the selected artifact workspace. In Chat, New Document creates a Word document (.docx). In Code, open a Markdown file to edit its source or use Arkdown. All editable artifacts save automatically. Export creates a separate copy. Preview supports Left and Right to change slides and Escape to return.'),
			editorHelp,
		].filter(Boolean).join('\n\n');
	}

	getAccessibleContent(): string {
		return this.editor?.getAccessibleContent() ?? '';
	}

	static getFocused(element: HTMLElement): MotionEditorPane | undefined {
		const root = element.closest('.ash-motion-workspace, .ash-artifact-editor-header');
		return root ? panes.get(root) : undefined;
	}
}

export class MotionPropertiesViewPane extends ArtifactPropertiesViewPane {
	static readonly properties = {
		kind: 'motion',
		title: 'Motion properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.motion.properties' },
	} as const;

	getPropertiesHelp(): string {
		return localize('sessions.motion.propertiesHelp', 'Choose an export format for the whole film, the current scene or the current frame, then activate Export.');
	}

	protected override renderProperties(pane: IEditorPane, store: DisposableStore): void {
		if (!(pane instanceof MotionEditorPane)) return;
		const section = store.add(new ArtifactExportSection(this.contentElement.ownerDocument));
		this.contentElement.append(section.element);
		const documentStore = store.add(new DisposableStore());
		let version: string | undefined;
		const bind = () => {
			documentStore.clear();
			version = undefined;
			const doc = pane.activeDocument;
			const update = () => {
				const source = pane.getExportSource();
				if (!source) {
					section.element.hidden = true;
					return;
				}
				if (doc && version === doc.model.version) {
					section.refresh();
					return;
				}
				version = doc?.model.version;
				section.update(source);
			};
			if (doc) {
				documentStore.add(doc.model.onDidChange(update));
				documentStore.add(doc.onDidChange(update));
			}
			update();
		};
		store.add(pane.onDidChangeInput(bind));
		bind();
	}
}
