import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Range } from '../../../../editor/common/core/range.js';
import type { MeetingReference } from '../../../../platform/call/common/callService.js';
import { IChannelService } from '../../../../platform/collab/common/channelService.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { channelNotesInput } from '../common/collab.js';
import { ChannelNotesWorkingCopy } from './channelNotesWorkingCopy.js';

/** Keep quoted meeting text inert in the shared Markdown document. */
export function quotedText(text: string): string {
	// Arkdown treats backslash-delimited parentheses and brackets as math.
	// Encode link delimiters and literal backslashes without introducing math.
	return text.trim().replace(/\s+/gu, ' ').replace(/[&\\[\]$`*_{}<>#!|~+-]/gu, char =>
		'&\\[]$'.includes(char) ? `&#${char.charCodeAt(0)};` : '\\' + char);
}

export async function appendMeetingNotes(services: IInstantiationService, ref: MeetingReference, markdown: string, signal: AbortSignal, authorize: () => Promise<void>): Promise<void> {
	const channels = services.get(IChannelService);
	const space = channels.space;
	if (!space || space.serverUrl !== ref.serverUrl || space.id !== ref.spaceId || space.memberId !== ref.memberId) throw new Error('Meeting account changed');
	const channel = space.channels.find(c => c.id === ref.channelId);
	if (!channel) throw new Error('Channel unavailable');
	const input = channelNotesInput(space, channel);
	const { loadArkdown } = await import('../../markdown/browser/arkdown/arkdownRuntime.js');
	const { createArkdownCollabProfile } = await import('../../markdown/browser/arkdown/arkdownCollabProfile.js');
	const profile = createArkdownCollabProfile(await loadArkdown());
	signal.throwIfAborted();
	using lifetime = new DisposableStore();
	const copy = await ChannelNotesWorkingCopy.acquire(input, profile, signal, lifetime, services);
	await authorize();
	signal.throwIfAborted();
	if (!copy.session.canEdit || copy.isDisposed) throw new Error('Channel notes unavailable');
	// Insert into the live replica at its current end, keeping local and concurrent edits intact.
	const model = copy.model;
	const value = model.getValue();
	const block = markdown.trim().replace(/\r?\n/g, model.getEOL());
	if (!value.trimEnd().endsWith(block)) {
		model.applyEdits([{ range: Range.fromPositions(model.getPositionAt(model.getValueLength())), text: (value ? model.getEOL().repeat(2) : '') + block + model.getEOL() }]);
	}
	await copy.save(signal);
	signal.throwIfAborted();
	await services.getOptional(IEditorService)?.openEditor(input, { pinned: true, revealIfOpened: true }).catch(() => undefined);
}
