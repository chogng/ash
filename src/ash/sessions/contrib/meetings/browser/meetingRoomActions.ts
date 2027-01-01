import { status as announceStatus } from '../../../../base/browser/ui/aria/aria.js';
import { localize } from '../../../../nls.js';
import type { ChannelRole } from '../../../../platform/collab/common/channelService.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, type IQuickPickItem, type IQuickPickSeparator } from '../../../../platform/quickinput/common/quickInput.js';
import {
	formatCallInvitation,
	IMeetingsService,
	isValidCollabServerUrl,
	parseCallInvitation,
	parseSpaceInvitation,
} from './meetings.js';

type QuickPickEntry<T extends IQuickPickItem> = T | IQuickPickSeparator;

/**
 * Shared room-invite, channel-call, and Team Space workflows reused across
 * the Meetings catalog and Meeting workspace cards.
 */
export class MeetingRoomActions {
	constructor(
		@IMeetingsService private readonly meetings: IMeetingsService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IDialogService private readonly dialogs: IDialogService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@INotificationService private readonly notifications: INotificationService,
	) { }

	async promptJoinCall(): Promise<void> {
		interface JoinOption extends IQuickPickItem {
			readonly mode: 'invite' | 'channel' | 'server' | 'local' | 'space';
			readonly channelId?: string;
		}
		const items: QuickPickEntry<JoinOption>[] = [
			{
				mode: 'invite',
				label: localize('meetings.call.pasteInvite', 'Paste room link or invitation'),
				description: localize('meetings.call.pasteInviteDesc', 'Paste a room invite link, invitation JSON, or server address'),
			},
		];

		const channels = this.meetings.spaceChannels;
		if (this.meetings.hasSpace && channels.length) {
			items.push({ type: 'separator', label: localize('meetings.call.spaceChannelsGroup', 'Space · {0}', this.meetings.spaceName ?? '') });
			for (const channel of channels) {
				items.push({
					mode: 'channel',
					channelId: channel.id,
					label: channel.direct ? channel.name : `#${channel.name}`,
					description: localize('meetings.call.joinChannelDesc', 'Join or start channel call'),
				});
			}
		}

		items.push({ type: 'separator', label: localize('meetings.call.hostGroup', 'Start a new room') });
		items.push({
			mode: 'server',
			label: localize('meetings.call.createServer', 'Host room on a call server'),
			description: this.meetings.lastCallServerUrl ?? localize('meetings.call.createServerDesc', 'Create a shareable room with an administrator key'),
		});
		items.push({
			mode: 'local',
			label: localize('meetings.call.createLocal', 'Start local room (this computer)'),
			description: localize('meetings.call.createLocalDesc', 'Local loopback audio and screen-sharing room on this device'),
		});
		if (this.meetings.canManageSpace) {
			items.push({
				mode: 'space',
				label: this.meetings.hasSpace
					? localize('meetings.call.manageSpace', 'Manage Team Space…')
					: localize('meetings.call.connectSpace', 'Connect or create Team Space…'),
				description: this.meetings.hasSpace
					? this.meetings.spaceName
					: localize('meetings.call.spaceDesc', 'Share permanent channels, calls, and meeting history'),
			});
		}

		const picked = await this.quickInput.pick(items, {
			title: localize('meetings.joinCall', 'Join Call'),
			placeHolder: localize('meetings.joinCallPlaceholder', 'Paste an invite link, pick a channel, or start a room'),
		});
		if (!picked) return;

		if (picked.mode === 'invite') {
			await this.promptJoinWithInvitation();
		} else if (picked.mode === 'channel' && picked.channelId) {
			await this.meetings.joinChannelCall(picked.channelId);
		} else if (picked.mode === 'server') {
			await this.startServerRoomAndCopyInvite();
		} else if (picked.mode === 'local') {
			await this.startLocalRoomAndCopyInvite();
		} else if (picked.mode === 'space') {
			await this.promptSpaceMenu();
		}
	}

