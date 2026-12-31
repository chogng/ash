import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import type { Channel, ChannelSpace } from '../../../../platform/collab/common/channelService.js';

/** Shared Collab navigation identity; retain persisted IDs across product renames. */
export const COLLAB_CONTAINER_ID = 'ash.collaboration';
export const CHANNELS_VIEW_ID = 'ash.collaboration.channels';

export const MEETING_EDITOR_ID = 'ash.collaboration.meeting';
export const MEETING_SCHEME = 'ash-meeting';

export function meetingResource(space: ChannelSpace, channelId: string, meetingId: string): URI {
	return URI.from({ scheme: MEETING_SCHEME, path: '/' + [space.serverUrl, space.id, space.memberId, channelId, meetingId].map(encodeURIComponent).join('/') });
}

export const CHANNEL_NOTES_EDITOR_ID = 'ash.collaboration.notes';
export const CHANNEL_NOTES_SCHEME = 'ash-channel-notes';

export function channelNotesInput(space: ChannelSpace, channel: Channel) {
	return {
		resource: channelNotesResource(space, channel.id),
		editorId: CHANNEL_NOTES_EDITOR_ID,
		label: localize('collaboration.notesTitle', '{0} — Notes', channel.name),
		showBreadcrumbs: false,
	};
}

export function channelNotesResource(space: ChannelSpace, channelId: string): URI {
	return URI.from({ scheme: CHANNEL_NOTES_SCHEME, path: '/' + [space.serverUrl, space.id, space.memberId, channelId].map(encodeURIComponent).join('/') });
}
