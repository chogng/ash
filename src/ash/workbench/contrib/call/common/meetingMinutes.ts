import type { MeetingMinutesOptions, MeetingReference } from '../../../../platform/call/common/callService.js';
import type { ChannelRole, IChannelService } from '../../../../platform/collab/common/channelService.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';

export const MeetingMinutesSettings = {
	generation: 'meetings.minutes.generation',
	language: 'meetings.minutes.language',
	template: 'meetings.minutes.template',
} as const;

export type MinutesGeneration = 'ask' | 'automatic' | 'manual';

export function meetingMinutesOptions(config: IConfigurationService): MeetingMinutesOptions {
	return {
		language: config.getValue<MeetingMinutesOptions['language']>(MeetingMinutesSettings.language) ?? 'auto',
		template: config.getValue<MeetingMinutesOptions['template']>(MeetingMinutesSettings.template) ?? 'standard',
	};
}

/** A role only applies while the same account still has access to this meeting's channel. */
export function meetingChannelRole(channels: IChannelService, ref: MeetingReference): ChannelRole | undefined {
	const space = channels.space;
	if (channels.error || space?.id !== ref.spaceId || space.serverUrl !== ref.serverUrl || space.memberId !== ref.memberId) return;
	const channel = space.channels.find(channel => channel.id === ref.channelId);
	if (!channel || (channel.memberIds && !channel.memberIds.includes(ref.memberId))) return;
	return space.members.find(member => member.id === ref.memberId)?.role;
}
