import { addDisposableListener, h, stopEvent, type IDimension } from '../../../../base/browser/dom.js';
import { Emitter } from '../../../../base/common/event.js';
import type { Icon } from '../../../../base/common/icon.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { URI } from '../../../../base/common/uri.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPane, EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { libraryAssetEditorId as assetEditorId, registerArtifactEditorRestorer } from '../../../common/artifactEditors.js';
import { libraryActivityContext, showLibraryCommand } from '../../library/common/library.js';
import { renderAssetForm } from './assetForm.js';
import { AssetImagePreview } from './assetImagePreview.js';
import { IAssetLibraryService, type SavedAsset } from './assetLibraryService.js';
import './media/assetEditor.css';

const scheme = 'ash-library-asset';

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
		const icon = asset.kind === 'image' ? Lxicon.image : asset.kind === 'file' ? Lxicon.file : Lxicon.fileText;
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
		id: 'library.asset.' + asset.id, agentWindowMode: 'chat', activityContext: libraryActivityContext,
		content: 'editor', editorTool: 'artifacts', focus: 'editor', restoreCommand: showLibraryCommand,
		editorInput: new AssetInput(asset, imageIds),
	};
}

export function openLibraryAsset(accessor: ServicesAccessor, asset: SavedAsset, imageIds: readonly string[]): Promise<void> {
	return accessor.get(IAgentWindowService).openEntry(assetEntry(asset, imageIds));
}

export function registerAssetEditor(): void {
	registerEditorPane({
		id: assetEditorId,
		get name() { return localize('sessions.assets.title', 'Assets'); },
		canOpen: input => input.resource.scheme === scheme ? EditorPaneMatch.Default : EditorPaneMatch.None,
		create: options => options.instantiationService!.createInstance(AssetEditor),
	});
	registerArtifactEditorRestorer(assetEditorId, async (services, input) => {
		const id = input.resource.path.slice(1);
		if (input.resource.scheme !== scheme || !isUUID(id)) return undefined;
		const asset = await services.get(IAssetLibraryService).getAsset(id);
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
		@IEditorService private readonly editors: IEditorService,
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
					await this.editors.openEditor(new AssetInput(next, imageIds), { pinned: true }, { groupId: this.group.id });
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