	async promptInviteFromMeeting(): Promise<void> {
		interface InviteOption extends IQuickPickItem {
			readonly mode: 'server' | 'local' | 'channel' | 'newChannel' | 'inviteMember' | 'connectSpace';
			readonly channelId?: string;
		}
		const items: QuickPickEntry<InviteOption>[] = [];

		if (this.meetings.canCall) {
			items.push({ type: 'separator', label: localize('meetings.invite.shareRoomGroup', 'Share room link') });
			items.push({
				mode: 'server',
				label: localize('meetings.invite.hostServer', 'Start room on call server & copy invite link'),
				description: this.meetings.lastCallServerUrl ?? localize('meetings.invite.hostServerDesc', 'Others can paste the link in Join Call to enter'),
			});
			items.push({
				mode: 'local',
				label: localize('meetings.invite.hostLocal', 'Start local room & copy invite (this computer)'),
				description: localize('meetings.invite.hostLocalDesc', 'Loopback room on this device for local testing or same-machine join'),
			});
		}

		if (this.meetings.hasSpace) {
			const channels = this.meetings.spaceChannels;
			items.push({ type: 'separator', label: localize('meetings.invite.channelsGroup', 'Invite channel · {0}', this.meetings.spaceName ?? '') });
			if (this.meetings.canCall) {
				for (const channel of channels) {
					items.push({
						mode: 'channel',
						channelId: channel.id,
						label: channel.direct ? channel.name : `#${channel.name}`,
						description: localize('meetings.invite.channelCallDesc', 'Start channel call — members join directly'),
					});
				}
				if (this.meetings.spaceRole === 'owner' || this.meetings.spaceRole === 'editor') {
					items.push({
						mode: 'newChannel',
						label: localize('meetings.invite.newChannel', 'New channel & start call…'),
						description: localize('meetings.invite.newChannelDesc', 'Create a channel in this Team Space and open its call'),
					});
				}
			}
			if (this.meetings.spaceRole === 'owner') {
				items.push({
					mode: 'inviteMember',
					label: localize('meetings.invite.spaceMember', 'Invite new member to Team Space…'),
					description: localize('meetings.invite.spaceMemberDesc', 'Generate a private Team Space invitation'),
				});
			}
		} else if (this.meetings.canManageSpace) {
			items.push({ type: 'separator', label: localize('meetings.invite.teamGroup', 'Team Space') });
			items.push({
				mode: 'connectSpace',
				label: localize('meetings.invite.connectSpace', 'Create or join a Team Space…'),
				description: localize('meetings.invite.connectSpaceDesc', 'Invite teammates into shared channels without room keys'),
			});
		}

		if (!items.length) {
			this.notifications.info(localize('meetings.callsUnavailable', 'Calls are only available in the desktop app.'));
			return;
		}

		const picked = await this.quickInput.pick(items, {
			title: localize('meetings.invite.title', 'Invite to Meeting'),
			placeHolder: localize('meetings.invite.placeholder', 'Start a shareable room or invite a Team Space channel'),
		});
		if (!picked) return;

		if (picked.mode === 'server') {
			await this.startServerRoomAndCopyInvite();
		} else if (picked.mode === 'local') {
			await this.startLocalRoomAndCopyInvite();
		} else if (picked.mode === 'channel' && picked.channelId) {
			await this.meetings.joinChannelCall(picked.channelId);
		} else if (picked.mode === 'newChannel') {
			const channelId = await this.promptCreateChannel();
			if (channelId) await this.meetings.joinChannelCall(channelId);
		} else if (picked.mode === 'inviteMember') {
			await this.promptInviteSpaceMember();
		} else if (picked.mode === 'connectSpace') {
			await this.promptConnectSpace();
		}
	}

	async copyActiveRoomInvite(): Promise<string | undefined> {
		const invitation = await this.meetings.createCallInvite();
		const link = formatCallInvitation(invitation);
		await this.clipboard.writeText(link);
		const message = localize('meetings.invite.copied', 'Room invite link copied. Share it so others can paste it in Join Call.');
		announceStatus(message);
		this.notifications.info(message);
		return link;
	}

