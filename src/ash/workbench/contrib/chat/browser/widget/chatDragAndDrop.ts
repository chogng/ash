import { IChatUserImageAttachmentService, getAddedImageIds } from '../attachments/chatUserImageAttachments.js';
import { addDisposableListener, h, stopEvent } from '../../../../../base/browser/dom.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { containsDragType, DataTransfers } from '../../../../../base/browser/dnd.js';
import { UriList } from '../../../../../base/common/dataTransfer.js';
import { Mimes } from '../../../../../base/common/mime.js';
import { URI } from '../../../../../base/common/uri.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { Schemas } from '../../../../../base/common/network.js';
import { isDefined } from '../../../../../base/common/types.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { CodeDataTransfers, extractEditorsDropData, getPathForFile, LocalSelectionTransfer } from '../../../../../platform/dnd/browser/dnd.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { extractSelection, withSelection } from '../../../../../platform/opener/common/opener.js';
import { DraggedEditorIdentifier, editorTabPointerDrag } from '../../../../browser/parts/editor/editorTabDragAndDrop.js';
import type { IResourceEditorInput } from '../../../../common/editor.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import type { ChatContextAttachment } from '../../../../services/chat/common/chatContextService.js';
import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { createChatReferenceVariableEntry, markLocalAttachment } from '../../common/attachments/chatVariableEntries.js';
import { getChatTransferFiles, IChatAttachmentResolveService, type ChatFileSource } from '../attachments/chatAttachmentResolveService.js';
import type { IChatInputPart } from './input/chatInputPart.js';
import type { ChatInputState } from './input/chatInput.js';
import type { PointerDragEvent } from '../../../../../base/browser/ui/dnd/pointerDnd.js';
import { getDraggedChatResource, sessionPointerDrag } from '../../../sessions/browser/dnd.js';
import { resolveChatReferenceDrop } from './chatReferenceDrop.js';

/** Receives source resources; preparation, captured content and undo belong to the original composer. */
export class ChatDragAndDrop extends Disposable {
	constructor(
		private readonly target: IChatInputPart,
		private readonly getConversation: () => ChatInputState['conversation'],
		private readonly prepareFiles: (files: readonly ChatFileSource[], signal: AbortSignal) => Promise<readonly ChatContextAttachment[]>,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IChatUserImageAttachmentService private readonly userImages: IChatUserImageAttachmentService,
		@IChatAttachmentResolveService private readonly resolver: IChatAttachmentResolveService,
		@INotificationService private readonly notifications: INotificationService,
		@IChatSessionNavigationService private readonly navigation: IChatSessionNavigationService,
	) {
		super();
	}

	public addOverlay(target: HTMLElement, overlayContainer: HTMLElement, canDropFilesOnly?: () => boolean): void {
		const resources = this._register(new DisposableStore());
		const overlay = h(target.ownerDocument, 'div');
		overlay.className = 'ash-chat-drop-overlay';
		overlay.textContent = canDropFilesOnly ? localize('chat.attach.dropFiles', 'Drop files to attach') : localize('chat.attach.drop', 'Drop files, folders or references to attach');
		overlay.hidden = true;
		overlayContainer.append(overlay);
		resources.add(toDisposable(() => overlay.remove()));
		if (!canDropFilesOnly) {
			resources.add(sessionPointerDrag.registerTarget(target, {
				onDragOver: event => {
					overlay.hidden = !this.getChatReference(event);
					return !overlay.hidden && { elements: [], position: 'over', effect: 'copy' };
				},
				onDragLeave: () => { overlay.hidden = true; },
				onDrop: event => this.attachChatReference(event),
			}));
			resources.add(editorTabPointerDrag.registerTarget(target, {
				onDragOver: () => {
					overlay.hidden = !this.localEditors()?.length;
					return !overlay.hidden;
				},
				onDragLeave: () => { overlay.hidden = true; },
				onDrop: () => {
					const editors = this.localEditors();
					if (editors) this.attachResources(editors, []);
				},
			}));
		}
		resources.add(addDisposableListener(target, 'dragover', event => {
			const canDrop = canDropFilesOnly ? canDropFilesOnly() && containsDragType(event, DataTransfers.FILES)
				: !!this.getChatReference(event) || this.hasResourceTransfer(event);
			if (!canDrop) {
				overlay.hidden = true;
				return;
			}
			stopEvent(event);
			if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
			overlay.hidden = false;
		}));
		resources.add(addDisposableListener(target, 'dragleave', event => {
			if (!target.contains(event.relatedTarget as Node | null)) {
				overlay.hidden = true;
			}
		}));
		resources.add(addDisposableListener(target.ownerDocument, 'dragend', () => { overlay.hidden = true; }, true));
		resources.add(addDisposableListener(target, 'drop', event => {
			overlay.hidden = true;
			if (!event.dataTransfer) return;
			if (canDropFilesOnly) {
				const files = [...event.dataTransfer.files];
				if (files.length && canDropFilesOnly()) {
					stopEvent(event);
					void this.target.attachFiles(files);
				}
				return;
			}
			if (this.attachChatReference(event)) {
				stopEvent(event);
				return;
			}
			if (!this.hasResourceTransfer(event)) return;
			// The transfer is only readable during the drop event.
			try {
				const { editors, files } = this.readResourceDrop(event);
				if (!files.length && !editors.length) return;
				stopEvent(event);
				this.attachResources(editors, files);
			} catch (error) {
				stopEvent(event);
				this.reportError(error);
			}
		}, true));
	}

