import { localize, localize2, onDidChangeLanguage, type ILocalizedString } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import './media/collaborationContribution.css';
import { ToolBar } from '../../../../base/browser/ui/toolbar/toolbar.js';
import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import type { IAction } from '../../../../base/common/actions.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { RoomInvite } from '../../../services/collab/common/collabService.js';
import type { RoomMember } from '../../../services/collab/common/collabService.js';
import type { RoomRole } from '../../../services/collab/common/collabService.js';
import { addDisposableListener, h, fragment as createFragment } from '../../../../base/browser/dom.js';
import type { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';

export type CollaborationToolbarState = 'unavailable' | 'inactive' | 'connecting' | 'connected' | 'resyncRequired' | 'error';

export interface CollaborationStartResult {
	readonly roomId: string;
	readonly principalId: string | undefined;
	readonly canManageMembers: boolean;
}

export interface CollaborationContributionOptions {
	readonly fixedRoom?: () => string | undefined;
	readonly onStart: (roomId: string | undefined) => Promise<CollaborationStartResult>;
	readonly onStop: () => void;
	readonly onInvite: (displayName: string, role: RoomRole) => Promise<RoomInvite>;
	readonly onListMembers: () => Promise<readonly RoomMember[]>;
	readonly onRotateMemberAccessToken: (principalId: string) => Promise<RoomInvite>;
	readonly onRevokeMember: (principalId: string) => Promise<void>;
}

/** Browser contribution that exposes document collaboration without owning state or transport. */
export class CollaborationContribution extends Disposable {
	readonly element: HTMLDivElement;
	private readonly toolbar: ToolBar;
	private readonly status: HTMLSpanElement;
	private readonly invitation: HTMLDivElement;
	private readonly invitationToken: HTMLPreElement;
	private readonly members: HTMLDivElement;
	private readonly memberList: HTMLDivElement;
	private _state: CollaborationToolbarState = 'unavailable';
	private roomId: string | undefined;
	private message: string | ILocalizedString | undefined;
	private invitationText: ILocalizedString | undefined;
	private principalId: string | undefined;
	private canManageMembers = false;
	private startGeneration = 0;
	private readonly memberActionListeners = this._register(new MutableDisposable<DisposableStore>());

	constructor(container: HTMLElement, private readonly options: CollaborationContributionOptions, private readonly dialogs: IDialogService) {
		super();
		const ownerDocument = container.ownerDocument;
		const element = h(ownerDocument, 'div');
		element.className = 'stanza-document-collaboration-toolbar';
		element.hidden = true;
		element.setAttribute('role', 'group');
		this.element = element;
		container.append(element);
		this._register(toDisposable(() => element.remove()));
		this.toolbar = this._register(new ToolBar(element, {
			buttonStyles: defaultButtonStyles,
			contextMenuProvider: emptyCollaborationContextMenuProvider,
			highlightToggledItems: true,
		}));
		this.toolbar.element.classList.add('stanza-document-collaboration-actions');
		this._register(addDisposableListener(this.toolbar.element, 'mousedown', event => event.preventDefault()));
		const status = h(ownerDocument, 'span');
		status.className = 'stanza-document-collaboration-status';
		status.setAttribute('role', 'status');
		this.status = status;
		const invitation = h(ownerDocument, 'div');
		invitation.className = 'stanza-document-collaboration-invitation';
		invitation.hidden = true;
		invitation.setAttribute('role', 'group');
		this.invitation = invitation;
		const invitationToken = h(ownerDocument, 'pre');
		invitationToken.className = 'stanza-document-collaboration-invitation-token';
		invitationToken.tabIndex = 0;
		this.invitationToken = invitationToken;
		const dismissInvitation = h(ownerDocument, 'button');
		dismissInvitation.className = 'stanza-document-collaboration-invitation-dismiss';
		dismissInvitation.type = 'button';
		this._register(addDisposableListener(dismissInvitation, 'click', () => this.clearInvitation()));
		invitation.append(invitationToken, dismissInvitation);
		const members = h(ownerDocument, 'div');
		members.className = 'stanza-document-collaboration-members';
		members.hidden = true;
		members.setAttribute('role', 'group');
		this.members = members;
		const memberList = h(ownerDocument, 'div');
		memberList.className = 'stanza-document-collaboration-member-list';
		memberList.setAttribute('role', 'list');
		this.memberList = memberList;
		members.append(memberList);
		element.append(this.toolbar.element, status, invitation, members);
		const refreshLabels = () => {
			const label = localize('document.collab.group', 'Document collaboration');
			element.setAttribute('aria-label', label);
			this.toolbar.setAriaLabel(label);
			invitation.setAttribute('aria-label', localize('document.collab.invitation', 'Collaboration invitation'));
			invitationToken.setAttribute('aria-label', localize('document.collab.credentials', 'Invitation credentials'));
			if (this.invitationText) invitationToken.textContent = this.invitationText.value;
			dismissInvitation.textContent = localize('document.collab.dismiss', 'Dismiss');
			members.setAttribute('aria-label', localize('document.collab.members', 'Collaboration members'));
			this.render();
		};
		refreshLabels();
		this._register(onDidChangeLanguage(refreshLabels));
	}

	setState(state: CollaborationToolbarState, options: { readonly roomId?: string; readonly message?: string | ILocalizedString; readonly principalId?: string; readonly canManageMembers?: boolean; } = {}): void {
		this.startGeneration += 1;
		this._state = state;
		this.roomId = options.roomId;
		this.message = options.message;
		if (state !== 'connected') {
			this.clearInvitation();
			this.clearMembers();
			this.principalId = undefined;
		}
		if (options.principalId !== undefined) this.principalId = options.principalId;
		if (options.canManageMembers !== undefined) this.canManageMembers = options.canManageMembers;
		else if (state !== 'connected') this.canManageMembers = false;
		this.render();
	}

	private render(): void {
		const connected = this._state === 'connected';
		const busy = this._state === 'connecting';
		const enabled = this._state !== 'unavailable' && !busy;
		this.element.dataset.state = this._state;
		const actions = [createAction(
			connected ? 'stopCollaboration' : 'startCollaboration',
			connected ? localize('document.collab.stop', 'Stop collaborating') : localize('document.collab.start', 'Collaborate'),
			connected ? localize('document.collab.leave', 'Leave this collaboration room') : localize('document.collab.join', 'Create or join a collaboration room'),
			enabled,
			connected,
			() => this.toggle(),
		)];
		if (connected && this.canManageMembers) {
			actions.push(createAction('inviteCollaborator', localize('document.collab.invite', 'Invite collaborator'), localize('document.collab.createInvite', 'Create a room invitation'), true, false, () => this.createInvite()));
			actions.push(createAction('manageCollaborators', localize('document.collab.manage', 'Manage collaborators'), localize('document.collab.manageHint', 'View, rotate, or revoke active room members'), true, false, () => this.manageCollaborators()));
		}
		this.toolbar.setActions(actions);
		this.status.textContent = this.statusText();
	}

	private statusText(): string {
		const message = typeof this.message === 'string' ? this.message : this.message?.value;
		switch (this._state) {
			case 'unavailable': return localize('document.collab.unavailable', 'Collaboration unavailable');
			case 'inactive': return localize('document.collab.inactive', 'Share a room ID to collaborate');
			case 'connecting': return localize('document.collab.connecting', 'Connecting…');
			case 'connected': {
				const connected = this.roomId ? localize('document.collab.room', 'Room: {0}', this.roomId) : localize('document.collab.connected', 'Connected');
				return message ? `${connected} — ${message}` : connected;
			}
			case 'resyncRequired': return this.roomId
				? localize('document.collab.roomStatus', 'Room {0}: {1}', this.roomId, message ?? localize('document.collab.rejoin', 'rejoin required'))
				: message ?? localize('document.collab.resync', 'Collaboration requires a resync');
			case 'error': return this.roomId
				? localize('document.collab.roomStatus', 'Room {0}: {1}', this.roomId, message ?? localize('document.collab.failed', 'collaboration failed'))
				: message ?? localize('document.collab.error', 'Collaboration failed');
		}
	}

	private isCurrentRoom(roomId: string, principalId: string | undefined): boolean {
		return !this.isDisposed && this._state === 'connected' && this.roomId === roomId && this.principalId === principalId;
	}

	private async toggle(): Promise<void> {
		if (this._state === 'connected') {
			this.options.onStop();
			return;
		}
		const generationBeforeInput = this.startGeneration;
		const fixedRoom = this.options.fixedRoom?.();
		const response = fixedRoom ? { confirmed: true, values: [fixedRoom] } : await this.dialogs.input({
			title: localize('document.collab.start', 'Collaborate'),
			message: localize('document.collab.joinPrompt', 'Enter a collaboration room ID to join, or leave it blank to create one.'),
			inputs: [{ value: '' }],
		});
		if (!response.confirmed || this.isDisposed || generationBeforeInput !== this.startGeneration) return;
		const entered = response.values?.[0] ?? '';
		this.setState('connecting');
		const generation = this.startGeneration;
		void this.options.onStart(entered.trim() || undefined).then(
			result => {
				if (this.isDisposed || generation !== this.startGeneration || this._state !== 'connecting') {
					return;
				}
				this.setState('connected', { roomId: result.roomId, principalId: result.principalId, canManageMembers: result.canManageMembers });
			},
			error => {
				if (this.isDisposed || generation !== this.startGeneration || this._state !== 'connecting') {
					return;
				}
				if (isCancellationError(error)) this.setState('inactive');
				else this.setState('error', { message: error instanceof Error ? error.message : localize2('document.collab.startError', 'Collaboration could not be started') });
			},
		);
	}

	private async createInvite(): Promise<void> {
		if (this._state !== 'connected' || !this.roomId || !this.canManageMembers) return;
		const roomId = this.roomId;
		const principalId = this.principalId;
		const response = await this.dialogs.input({
			title: localize('document.collab.invite', 'Invite collaborator'),
			message: localize('document.collab.invitePrompt', 'Enter a collaborator name and role: owner, editor, or viewer.'),
			inputs: [{ placeholder: localize('document.collab.name', 'Name') }, { value: 'editor', placeholder: localize('document.collab.role', 'Role') }],
		});
		if (!response.confirmed || !this.isCurrentRoom(roomId, principalId)) return;
		const displayName = response.values?.[0]?.trim() ?? '';
		const role = this.parseInviteRole(response.values?.[1] ?? '');
		if (!role) return;
		void this.options.onInvite(displayName, role).then(
			invite => {
				if (!this.isCurrentRoom(roomId, principalId)) {
					return;
				}
				this.setState('connected', { roomId, principalId, canManageMembers: true, message: localize2('document.collab.created', 'Invitation created for {0}', invite.displayName) });
				this.showInvitation(invite);
			},
			error => {
				if (!this.isCurrentRoom(roomId, principalId)) {
					return;
				}
				this.setState('connected', {
					roomId,
					principalId,
					canManageMembers: true,
					message: error instanceof Error ? error.message : localize2('document.collab.inviteError', 'Collaboration invitation could not be created'),
				});
			},
		);
	}

	private manageCollaborators(): void {
		if (this._state !== 'connected' || !this.roomId || !this.canManageMembers) return;
		this.refreshMembers();
	}

	private refreshMembers(): void {
		if (this._state !== 'connected' || !this.roomId || !this.canManageMembers) return;
		const roomId = this.roomId;
		const principalId = this.principalId;
		this.members.hidden = false;
		const listeners = new DisposableStore();
		this.memberActionListeners.value = listeners;
		const loading = () => this.memberList.replaceChildren(localize('document.collab.loading', 'Loading collaborators…'));
		loading();
		listeners.add(onDidChangeLanguage(loading));
		void this.options.onListMembers().then(
			members => {
				if (!this.isCurrentRoom(roomId, principalId)) {
					return;
				}
				this.renderMembers(members);
			},
			error => {
				if (!this.isCurrentRoom(roomId, principalId)) {
					return;
				}
				this.setState('connected', {
					roomId,
					principalId,
					canManageMembers: true,
					message: error instanceof Error ? error.message : localize2('document.collab.membersError', 'Collaboration members could not be read'),
				});
			},
		);
	}

	private renderMembers(members: readonly RoomMember[]): void {
		const document = this.element.ownerDocument;
		const fragment = createFragment(document);
		const listeners = new DisposableStore();
		this.memberActionListeners.value = listeners;
		const labels: (() => void)[] = [];
		if (members.length === 0) {
			const empty = h(document, 'div');
			empty.className = 'stanza-document-collaboration-members-empty';
			empty.setAttribute('role', 'listitem');
			labels.push(() => { empty.textContent = localize('document.collab.noMembers', 'No active collaborators'); });
			fragment.append(empty);
		}
		for (const member of members) {
			const item = h(document, 'div');
			item.className = 'stanza-document-collaboration-member';
			item.setAttribute('role', 'listitem');
			item.dataset.principalId = member.principalId;
			const identity = h(document, 'span');
			identity.className = 'stanza-document-collaboration-member-identity';
			identity.textContent = member.displayName;
			const details = h(document, 'span');
			details.className = 'stanza-document-collaboration-member-details';
			const actions = h(document, 'span');
			actions.className = 'stanza-document-collaboration-member-actions';
			const rotate = h(document, 'button');
			rotate.type = 'button';
			listeners.add(addDisposableListener(rotate, 'click', () => this.rotateMemberAccessToken(member)));
			actions.append(rotate);
			const revoke = h(document, 'button');
			revoke.type = 'button';
			if (member.principalId === this.principalId) {
				revoke.disabled = true;
			}
			labels.push(() => {
				const role = member.role === 'owner' ? localize('document.collab.owner', 'owner')
					: member.role === 'editor' ? localize('document.collab.editor', 'editor') : localize('document.collab.viewer', 'viewer');
				details.textContent = `${role} · ${member.principalId}`;
				rotate.textContent = localize('document.collab.rotate', 'Rotate token');
				revoke.textContent = localize('document.collab.revoke', 'Revoke');
				if (revoke.disabled) revoke.title = localize('document.collab.self', 'You cannot revoke your own active owner credential');
			});
			listeners.add(addDisposableListener(revoke, 'click', () => this.revokeMember(member)));
			actions.append(revoke);
			item.append(identity, details, actions);
			fragment.append(item);
		}
		const refreshLabels = () => { for (const update of labels) update(); };
		refreshLabels();
		listeners.add(onDidChangeLanguage(refreshLabels));
		this.memberList.replaceChildren(fragment);
	}

	private rotateMemberAccessToken(member: RoomMember): void {
		if (this._state !== 'connected' || !this.roomId || !this.canManageMembers) return;
		const roomId = this.roomId;
		const principalId = this.principalId;
		void this.options.onRotateMemberAccessToken(member.principalId).then(
			invite => {
				if (!this.isCurrentRoom(roomId, principalId)) {
					return;
				}
				this.setState('connected', { roomId, principalId, canManageMembers: true, message: localize2('document.collab.rotated', 'Access token rotated for {0}', invite.displayName) });
				this.showInvitation(invite);
				this.refreshMembers();
			},
			error => {
				if (!this.isCurrentRoom(roomId, principalId)) {
					return;
				}
				this.setState('connected', {
					roomId,
					principalId,
					canManageMembers: true,
					message: error instanceof Error ? error.message : localize2('document.collab.rotateError', 'Collaboration credential could not be rotated'),
				});
			},
		);
	}

	private async revokeMember(member: RoomMember): Promise<void> {
		if (this._state !== 'connected' || !this.roomId || !this.canManageMembers || member.principalId === this.principalId) return;
		const roomId = this.roomId;
		const principalId = this.principalId;
		const decision = await this.dialogs.confirm({ message: localize('document.collab.confirmRevoke', "Revoke {0}'s room access?", member.displayName) });
		if (!decision.confirmed || !this.isCurrentRoom(roomId, principalId)) return;
		void this.options.onRevokeMember(member.principalId).then(
			() => {
				if (!this.isCurrentRoom(roomId, principalId)) {
					return;
				}
				this.setState('connected', { roomId, principalId, canManageMembers: true, message: localize2('document.collab.revoked', 'Access revoked for {0}', member.displayName) });
				this.refreshMembers();
			},
			error => {
				if (!this.isCurrentRoom(roomId, principalId)) {
					return;
				}
				this.setState('connected', {
					roomId,
					principalId,
					canManageMembers: true,
					message: error instanceof Error ? error.message : localize2('document.collab.revokeError', 'Collaboration member could not be revoked'),
				});
			},
		);
	}

	private parseInviteRole(entered: string): RoomRole | undefined {
		const role = entered.trim().toLowerCase();
		if (role === 'owner' || role === 'editor' || role === 'viewer') return role;
		if (this.roomId) this.setState('connected', { roomId: this.roomId, principalId: this.principalId, canManageMembers: true, message: localize2('document.collab.invalidRole', 'Collaboration role must be owner, editor, or viewer') });
		return undefined;
	}

	private showInvitation(invite: RoomInvite): void {
		this.invitationText = localize2('document.collab.token', 'Room ID: {0}\nAccess token: {1}', invite.roomId, invite.accessToken);
		this.invitationToken.textContent = this.invitationText.value;
		this.invitation.hidden = false;
	}

	private clearInvitation(): void {
		this.invitationText = undefined;
		this.invitationToken.textContent = '';
		this.invitation.hidden = true;
	}

	private clearMembers(): void {
		this.memberActionListeners.clear();
		this.memberList.replaceChildren();
		this.members.hidden = true;
	}
}

function createAction(id: string, label: string, tooltip: string, enabled: boolean, checked: boolean, run: () => void): IAction {
	return { id, label, tooltip, icon: Lxicon.collab, enabled, checked, run };
}

const emptyCollaborationContextMenuProvider: IContextMenuProvider = {
	showContextMenu(): never {
		throw new Error('Document collaboration toolbar does not define secondary actions');
	},
};
