import { getActiveElement, getWindow, isHTMLElement } from '../../base/browser/dom.js';
import { onWillUnregisterWindow } from '../../base/browser/window.js';
import { ContextView } from '../../base/browser/ui/contextview/contextview.js';
import { DisposableMap, DisposableStore, toDisposable } from '../../base/common/lifecycle.js';
import { Schemas } from '../../base/common/network.js';
import { basename } from '../../base/common/resources.js';
import { localize } from '../../nls.js';
import { IFileService } from '../../platform/files/common/files.js';
import { IEditorPartsService } from '../../workbench/browser/parts/editor/editorParts.js';
import { IInstantiationService, refineServiceDecorator } from '../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../platform/notification/common/notification.js';
import { isResourceDiffEditorInput, type IEditorPane, type IResourceEditorInput } from '../../workbench/common/editor.js';
import { ImagePreviewPopup } from '../../workbench/contrib/mediaPreview/browser/imagePreviewPopup.js';
import { getImageResourceMime, IMAGE_PREVIEW_EDITOR_ID, isGitLfsPointer } from '../../workbench/contrib/mediaPreview/common/mediaPreview.js';
import { EditorService } from '../../workbench/services/editor/browser/editorService.js';
import type { EditorOpenOptions, EditorOpenTarget } from '../../workbench/services/editor/common/editorService.js';
import { isArtifactEditorInput } from '../common/artifactEditors.js';
import type { EditorParts } from './parts/editorParts.js';

const ISessionsEditorParts = refineServiceDecorator<IEditorPartsService, EditorParts>(IEditorPartsService);

/** Agent Window resource navigation uses the shared popup for ordinary images. */
export class SessionsEditorService extends EditorService {
	private readonly previews = this._register(new DisposableMap<Document, DisposableStore>());

	constructor(
		@ISessionsEditorParts private readonly parts: EditorParts,
		@IFileService private readonly files: IFileService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super(parts);
		this._register(onWillUnregisterWindow(({ window }) => this.previews.deleteAndDispose(window.document)));
	}

	override async openEditor(input: IResourceEditorInput, options?: EditorOpenOptions, target?: EditorOpenTarget): Promise<IEditorPane | undefined> {
		const document = this.parts.getPartForTarget(target, options?.modal?.windowId)?.domNode.ownerDocument;
		if (!document || this.isDisposed) return;
		if (options?.onlyWhenEmpty && (this.previews.has(document) || this.visibleEditors.length > 0)) return;
		if (!isArtifactEditorInput(input) && !options?.inactive && !isResourceDiffEditorInput(input)
			&& input.resource.scheme !== Schemas.untitled && input.initialText === undefined
			&& (!input.editorId || input.editorId === IMAGE_PREVIEW_EDITOR_ID)
			&& (!options?.preferredEditorId || options.preferredEditorId === IMAGE_PREVIEW_EDITOR_ID)) {
			const mimeType = getImageResourceMime(input);
			if (mimeType) {
				await this.openImage(input, mimeType, options, document);
				return;
			}
		}
		if (!options?.inactive && !options?.preserveFocus) this.previews.deleteAndDispose(document);
		return super.openEditor(input, options, target);
	}

	private async openImage(input: IResourceEditorInput, mimeType: string, options: EditorOpenOptions | undefined, document: Document): Promise<void> {
		const lifetime = this.previews.set(document, new DisposableStore());
		const window = getWindow(document);
		const trigger = getActiveElement(document);
		const revision = ContextView.getPopupRevision(document);
		const close = () => {
			if (this.previews.get(document) === lifetime) this.previews.deleteAndDispose(document);
		};
		try {
			const bytes = input.initialBytes ?? (await this.files.readFileBytes(input.resource)).bytes;
			if (lifetime.isDisposed || window.closed || ContextView.getPopupRevision(document) !== revision) { close(); return; }
			if (isGitLfsPointer(input.resource, bytes)) {
				throw new Error(localize('mediaPreview.gitLfsPointer', 'This Git revision contains a Git LFS pointer instead of media content. Open it as text to inspect the pointer.'));
			}
			const name = input.label ?? basename(input.resource);
			const blob = new Blob([new Uint8Array(bytes)], { type: mimeType });
			const url = window.URL.createObjectURL(blob);
			lifetime.add(toDisposable(() => window.URL.revokeObjectURL(url)));
			const anchor = isHTMLElement(trigger) && trigger !== document.body && trigger.isConnected && trigger.ownerDocument === document
				? trigger : { left: window.innerWidth / 2, top: window.innerHeight / 2, width: 0, height: 0, targetWindow: window };
			const popup = this.instantiation.createInstance(ImagePreviewPopup, { name, url, blob, identity: input.resource.toString() }, anchor, lifetime, undefined, close);
			if (!popup.show()) close();
		} catch (error) {
			if (lifetime.isDisposed) return;
			close();
			if (options?.ignoreError) throw error;
			this.notifications.error(localize('media.image.loadFailed', 'Could not load image: {0}', error instanceof Error ? error.message : String(error)));
		}
	}
}
