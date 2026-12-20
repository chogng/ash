import { IChatUserImageAttachmentService, getAddedImageIds } from '../attachments/chatUserImageAttachments.js';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { containsDragType, DataTransfers } from '../../../../../base/browser/dnd.js';
import { UriList } from '../../../../../base/common/dataTransfer.js';
import { Mimes, getMediaMime } from '../../../../../base/common/mime.js';
import { URI } from '../../../../../base/common/uri.js';
import { extUri } from '../../../../../base/common/resources.js';
import { Schemas } from '../../../../../base/common/network.js';
import { isDefined } from '../../../../../base/common/types.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { CodeDataTransfers, containsEditorsDropData, extractChatReferenceDropData, extractEditorsDropData, getPathForFile, type IDraggedResourceEditorInput } from '../../../../../platform/dnd/browser/dnd.js';
import { FileKind, IFileService } from '../../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { extractSelection } from '../../../../../platform/opener/common/opener.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { resolveDraggedEditor } from '../../../../browser/parts/editor/editorDropData.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import type { ChatContextAttachment } from '../../../../services/chat/common/chatContextService.js';
import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { createChatReferenceVariableEntry, markLocalAttachment } from '../../common/attachments/chatVariableEntries.js';
import { getChatTransferFiles, IChatAttachmentResolveService, type ChatFileSource } from '../attachments/chatAttachmentResolveService.js';
import type { IChatInputPart } from './input/chatInputPart.js';
import type { ChatInputState } from './input/chatInput.js';
import { resolveChatReferenceDrop } from './chatReferenceDrop.js';

interface ResourceDrop {
	readonly files: readonly ChatFileSource[];
	readonly resources: readonly IDraggedResourceEditorInput[];
}

/** Receives source resources; preparation, captured content and undo belong to the original composer. */
export class ChatDragAndDrop extends Disposable {
	constructor(
		private readonly target: IChatInputPart,
		private readonly supportsImages: () => boolean,
		private readonly getConversation: () => ChatInputState['conversation'],
		private readonly prepareFiles: (files: readonly ChatFileSource[], signal: AbortSignal) => Promise<readonly ChatContextAttachment[]>,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IChatUserImageAttachmentService private readonly userImages: IChatUserImageAttachmentService,
		@IFileService private readonly files: IFileService,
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
		resources.add(addDisposableListener(target, 'dragover', event => {
			const canDrop = canDropFilesOnly ? canDropFilesOnly() && containsDragType(event, DataTransfers.FILES)
				: containsDragType(event, CodeDataTransfers.CHAT_REFERENCE)
					? this.getChatReference(event) !== undefined
					: this.hasResourceTransfer(event);
			if (!canDrop) {
				overlay.hidden = true;
				return;
			}
			event.preventDefault();
			event.stopPropagation();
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
					event.preventDefault();
					event.stopPropagation();
					void this.target.attachFiles(files);
				}
				return;
			}
			if (containsDragType(event, CodeDataTransfers.CHAT_REFERENCE)) {
				const conversation = this.getChatReference(event);
				if (!conversation) return;
				event.preventDefault();
				event.stopPropagation();
				void this.accept(async () => [
					createChatReferenceVariableEntry(conversation.sessionId, conversation.threadId, conversation.title)
				], true);
				return;
			}
			if (!this.hasResourceTransfer(event)) return;
			let drop: ResourceDrop;
			try {
				// Native transfer values are readable only during this event, before any await.
				drop = readResourceDrop(event.dataTransfer, this.inSessions);
			} catch (error) {
				event.preventDefault();
				event.stopPropagation();
				this.reportError(error);
				return;
			}
			if (!drop.files.length && !drop.resources.length) return;
			event.preventDefault();
			event.stopPropagation();
			void this.accept(signal => this.resolveResourceDrop(drop, signal));
		}, true));
	}

	private get inSessions(): boolean {
		return !!this.contextKeys.getValue(IsSessionsWindowContext.key);
	}

	private hasResourceTransfer(event: DragEvent): boolean {
		return containsDragType(event, DataTransfers.FILES) || containsEditorsDropData(event) || (!this.inSessions && containsDragType(event, Mimes.uriList));
	}

	private getChatReference(event: DragEvent) {
		const data = extractChatReferenceDropData(event);
		return data && resolveChatReferenceDrop(data.resource, this.getConversation(), this.navigation);
	}

	private async accept(prepare: (signal: AbortSignal) => Promise<readonly ChatContextAttachment[]>, isChatReference = false): Promise<void> {
		try {
			const before = this.target.attachmentModel.attachments;
			const accepted = await this.target.acquireContext(async signal => {
				const batch = new AbortController();
				signal = AbortSignal.any([signal, batch.signal]);
				try {
					const attachments = await prepare(signal);
					if (signal.aborted) throw new CancellationError();
					if (attachments.some(attachment => attachment.kind === 'image') && !this.supportsImages()) {
						throw new Error(localize('chat.image.unsupported', 'The selected model does not support images'));
					}
					return attachments;
				} catch (error) {
					batch.abort();
					throw error;
				}
			});
			if (!this.isDisposed && accepted.length) {
				this.userImages.didAttachImages({ inputUri: this.target.inputUri, attachmentIds: getAddedImageIds(before, this.target.attachmentModel.attachments), gesture: 'drop' });
				status(localize('chat.context.filesAdded', 'Added {0} attachments', accepted.length));
				this.target.focus();
			}
		} catch (error) { this.reportError(error, isChatReference); }
	}

	private async resolveResourceDrop(drop: ResourceDrop, signal: AbortSignal) {
		const [resources, native] = await Promise.all([
			Promise.all(drop.resources.map(async input => {
				if (signal.aborted) throw new CancellationError();
				const { resource } = input;
				const editor = input.instanceId && this.instantiation.invokeFunction(resolveDraggedEditor, input);
				if (editor) {
					const entry = await this.resolver.resolveEditorAttachContext(editor, signal);
					return entry && markLocalAttachment(entry);
				}
				if (!isAttachableResource(resource)) return undefined;
				const uri = extractSelection(resource).uri;
				const hasProvider = this.files.hasProvider(uri);
				const kind = hasProvider ? (await this.files.stat(uri)).kind : undefined;
				const directory = kind === FileKind.Directory;
				if (hasProvider && !directory && /^image\/(png|jpeg|gif|webp)$/u.test(getMediaMime(uri.path) ?? '') && !this.supportsImages()) {
					throw new Error(localize('chat.image.unsupported', 'The selected model does not support images'));
				}
				if (signal.aborted) throw new CancellationError();
				const entry = await this.resolver.resolveResourceAttachContext(resource, directory, signal);
				return this.inSessions && kind === entry.kind ? markLocalAttachment(entry) : entry;
			})),
			this.prepareFiles(drop.files, signal),
		]);
		return [...resources.filter(isDefined), ...native];
	}

	private reportError(error: unknown, isChatReference = false): void {
		if (!this.isDisposed && !isCancellationError(error)) {
			this.notifications.error(isChatReference
				? localize('chat.context.failed', 'Could not add context: {0}', String(error))
				: localize('chat.attach.failed', 'Could not attach files: {0}', String(error)));
		}
	}
}

