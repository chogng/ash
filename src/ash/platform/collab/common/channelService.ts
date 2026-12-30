import type { Event } from '../../../base/common/event.js';
import type { IDisposable } from '../../../base/common/lifecycle.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export type ChannelRole = 'owner' | 'editor' | 'viewer';
export interface Channel {
	readonly id: string;
	readonly name: string;
	readonly parentId?: string;
	readonly memberIds?: readonly string[];
	readonly bots?: readonly string[];
	readonly direct?: boolean;
	readonly latest?: ChannelMessage;
}
export function isArchivedDirect(channel: Pick<Channel, 'direct' | 'memberIds'>): boolean {
	return channel.direct === true && channel.memberIds?.length === 1;
}
export interface ChannelMessage {
	readonly sequence: number;
	readonly memberId: string;
	readonly author: string;
	readonly bot: string | null;
	readonly text: string;
	readonly timestamp: number;
}
export type ChannelMessageAction = { readonly type: 'latest'; }
	| { readonly type: 'before' | 'after'; readonly sequence: number; }
	| { readonly type: 'send'; readonly requestId: string; readonly text: string; readonly bot: string | null; };
export interface ChannelMessagePage { readonly messages: readonly ChannelMessage[]; readonly hasMore: boolean; }
export interface DiscussionReference extends ChannelReference { readonly memberId: string; }
export interface ChannelMember { readonly id: string; readonly name: string; readonly role: ChannelRole; }
export interface ChannelSpace {
	readonly id: string; readonly name: string; readonly serverUrl: string; readonly revision: number;
	readonly memberId: string; readonly channels: readonly Channel[]; readonly members: readonly ChannelMember[];
}
export type ChannelConnect = { readonly type: 'join'; readonly serverUrl: string; readonly credential: string; }
	| { readonly type: 'create'; readonly serverUrl: string; readonly administrator: string; readonly name: string; readonly memberName: string; };
export type ChannelChange = { readonly type: 'create'; readonly name: string; readonly parentId?: string; }
	| { readonly type: 'startDirect'; readonly memberId: string; }
	| { readonly type: 'startDiscussion'; readonly name: string; readonly memberIds: string[]; readonly bots: string[]; }
	| { readonly type: 'setParticipants'; readonly channelId: string; readonly memberIds: string[] | null; readonly bots: string[]; }
	| { readonly type: 'rename'; readonly channelId: string; readonly name: string; }
	| { readonly type: 'remove'; readonly channelId: string; }
	| { readonly type: 'setRole'; readonly memberId: string; readonly role: ChannelRole; }
	| { readonly type: 'removeMember'; readonly memberId: string; };
export type ChannelFailure = 'invalid' | 'denied' | 'conflict' | 'storage' | 'transport';
export interface ChannelInvitation { readonly serverUrl: string; readonly credential: string; }
export interface ChannelReference { readonly spaceId: string; readonly channelId: string; readonly serverUrl: string; }
/** Scoped credentials live only in a resource connection, never in editor URIs or settings. */
export interface ChannelResourceAccess { readonly serverUrl: string; readonly resourceId: string; readonly credential: string; }
/** Shared backend account facade. Watchers receive authoritative snapshots, never optimistic writes. */
export interface IChannelService {
	readonly _serviceBrand: undefined;
	readonly space: ChannelSpace | undefined;
	readonly error: ChannelFailure | undefined;
	readonly busy: boolean;
	readonly onDidChange: Event<void>;
	watch(): IDisposable;
	refresh(): Promise<void>;
	connect(params: ChannelConnect): Promise<void>;
	edit(change: ChannelChange): Promise<void>;
	invite(name: string, role: ChannelRole): Promise<ChannelInvitation | undefined>;
	signInKey(): Promise<ChannelInvitation | undefined>;
	disconnect(): Promise<void>;
	messages(channel: DiscussionReference, action: ChannelMessageAction): Promise<ChannelMessagePage>;
	notes(channel: ChannelReference): Promise<ChannelResourceAccess>;
	call(channel: ChannelReference): Promise<ChannelResourceAccess>;
}
export const IChannelService = createServiceIdentifier<IChannelService>('channelService');
