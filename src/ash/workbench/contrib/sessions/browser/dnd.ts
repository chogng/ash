import { PointerDragAndDrop, type PointerDragEvent } from '../../../../base/browser/ui/dnd/pointerDnd.js';
import { URI } from '../../../../base/common/uri.js';
import { toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { LocalChatSessionUri } from '../../chat/common/model/chatUri.js';
import { containsDragType } from '../../../../base/browser/dnd.js';
import { LocalSelectionTransfer } from '../../../../platform/dnd/browser/dnd.js';

const chatReference = { type: 'application/vnd.code.chat-reference' };
const selection = LocalSelectionTransfer.getInstance<{ readonly resource: URI; }>();

/** Lends a conversation identity until its native drag ends. */
export function fillChatReferenceDragData(transfer: DataTransfer, resource: URI): IDisposable {
	const reference = { resource };
	transfer.setData(chatReference.type, '');
	selection.setData([reference], chatReference);
	return toDisposable(() => {
		if (selection.getData(chatReference)?.[0] === reference) selection.clearData(chatReference);
	});
}

/** Only local drags carry a trusted catalog identity. Never parse the OS clipboard payload as a session. */
export function getDraggedChatResource(event: DragEvent | Pick<PointerDragEvent, 'data'>): URI | undefined {
	if (!('dataTransfer' in event)) return URI.isUri(event.data) ? event.data : undefined;
	if (containsDragType(event, chatReference.type)) return selection.getData(chatReference)?.[0]?.resource;
	return undefined;
}

export function getDraggedSessionChat(event: DragEvent | Pick<PointerDragEvent, 'data'>) {
	const resource = getDraggedChatResource(event);
	return resource && LocalChatSessionUri.parse(resource);
}

/** Session lists and composers share pointer gestures within the renderer. */
export const sessionPointerDrag = new PointerDragAndDrop();