	async promptSpaceMenu(): Promise<void> {
		if (!this.meetings.hasSpace) {
			await this.promptConnectSpace();
			return;
		}
		interface SpaceOption extends IQuickPickItem {
			readonly action: 'channel' | 'newChannel' | 'invite' | 'copyKey' | 'fullSpace' | 'disconnect';
			readonly channelId?: string;
		}
		const items: QuickPickEntry<SpaceOption>[] = [];
		const channels = this.meetings.spaceChannels;
		if (this.meetings.canCall && channels.length) {
			items.push({ type: 'separator', label: localize('meetings.space.channels', 'Join channel call') });
			for (const channel of channels) {
				items.push({
					action: 'channel',
					channelId: channel.id,
					label: channel.direct ? channel.name : `#${channel.name}`,
				});
			}
		}
		items.push({ type: 'separator', label: localize('meetings.space.manage', 'Manage Team Space') });
		if (this.meetings.spaceRole === 'owner' || this.meetings.spaceRole === 'editor') {
			items.push({ action: 'newChannel', label: localize('meetings.space.newChannel', 'New Channel…') });
		}
		if (this.meetings.spaceRole === 'owner') {
			items.push({ action: 'invite', label: localize('meetings.space.inviteMember', 'Invite Member…') });
		}
		items.push({ action: 'copyKey', label: localize('meetings.space.copyKey', 'Copy My Sign-in Key') });
		items.push({ action: 'fullSpace', label: localize('meetings.space.openFull', 'Open Full Space & Contacts') });
		items.push({ action: 'disconnect', label: localize('meetings.space.disconnect', 'Disconnect Team Space…') });

		const picked = await this.quickInput.pick(items, {
			title: this.meetings.spaceName ?? localize('meetings.space.title', 'Team Space'),
			placeHolder: localize('meetings.space.placeholder', 'Join a channel call or manage this Team Space'),
		});
		if (!picked) return;

		if (picked.action === 'channel' && picked.channelId) {
			await this.meetings.joinChannelCall(picked.channelId);
		} else if (picked.action === 'newChannel') {
			await this.promptCreateChannel();
		} else if (picked.action === 'invite') {
			await this.promptInviteSpaceMember();
		} else if (picked.action === 'copyKey') {
			await this.copySignInKey();
		} else if (picked.action === 'fullSpace') {
			await this.meetings.openSpaceManagement();
		} else if (picked.action === 'disconnect') {
			await this.promptDisconnectSpace();
		}
	}

