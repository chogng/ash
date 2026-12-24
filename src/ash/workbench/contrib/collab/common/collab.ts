import { URI } from '../../../../base/common/uri.js';
import type { ChannelSpace } from '../../../../platform/collab/common/channelService.js';

/** Shared Collab navigation identity; retain persisted IDs across product renames. */
export const COLLAB_CONTAINER_ID = 'ash.collaboration';
export const CHANNELS_VIEW_ID = 'ash.collaboration.channels';

export const CHANNEL_NOTES_EDITOR_ID = 'ash.collaboration.notes';
export const CHANNEL_NOTES_SCHEME = 'ash-channel-notes';

export function channelNotesResource(space: ChannelSpace, channelId: string): URI {
	return URI.from({ scheme: CHANNEL_NOTES_SCHEME, path: '/' + [space.serverUrl, space.id, space.memberId, channelId].map(encodeURIComponent).join('/') });
}
