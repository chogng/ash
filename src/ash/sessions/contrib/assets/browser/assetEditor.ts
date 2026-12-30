import { addDisposableListener, h, stopEvent, type IDimension } from '../../../../base/browser/dom.js';
import { imageDataUrl } from '../../../../base/browser/image.js';
import { Emitter } from '../../../../base/common/event.js';
import type { Icon } from '../../../../base/common/icon.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { getMediaOrTextMime } from '../../../../base/common/mime.js';
import { URI } from '../../../../base/common/uri.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IPdfService } from '../../../../platform/pdf/common/pdfService.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPanes, registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPane, EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { getBuiltinFileIcon } from '../../../../workbench/common/fileIcons.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { libraryAssetEditorId as assetEditorId, libraryAssetScheme as scheme, registerArtifactEditorRestorer } from '../../../common/artifactEditors.js';
import { libraryEditorEntry } from '../../library/browser/library.js';
import { assetFileResource } from './assetFileSystemProvider.js';
import { renderAssetForm } from './assetForm.js';
import { AssetImagePreview } from './assetImagePreview.js';
import { IAssetLibraryService, type SavedAsset, type SavedFile } from './assetLibraryService.js';
import './media/assetEditor.css';

export interface AssetFilePreview {
	readonly layout: 'page' | 'frame';
	/** Return a thumbnail data URL without opening an editor or creating a working copy. */
	render(services: IInstantiationService, file: SavedFile, owner: Document, signal: AbortSignal): Promise<string | undefined>;
}

interface AssetFileHandler {
	readonly icon: Icon;
	readonly preview?: AssetFilePreview;
	matches(file: SavedFile): boolean;
	open?(services: IInstantiationService, file: SavedFile, signal: AbortSignal): Promise<void>;
	beforeRemove?(services: IInstantiationService, file: SavedFile): Promise<void>;
}

// Formats that need conversion are owned by the destination workspace.
const fileHandlers: AssetFileHandler[] = [];
export function registerAssetFileHandler(handler: AssetFileHandler): void {
	fileHandlers.push(handler);
}

function fileHandler(file: SavedFile) {
	return fileHandlers.find(handler => handler.matches(file));
}

export async function removeLibraryAsset(services: IInstantiationService, asset: SavedAsset): Promise<void> {
	if (asset.kind === 'file') await fileHandler(asset)?.beforeRemove?.(services, asset);
	await services.get(IAssetLibraryService).remove(asset.id);
}

export function assetIcon(asset: SavedAsset): Icon {
	return asset.kind === 'file' ? fileHandler(asset)?.icon ?? getBuiltinFileIcon(asset.fileName)
		: asset.kind === 'image' ? Lxicon.image : Lxicon.fileText;
}

function fileContentType(file: SavedFile): string {
	return getMediaOrTextMime(file.fileName) ?? file.blob.type;
}

const pdfPreview: AssetFilePreview = {
	layout: 'page',
	async render(services, file, _owner, signal) {
		if (!file.blob.size || file.blob.size > 64 * 1024 * 1024) return undefined;
		const bytes = new Uint8Array(await file.blob.arrayBuffer());
		signal.throwIfAborted();
		using document = await services.get(IPdfService).open(bytes, signal);
		const page = await (document.pageImage?.(1, 640, signal) ?? document.page(1, 640, signal));
		return imageDataUrl(await document.image(page, signal), 'image/png');
	},
};

export function assetFilePreview(file: SavedFile): AssetFilePreview | undefined {
	return fileHandler(file)?.preview ?? (fileContentType(file) === 'application/pdf' ? pdfPreview : undefined);
}

function previewInput(file: SavedFile): IResourceEditorInput | undefined {
	const resource = assetFileResource(file);
	const contentType = fileContentType(file);
	const input = { resource, contentType, readOnly: true, showBreadcrumbs: false, label: file.title };
	const pane = EditorPanes.getEditorPanesForInput(input).find(candidate => candidate.resourceEditor);
	return pane && { ...input, editorId: pane.id, getIcon: () => getBuiltinFileIcon(resource.path) };
}

export function hasAssetViewer(asset: SavedAsset): boolean {
	return asset.kind === 'image' || asset.kind === 'file' && !!(fileHandler(asset)?.open ?? previewInput(asset));
}

// Only the stable asset URI and ordinary tab metadata go into the editor working set.
class AssetInput implements IResourceEditorInput {
	readonly resource: URI;
	readonly editorId = assetEditorId;
	readonly showBreadcrumbs = false;
	readonly readOnly: boolean;
	private readonly changed = new Emitter<void>();
	readonly onDidChangeLabel = this.changed.event;
	readonly getIcon: () => Icon;
	label: string;

	constructor(asset: SavedAsset, readonly imageIds: readonly string[]) {
		this.resource = URI.from({ scheme, path: '/' + asset.id });
		this.label = asset.title;
		this.readOnly = asset.kind === 'image';
		const icon = assetIcon(asset);
		this.getIcon = () => icon;
	}