	async promptConnectSpace(): Promise<void> {
		if (!this.meetings.canManageSpace) {
			await this.meetings.openSpaceManagement();
			return;
		}
		const { result: mode } = await this.dialogs.prompt<'join' | 'create'>({
			custom: true,
			title: localize('meetings.space.connectTitle', 'Team Space'),
			message: localize('meetings.space.connectMessage', 'Create a Team Space on your collaboration server or join one with an invitation.'),
			buttons: [
				{ label: localize('meetings.space.joinButton', 'Join with Invitation'), run: () => 'join' },
				{ label: localize('meetings.space.createButton', 'Create Team Space'), run: () => 'create' },
			],
		});
		if (!mode) return;
		if (mode === 'join') {
			const raw = await this.quickInput.input({
				title: localize('meetings.space.joinButton', 'Join with Invitation'),
				placeHolder: localize('meetings.space.pasteInvitation', 'Paste the Team Space invitation copied by an administrator'),
				password: true,
				validateInput: async value => parseSpaceInvitation(value)
					? undefined
					: localize('meetings.space.invalidInvitation', 'Paste a valid Team Space invitation.'),
			});
			const parsed = raw ? parseSpaceInvitation(raw) : undefined;
			if (!parsed) return;
			await this.meetings.connectSpace({ type: 'join', ...parsed });
			this.notifications.info(localize('meetings.space.joined', 'Connected to Team Space “{0}”.', this.meetings.spaceName ?? ''));
			return;
		}

		const serverUrl = await this.quickInput.input({
			title: localize('meetings.space.serverTitle', 'Collaboration Server'),
			placeHolder: 'https://collaboration.example.com',
			value: this.meetings.lastCallServerUrl,
			validateInput: async value => isValidCollabServerUrl(value.trim().endsWith('/') ? value.trim() : value.trim() + '/')
				? undefined
				: localize('meetings.space.invalidServer', 'Use an HTTPS server origin, or HTTP on localhost.'),
		});
		if (!serverUrl?.trim()) return;
		const administrator = await this.quickInput.input({
			title: localize('meetings.call.adminKey', 'Administrator key'),
			password: true,
			validateInput: async value => value.trim() ? undefined : localize('meetings.call.keyRequired', 'Enter the access key.'),
		});
		if (!administrator?.trim()) return;
		const name = await this.quickInput.input({
			title: localize('meetings.space.nameTitle', 'Team Space Name'),
			validateInput: async value => this.validateChannelOrSpaceName(value),
		});
		if (!name?.trim()) return;
		const memberName = await this.quickInput.input({
			title: localize('meetings.space.displayNameTitle', 'Your Display Name'),
			validateInput: async value => this.validateChannelOrSpaceName(value),
		});
		if (!memberName?.trim()) return;

		await this.meetings.connectSpace({
			type: 'create',
			serverUrl: new URL(serverUrl.trim()).origin,
			administrator: administrator.trim(),
			name: name.trim(),
			memberName: memberName.trim(),
		});
		this.notifications.info(localize('meetings.space.created', 'Created Team Space “{0}”.', name.trim()));
	}

	async promptInviteSpaceMember(): Promise<void> {
		const name = await this.quickInput.input({
			title: localize('meetings.space.inviteeTitle', 'Member Display Name'),
			validateInput: async value => this.validateChannelOrSpaceName(value),
		});
		if (!name?.trim()) return;
		const rolePick = await this.quickInput.pick([
			{ role: 'editor' as ChannelRole, label: localize('meetings.role.editor', 'Editor'), description: localize('meetings.role.editorDesc', 'Join calls, edit notes, and manage channels') },
			{ role: 'viewer' as ChannelRole, label: localize('meetings.role.viewer', 'Viewer'), description: localize('meetings.role.viewerDesc', 'Listen to calls and read notes') },
			{ role: 'owner' as ChannelRole, label: localize('meetings.role.owner', 'Administrator'), description: localize('meetings.role.ownerDesc', 'Full control including inviting and removing members') },
		], {
			title: localize('meetings.space.roleTitle', 'Member Role'),
			placeHolder: localize('meetings.space.rolePlaceholder', 'Choose permissions for {0}', name.trim()),
		});
		if (!rolePick) return;
		const invitation = await this.meetings.inviteSpaceMember(name.trim(), rolePick.role);
		if (!invitation) return;
		await this.clipboard.writeText(JSON.stringify(invitation));
		const message = localize('meetings.space.invitationCopied', 'Invitation for {0} copied to clipboard. Share it privately.', name.trim());
		announceStatus(message);
		this.notifications.info(message);
	}