function readResourceDrop(transfer: DataTransfer, inSessions: boolean): ResourceDrop {
	const resources = new Map<string, IDraggedResourceEditorInput>();
	try {
		const inputs = extractEditorsDropData(transfer);
		// The standalone IDE also accepts plain URI lists as snapshot sources.
		if (!inSessions && !inputs.length) {
			const uriList = transfer.getData(Mimes.uriList);
			if (uriList.length > 32 * 1024 * 1024) throw new RangeError('URI list too large');
			for (const value of UriList.parse(uriList)) {
				if (!value.trim()) continue;
				const resource = URI.parse(value.trim(), true);
				if (isAttachableResource(resource)) inputs.push({ resource });
			}
		}
		if (inputs.length + transfer.files.length > 1000) throw new RangeError('Too many dropped resources');
		for (const input of inputs) {
			if (!input.instanceId && !isAttachableResource(input.resource)) throw new TypeError('Unsupported resource');
			resources.set(extUri.getComparisonKey(input.resource), input);
		}
	} catch {
		throw new Error(localize('chat.attach.invalidDrop', 'The dropped resources are invalid.'));
	}
	const aliases = new Set([...resources.values()].map(({ resource }) => extUri.getComparisonKey(extractSelection(resource).uri)));
	const files = getChatTransferFiles(transfer).filter(file => {
		if ('directory' in file) {
			resources.delete(extUri.getComparisonKey(file.directory));
			resources.delete(extUri.getComparisonKey(file.directory.with({ path: file.directory.path + '/' })));
			return true;
		}
		const path = getPathForFile(file);
		if (!path) return true;
		const key = extUri.getComparisonKey(URI.file(path));
		// Keep ranges as editor snapshots. A matching plain URI must not force a workspace read.
		if (inSessions && resources.delete(key)) return true;
		return !aliases.has(key);
	});
	return { files, resources: [...resources.values()] };
}

function isAttachableResource(resource: URI): boolean {
	return [Schemas.file, Schemas.ashRemote, Schemas.untitled, Schemas.vscodeUserData].includes(resource.scheme);
}