	updateLabel(label: string): void {
		if (this.label === label) return;
		this.label = label;
		this.changed.fire();
	}
}

function assetEntry(asset: SavedAsset, imageIds: readonly string[]): IAgentWindowEntry {
	return {
		...libraryEditorEntry, id: 'library.asset.' + asset.id, editorTool: 'artifacts',
		editorInput: (asset.kind === 'file' ? previewInput(asset) : undefined) ?? new AssetInput(asset, imageIds),
	};
}

export async function openLibraryAsset(accessor: ServicesAccessor, asset: SavedAsset, imageIds: readonly string[], signal: AbortSignal = new AbortController().signal): Promise<void> {
	const window = accessor.get(IAgentWindowService);
	if (asset.kind === 'file') {
		const handler = fileHandler(asset);
		if (handler?.open) {
			const notifications = accessor.get(INotificationService);
			try {
				await handler.open(accessor.get(IInstantiationService), asset, signal);
				return;
			} catch (error) {
				if (signal.aborted) return;
				notifications.warn(localize('sessions.assets.openFailed', 'Could not open {0}. The original is available to save.', asset.title));
			}
		}
	}
	await window.openEntry(assetEntry(asset, imageIds));
}

export function registerAssetEditor(): void {
	registerEditorPane({
		id: assetEditorId,
		get name() { return localize('sessions.assets.title', 'Assets'); },
		canOpen: input => input.resource.scheme === scheme && isUUID(input.resource.path.slice(1)) ? EditorPaneMatch.Default : EditorPaneMatch.None,
		create: options => options.instantiationService!.createInstance(AssetEditor),
	});
	registerArtifactEditorRestorer(assetEditorId, async (services, input) => {
		const id = input.resource.path.split('/')[1];
		if (input.resource.scheme !== scheme || !id || !isUUID(id)) return undefined;
		const asset = await services.get(IAssetLibraryService).getAsset(id);
		if (input.resource.path !== '/' + id && (asset?.kind !== 'file' || input.resource.path !== assetFileResource(asset).path)) return undefined;
		return asset && assetEntry(asset, []);
	});
}

class AssetEditor extends EditorPane {
	readonly id = assetEditorId;
	private readonly content = this._register(new DisposableStore());
	private root!: HTMLElement;
	private control: { focus(): void; } | undefined;

	constructor(
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IAssetLibraryService private readonly library: IAssetLibraryService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super(assetEditorId, theme, storage);
	}

	override create(parent: HTMLElement): void {
		super.create(parent);
		this.root = h(parent.ownerDocument, 'section', { className: 'ash-asset-editor', attributes: { role: 'region' } });
		parent.append(this.root);
	}

	override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		this.clearInput();
		const id = input.resource.path.slice(1);
		const asset = await this.library.getAsset(id);
		signal.throwIfAborted();
		if (!asset) throw new Error(localize('sessions.assets.missing', 'This asset is no longer in your library.'));
		const root = this.root;
		root.classList.toggle('image', asset.kind === 'image');
		root.setAttribute('aria-label', asset.title);
		const tab = () => this.group?.inputs.find(item => item.resource.toString() === input.resource.toString());
		const close = () => {
			const current = tab();
			if (current) void this.group?.closeEditor(current);
		};
		this.content.add(this.library.onDidChange(() => {
			void this.library.getAsset(id).then(current => {
				if (signal.aborted || this.isDisposed) return;
				if (!current) { close(); return; }
				root.setAttribute('aria-label', current.title);
				const editor = tab();
				if (editor instanceof AssetInput) editor.updateLabel(current.title);
				if (this.control instanceof AssetImagePreview) this.control.setTitle(current.title);
			}).catch(error => this.notifications.error(String(error)));
		}));
		if (asset.kind === 'image') {
			const imageIds = input instanceof AssetInput ? input.imageIds : [];
			const navigate = async (nextId: string) => {
				const next = await this.library.getAsset(nextId);
				if (!signal.aborted && this.isVisible() && this.group && next?.kind === 'image') {
					await this.instantiation.invokeFunction(openLibraryAsset, next, imageIds, signal);
				}
			};
			const preview = this.content.add(this.instantiation.createInstance(AssetImagePreview, root, asset, imageIds, navigate));
			this.control = preview;
			this.content.add(addDisposableListener(root, 'keydown', event => {
				if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
					stopEvent(event);
					close();
				}
			}));
			await preview.load();
		} else {
			const form = h(root.ownerDocument, 'div', { className: 'ash-asset-form' });
			root.append(form);
			this.control = this.instantiation.invokeFunction(renderAssetForm, this.content, form, asset, close);
		}
	}

	override focus(): void { this.control?.focus(); }
	override layout(_dimension: IDimension): void { }
	override clearInput(): void {
		this.content.clear();
		this.control = undefined;
		this.root.replaceChildren();
	}
}
