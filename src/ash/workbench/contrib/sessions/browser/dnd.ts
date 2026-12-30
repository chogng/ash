import type { URI } from '../../../../base/common/uri.js';
import { toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { LocalChatSessionUri } from '../../chat/common/model/chatUri.js';
import { CodeDataTransfers, DraggedChatReferenceIdentifier, LocalSelectionTransfer, extractChatReferenceDropData } from '../../../../platform/dnd/browser/dnd.js';

/** Lends a conversation identity until its native drag ends. */
export function fillChatReferenceDragData(transfer: DataTransfer, resource: URI): IDisposable {
	const reference = new DraggedChatReferenceIdentifier(resource);
	const selection = LocalSelectionTransfer.getInstance<DraggedChatReferenceIdentifier>();
	const token = DraggedChatReferenceIdentifier.prototype;
	transfer.setData(CodeDataTransfers.CHAT_REFERENCE, '');
	selection.setData([reference], token);
	return toDisposable(() => {
		if (selection.getData(token)?.[0] === reference) selection.clearData(token);
	});
}

/** Only local drags carry a trusted catalog identity. Never parse the OS clipboard payload as a session. */
export function getDraggedSessionChat(event: DragEvent) {
	const reference = extractChatReferenceDropData(event);
	return reference && LocalChatSessionUri.parse(reference.resource);
}