	private get inSessions(): boolean {
		return !!this.contextKeys.getValue(IsSessionsWindowContext.key);
	}

	private hasResourceTransfer(event: DragEvent): boolean {
		return containsDragType(event, DataTransfers.FILES, CodeDataTransfers.EDITORS, CodeDataTransfers.FILES, DataTransfers.RESOURCES, DataTransfers.INTERNAL_URI_LIST)
			|| (!this.inSessions && containsDragType(event, Mimes.uriList));
	}

	private getChatReference(event: DragEvent | PointerDragEvent) {
		const resource = getDraggedChatResource(event);
		return resource && resolveChatReferenceDrop(resource, this.getConversation(), this.navigation);
	}

	private attachChatReference(event: DragEvent | PointerDragEvent): boolean {
		const conversation = this.getChatReference(event);
		if (!conversation) return false;
		void this.accept(async () => [
			createChatReferenceVariableEntry(conversation.sessionId, conversation.threadId, conversation.title)
		], true);
		return true;
	}

	private async accept(prepare: (signal: AbortSignal) => Promise<readonly ChatContextAttachment[]>, isChatReference = false): Promise<void> {
		try {
			const before = this.target.attachmentModel.attachments;
			const accepted = await this.target.acquireContext(prepare);
			if (!this.isDisposed && accepted.length) {
				this.userImages.didAttachImages({ inputUri: this.target.inputUri, attachmentIds: getAddedImageIds(before, this.target.attachmentModel.attachments), gesture: 'drop' });
				status(localize('chat.context.filesAdded', 'Added {0} attachments', accepted.length));
				this.target.focus();
			}
		} catch (error) { this.reportError(error, isChatReference); }
	}

	private attachResources(editors: readonly IResourceEditorInput[], files: readonly ChatFileSource[]): void {
		void this.accept(async signal => {
			const supportsImages = this.target.supportsImages();
			const [resources, native] = await Promise.all([
				Promise.all(editors.map(editor => this.resolver.resolveEditorAttachContext(editor, signal, supportsImages))),
				files.length ? this.prepareFiles(files, signal) : [],
			]);
			const entries = resources.filter(isDefined);
			return [...(this.inSessions ? entries.map(markLocalAttachment) : entries), ...native];
		});
	}

	private localEditors(): IResourceEditorInput[] | undefined {
		const local = LocalSelectionTransfer.getInstance<DraggedEditorIdentifier>().getData(DraggedEditorIdentifier.prototype);
		return local?.[0]?.source && !local[0].wholeGroup ? local.map(item => item.input) : undefined;
	}

	private readResourceDrop(event: DragEvent) {
		const transfer = event.dataTransfer!;
		if (containsDragType(event, CodeDataTransfers.EDITORS)) {
			// Local tabs retain their displayed versions without exposing buffer contents in DataTransfer.
			const editors = this.localEditors();
			if (editors) return { editors, files: [] };
		}

		const inputs = extractEditorsDropData(event);
		// Only the standalone IDE accepts plain URI lists as snapshot sources.
		const list = transfer.getData(DataTransfers.INTERNAL_URI_LIST) || (!this.inSessions && !inputs.length && transfer.getData(Mimes.uriList));
		// A native directory and its URI list entry can differ by a trailing slash.
		const resources = new ResourceMap<URI>(uri => uri.toString().replace(/\/$/u, ''));
		for (const { resource, options } of inputs) {
			resources.set(resource, options?.selection ? withSelection(resource, options.selection) : resource);
		}
		if (list) {
			for (const value of UriList.parse(list)) {
				if (!value.trim()) continue;
				const resource = URI.parse(value.trim(), true);
				const { uri } = extractSelection(resource);
				if (!resources.has(uri)) resources.set(uri, resource);
			}
		}

		const files = getChatTransferFiles(transfer).filter(file => {
			if ('directory' in file) {
				resources.delete(file.directory);
				return true;
			}
			const path = getPathForFile(file);
			if (!path) return true;
			const uri = URI.file(path);
			const resource = resources.get(uri);
			if (!resource) return true;
			// Keep selected ranges as snapshots even when the OS also supplies the file.
			if (!this.inSessions || resource.fragment) return false;
			resources.delete(uri);
			return true;
		});
		const editors = [...resources.values()]
			.filter(resource => [Schemas.file, Schemas.ashRemote, Schemas.untitled, Schemas.vscodeUserData].includes(resource.scheme))
			.map(resource => ({ resource }));
		if (!files.length && !editors.length && containsDragType(event, CodeDataTransfers.EDITORS, CodeDataTransfers.FILES, DataTransfers.RESOURCES)) {
			throw new Error(localize('chat.attach.invalidDrop', 'The dropped resources are invalid.'));
		}
		return { editors, files };
	}

	private reportError(error: unknown, isChatReference = false): void {
		if (!this.isDisposed && !isCancellationError(error)) {
			this.notifications.error(isChatReference
				? localize('chat.context.failed', 'Could not add context: {0}', String(error))
				: localize('chat.attach.failed', 'Could not attach files: {0}', String(error)));
		}
	}
}