	private async promptJoinWithInvitation(): Promise<void> {
		const raw = await this.quickInput.input({
			title: localize('meetings.call.pasteInvite', 'Paste room link or invitation'),
			placeHolder: localize('meetings.call.pastePlaceholder', 'ash://call?url=…&key=… or server address'),
			validateInput: async value => {
				const trimmed = value.trim();
				if (!trimmed) return localize('meetings.call.inviteRequired', 'Paste a room invite link, invitation JSON, or server URL.');
				if (parseCallInvitation(trimmed)) return undefined;
				if (isValidCollabServerUrl(trimmed.endsWith('/') ? trimmed : trimmed + '/')) return undefined;
				return localize('meetings.call.invalidInvite', 'Enter a valid room invite link or HTTPS server URL.');
			},
		});
		if (!raw?.trim()) return;
		const parsed = parseCallInvitation(raw);
		if (parsed) {
			await this.meetings.startOrJoinCall({ type: 'invitation', url: parsed.url, credential: parsed.credential });
			return;
		}
		const url = new URL(raw.trim()).origin;
		const credential = await this.quickInput.input({
			title: localize('meetings.call.inviteKey', 'Invitation key'),
			password: true,
			validateInput: async value => value.trim() ? undefined : localize('meetings.call.keyRequired', 'Enter the access key.'),
		});
		if (!credential?.trim()) return;
		await this.meetings.startOrJoinCall({ type: 'invitation', url, credential: credential.trim() });
	}

	private async startServerRoomAndCopyInvite(): Promise<void> {
		const url = await this.quickInput.input({
			title: localize('call.server', 'Server address'),
			placeHolder: 'https://collaboration.example.com',
			value: this.meetings.lastCallServerUrl,
			validateInput: async value => isValidCollabServerUrl(value.trim().endsWith('/') ? value.trim() : value.trim() + '/')
				? undefined
				: localize('meetings.space.invalidServer', 'Use an HTTPS server origin, or HTTP on localhost.'),
		});
		if (!url?.trim()) return;
		const administrator = await this.quickInput.input({
			title: localize('meetings.call.adminKey', 'Administrator key'),
			password: true,
			validateInput: async value => value.trim() ? undefined : localize('meetings.call.keyRequired', 'Enter the access key.'),
		});
		if (!administrator?.trim()) return;
		await this.meetings.startOrJoinCall({ type: 'server', url: new URL(url.trim()).origin, administrator: administrator.trim() });
		await this.copyActiveRoomInvite();
	}

	private async startLocalRoomAndCopyInvite(): Promise<void> {
		await this.meetings.startOrJoinCall({ type: 'local' });
		await this.copyActiveRoomInvite();
	}

	private async promptCreateChannel(): Promise<string | undefined> {
		const name = await this.quickInput.input({
			title: localize('meetings.space.newChannel', 'New Channel…'),
			placeHolder: localize('meetings.space.channelNamePlaceholder', 'e.g. standup or release'),
			validateInput: async value => this.validateChannelOrSpaceName(value),
		});
		if (!name?.trim()) return undefined;
		return this.meetings.createSpaceChannel(name.trim());
	}

	private async copySignInKey(): Promise<void> {
		const key = await this.meetings.getSpaceSignInKey();
		if (!key) return;
		await this.clipboard.writeText(JSON.stringify(key));
		const message = localize('meetings.space.signInKeyCopied', 'Your sign-in key was copied. Keep it privately to reconnect as this member.');
		announceStatus(message);
		this.notifications.info(message);
	}

	private async promptDisconnectSpace(): Promise<void> {
		const { result } = await this.dialogs.prompt<'copy' | 'disconnect'>({
			custom: true,
			title: localize('meetings.space.disconnectTitle', 'Disconnect Team Space'),
			message: localize('meetings.space.disconnectMessage', 'Keep your sign-in key before disconnecting so you can reconnect without another administrator inviting you.'),
			buttons: [
				{ label: localize('meetings.space.copyKey', 'Copy My Sign-in Key'), run: () => 'copy' },
				{ label: localize('meetings.space.disconnectConfirm', 'Disconnect and Forget Saved Account'), run: () => 'disconnect' },
			],
		});
		if (result === 'copy') await this.copySignInKey();
		else if (result === 'disconnect') await this.meetings.disconnectSpace();
	}

	private validateChannelOrSpaceName(value: string): string | undefined {
		const trimmed = value.trim();
		if (!trimmed || trimmed.length > 80 || /[\x00-\x1f\x7f/]/.test(trimmed)) {
			return localize('meetings.space.invalidName', 'Use 1–80 characters without slashes or control characters.');
		}
		return undefined;
	}
}
