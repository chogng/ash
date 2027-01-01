import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { ScreenVideo } from '../../../../platform/call/browser/screenVideo.js';
import { ICallService, type CallDocument, type ScreenFrame, type ScreenSource } from '../../../../platform/call/common/callService.js';
import { Disposable, DisposableMap, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import type { IProgressIndicator } from '../../../../platform/progress/common/progress.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { DocumentTypes, isCollabEditor } from '../../../services/documentEditor/common/documentTypes.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { MeetingWidget } from './meetingWidget.js';
import { roomSettingsTitle } from './meetingPermissions.js';
import './media/call.css';

export const CallsFocusedContext = new RawContextKey<boolean>('callsFocused', false);

export class CallWidget extends Disposable {
	readonly element: HTMLElement;
	private readonly connectionProgress = this._register(new MutableDisposable());
	private readonly statusDomNode: HTMLDivElement;
	private readonly actionsDomNode: HTMLDivElement;
	private readonly formDomNode: HTMLFormElement;
	private readonly roomSettings: HTMLDetailsElement;
	private readonly modeDomNode: HTMLSelectElement;
	private readonly urlDomNode: HTMLInputElement;
	private readonly credentialDomNode: HTMLInputElement;
	private readonly participantsDomNode: HTMLUListElement;
	private readonly invitationDomNode: HTMLTextAreaElement;
	private readonly sourcePickerDomNode: HTMLDivElement;
	private readonly sourceDomNode: HTMLSelectElement;
	private readonly screensDomNode: HTMLDivElement;
	private readonly screenStatusDomNode: HTMLDivElement;
	private readonly screens = this._register(new DisposableMap<string, SharedScreen>());
	private readonly documentsDomNode: HTMLUListElement;
	private readonly documents = this._register(new DisposableMap<string, CallDocumentItem>());
	private sources: readonly ScreenSource[] = [];
	private readonly buttons = new Map<string, HTMLButtonElement>();
	private working = false;

	constructor(
		container: HTMLElement,
		private readonly progress: IProgressIndicator | undefined,
		@ICallService private readonly calls: ICallService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IEditorService private readonly editors: IEditorService,
		@IQuickInputService quickInput: IQuickInputService,
	) {
		super();
		const document = container.ownerDocument;
		const title = localize('collaboration.calls', 'Calls');
		this.element = h(document, 'section', { className: 'ash-call', attributes: { 'aria-label': title }, properties: { tabIndex: -1 } });
		this.element.append(h(document, 'h2', { className: 'call-section-title' }, title));
		container.append(this.element);
		this._register(toDisposable(() => this.element.remove()));
		this.statusDomNode = h(document, 'div');
		this.statusDomNode.setAttribute('role', 'status');
		this.formDomNode = h(document, 'form');
		this.modeDomNode = h(document, 'select');
		for (const [value, label] of [['local', localize('call.mode.local', 'Create on this computer')], ['server', localize('call.mode.server', 'Create on a server')], ['invitation', localize('call.mode.invitation', 'Join with an invitation')]]) {
			const option = h(document, 'option');
			option.value = value!;
			option.textContent = label!;
			this.modeDomNode.append(option);
		}
		this.field(this.formDomNode, localize('call.mode', 'Call'), this.modeDomNode);
		this.urlDomNode = h(document, 'input');
		this.urlDomNode.type = 'url';
		this.field(this.formDomNode, localize('call.server', 'Server address'), this.urlDomNode);
		this.credentialDomNode = h(document, 'input');
		this.credentialDomNode.type = 'password';
		this.credentialDomNode.autocomplete = 'off';
		this.field(this.formDomNode, localize('call.credential', 'Administrator key or invitation key'), this.credentialDomNode);
		const start = this.button(localize('call.join', 'Join call'), 'start', async () => {
			const type = this.modeDomNode.value;
			await this.calls.start(type === 'local' ? { type } : type === 'server'
				? { type, url: this.urlDomNode.value.trim(), administrator: this.credentialDomNode.value }
				: { type: 'invitation', url: this.urlDomNode.value.trim(), credential: this.credentialDomNode.value });
			this.credentialDomNode.value = '';
		});
		this.formDomNode.append(start);
		this._register(addDisposableListener(this.formDomNode, 'submit', event => { event.preventDefault(); start.click(); }));
		this._register(addDisposableListener(this.modeDomNode, 'change', () => this.render()));
		const actions = this.actionsDomNode = h(document, 'div');
		actions.className = 'call-actions';
		actions.append(
			this.button(localize({ bundle: 'ash.workbench', key: 'call.document.link' }, 'Link current document'), 'link-document', () => this.linkCurrentDocument()),
			this.button(localize('call.share', 'Share screen'), 'share', async () => {
				this.sources = await this.calls.screenSources();
				if (this.isDisposed || this.calls.state?.connection !== 'connected') { return; }
				this.sourceDomNode.replaceChildren(...this.sources.map((source, index) => {
					const option = h(document, 'option');
					option.value = String(index);
					option.textContent = localize('call.sourceDescription', '{0}: {1} ({2} × {3})', source.target.type === 'display' ? localize('call.display', 'Display') : localize('call.window', 'Window'), source.title, source.width, source.height);
					return option;
				}));
				if (!this.sources.length) { throw new Error(localize('call.noSources', 'No displays or windows are available to share.')); }
				this.sourcePickerDomNode.hidden = false;
			}),
			this.button(localize('call.stopShare', 'Stop sharing'), 'stop-share', () => this.calls.stopScreenShare()),
			this.button(localize('call.unmute', 'Unmute microphone'), 'mute', () => this.calls.mute(!this.calls.state?.muted)),
			this.button(localize('call.stopListening', 'Stop listening'), 'deafen', () => this.calls.deafen(!this.calls.state?.deafened)),
			this.button(localize('call.device', 'Use microphone on this device'), 'device', () => this.calls.selectDevice()),
			this.button(localize('call.invite', 'Invite speaker'), 'invite', async () => {
				const invitation = await this.calls.invite();
				this.invitationDomNode.value = `${invitation.url}\n${invitation.credential}`;
				this.invitationDomNode.hidden = false;
				this.invitationDomNode.focus();
				this.invitationDomNode.select();
			}),
			this.button(localize('call.leave', 'Leave call'), 'leave', () => this.calls.leave()),
			this.button(localize('call.end', 'End for everyone'), 'end', () => this.calls.end()),
		);
		this.sourcePickerDomNode = h(document, 'div');
		this.sourcePickerDomNode.className = 'call-source-picker';
		this.sourcePickerDomNode.hidden = true;
		this.sourceDomNode = h(document, 'select');
		this.field(this.sourcePickerDomNode, localize('call.source', 'Display or window to share'), this.sourceDomNode);
		const rate = h(document, 'select');
		for (const fps of [30, 60, 120]) {
			const option = h(document, 'option');
			option.value = String(fps);
			option.textContent = fps === 120 ? localize('call.fpsExperimental', '120 FPS (experimental)') : fps + ' FPS';
			option.selected = fps === 60;
			rate.append(option);
		}
		this.field(this.sourcePickerDomNode, localize('call.frameRate', 'Maximum frame rate'), rate);
		this.sourcePickerDomNode.append(
			this.button(localize('call.startShare', 'Start sharing'), 'start-share', async () => {
				const source = this.sources[Number(this.sourceDomNode.value)];
				if (!source) { throw new Error(localize('call.chooseSource', 'Choose a display or window.')); }
				await this.calls.shareScreen(source.target, Number(rate.value));
				this.sourcePickerDomNode.hidden = true;
			}),
			this.button(localize('call.cancelShare', 'Cancel sharing'), 'cancel-share', async () => { this.sourcePickerDomNode.hidden = true; }),
		);
		this._register(addDisposableListener(this.sourcePickerDomNode, 'keydown', event => {
			if (event.key === 'Escape') {
				event.preventDefault();
				this.sourcePickerDomNode.hidden = true;
				this.buttons.get('share')?.focus();
			}
		}));
		this.screenStatusDomNode = h(document, 'div');
		this.screenStatusDomNode.className = 'call-screen-status';
		this.screenStatusDomNode.setAttribute('aria-live', 'polite');
		this.screensDomNode = h(document, 'div');
		this.screensDomNode.className = 'call-screens';
		this.screensDomNode.setAttribute('aria-label', localize('call.screens', 'Shared screens'));
		this.invitationDomNode = h(document, 'textarea');
		this.invitationDomNode.readOnly = true;
		this.invitationDomNode.hidden = true;
		this.invitationDomNode.setAttribute('aria-label', localize('call.invitation', 'Invitation server address and key'));
		this.participantsDomNode = h(document, 'ul');
		this.participantsDomNode.setAttribute('aria-label', localize('call.people', 'People in this call'));
		this.documentsDomNode = h(document, 'ul');
		this.documentsDomNode.setAttribute('aria-label', localize({ bundle: 'ash.workbench', key: 'call.document.list' }, 'Documents shared in this call'));
		const meeting = this._register(new MeetingWidget(document, calls, quickInput));
		this.roomSettings = h(document, 'details', {}, h(document, 'summary', {}, roomSettingsTitle()), meeting.roomSettings.element);
		this.element.append(this.statusDomNode, this.formDomNode, actions, this.roomSettings, meeting.element, this.documentsDomNode, this.sourcePickerDomNode, this.screenStatusDomNode, this.screensDomNode, this.invitationDomNode, this.participantsDomNode);
		this._register(calls.onDidChange(() => this.render()));
		this._register(calls.onDidChangeScreens(() => this.renderScreens()));
		this.render();
		this.renderScreens();
	}

	public focus(): void {
		const target = this.formDomNode.hidden ? this.buttons.get('leave')! : this.modeDomNode;
		(target.disabled ? this.element : target).focus();
		if (this.configuration.getValue<boolean>('accessibility.verbosity.calls')) {
			this.statusDomNode.textContent = this.statusDomNode.textContent + ' ' + localize('call.helpHint', 'Use Tab to navigate and Alt+F1 for help.');
		}
	}

	public getAccessibleContent(): string {
		return [this.statusDomNode.textContent, this.participantsDomNode.textContent, this.documentsDomNode.textContent, this.screenStatusDomNode.textContent].filter(Boolean).join('\n');
	}

	private field(container: HTMLElement, name: string, control: HTMLElement): void {
		const label = h(container.ownerDocument, 'label');
		const text = h(container.ownerDocument, 'span');
		text.textContent = name;
		control.setAttribute('aria-label', name);
		label.append(text, control);
		container.append(label);
	}

	private button(label: string, id: string, action: () => Promise<void>): HTMLButtonElement {
		const button = h(this.element.ownerDocument, 'button');
		button.type = 'button';
		button.textContent = label;
		this.buttons.set(id, button);
		this._register(addDisposableListener(button, 'click', () => {
			if (this.working) { return; }
			this.working = true;
			this.render();
			void action().then(() => {
				this.working = false;
				if (this.isDisposed) { return; }
				this.render();
				if (id === 'start' && this.formDomNode.hidden) { this.buttons.get('leave')?.focus(); }
				else if (id === 'share' && !this.sourcePickerDomNode.hidden) { this.sourceDomNode.focus(); }
				else if (id === 'start-share') { this.buttons.get('stop-share')?.focus(); }
				else if (id === 'cancel-share' || id === 'stop-share') { this.buttons.get('share')?.focus(); }
				else if (!button.disabled && !button.hidden) { button.focus(); }
			}, error => {
				this.working = false;
				if (this.isDisposed) { return; }
				this.render();
				button.focus();
				this.statusDomNode.textContent = error instanceof Error ? error.message : localize('call.failed', 'Could not update the call.');
			});
		}));
		return button;
	}

	private render(): void {
		const connectionLabels = {
			connecting: localize('call.connecting', 'Connecting'), connected: localize('call.connected', 'Connected'),
			reconnecting: localize('call.reconnecting', 'Reconnecting'), ended: localize('call.ended', 'Call ended'), failed: localize('call.connectionFailed', 'Connection failed'),
		};
		const state = this.calls.state;
		const connecting = state?.connection === 'connecting' || state?.connection === 'reconnecting';
		if (connecting && this.progress && !this.connectionProgress.value) {
			const progress = this.progress.show(true, 150);
			this.connectionProgress.value = toDisposable(() => progress.done());
		} else if (!connecting) this.connectionProgress.clear();
		const active = !!state && !['ended', 'failed'].includes(state.connection);
		const local = this.modeDomNode.value === 'local';
		this.urlDomNode.parentElement!.hidden = local;
		this.credentialDomNode.parentElement!.hidden = local;
		this.formDomNode.hidden = active;
		this.roomSettings.hidden = !(state?.connection === 'connected' && state.channelId && state.canManage && this.calls.meeting);
		if (this.roomSettings.hidden) this.roomSettings.open = false;
		this.actionsDomNode.hidden = !active;
		this.buttons.get('start')!.textContent = this.modeDomNode.value === 'invitation' ? localize('call.join', 'Join call') : localize('call.create', 'Create call');
		if (state?.error && (state.connection === 'connected' || state.connection === 'reconnecting')) {
			// During an active call, the backend uses this error for a failed screen share.
			this.statusDomNode.textContent = localize('call.screenShareStopped', 'Screen sharing stopped: {0}', state.error);
		} else {
			this.statusDomNode.textContent = state?.error ?? (state ? localize('call.state', '{0} · {1}', connectionLabels[state.connection], state.muted ? localize('call.micOff', 'Microphone off') : localize('call.micOn', 'Microphone on')) : localize('call.idle', 'Start a call. Your microphone stays off until you unmute.'));
		}
		for (const [id, button] of this.buttons) {
			button.disabled = this.working || (id === 'start' ? active : !active);
			if (id === 'invite' || id === 'end' || id === 'link-document') { button.hidden = !state?.canManage; }
			if (id === 'invite' && state?.channelId) { button.hidden = true; }
			if (id === 'link-document') { button.disabled ||= state?.connection !== 'connected'; }
			if (id === 'mute') {
				button.textContent = state?.muted !== false ? localize('call.unmute', 'Unmute microphone') : localize('call.mute', 'Mute microphone');
				button.disabled ||= !state?.microphoneAllowed;
				button.setAttribute('aria-pressed', String(!state?.muted && active));
			}
			if (id === 'deafen') { button.textContent = state?.deafened ? localize('call.resumeListening', 'Resume listening') : localize('call.stopListening', 'Stop listening'); }
			if (id === 'share' || id === 'start-share') { button.disabled ||= !state?.screenAllowed || state.connection !== 'connected'; }
			if (id === 'share') { button.hidden = !!state?.screenSharing; }
			if (id === 'stop-share') { button.hidden = !state?.screenSharing; }
		}
		if (!active || state?.connection !== 'connected' || !state.screenAllowed) { this.sourcePickerDomNode.hidden = true; }
		this.renderScreens();
		this.renderDocuments();
		if (!active) { this.invitationDomNode.value = ''; this.invitationDomNode.hidden = true; }
		const people = active ? state.participants : [];
		this.participantsDomNode.hidden = !people.length;
		const document = this.element.ownerDocument;
		this.participantsDomNode.replaceChildren(...people.map((person, index) => {
			const item = h(document, 'li');
			const name = person.name?.trim() || localize('call.participant', 'Participant {0}', index + 1);
			item.textContent = person.id.startsWith('meeting-') ? localize('meeting.assistant', 'Meeting assistant · listen only') : person.muted ? localize('call.participantMuted', '{0} · microphone off', name) : name;
			return item;
		}));
	}

	private async linkCurrentDocument(): Promise<void> {
		const active = this.editors.activeEditor;
		const pane = this.editors.visibleEditorPanes.find(pane => pane.workingCopy?.resource.toString() === active?.resource.toString());
		const document = isCollabEditor(pane) ? pane.getCollaborationDocument() : undefined;
		if (!document) {
			throw new Error(localize({ bundle: 'ash.workbench', key: 'call.document.startFirst' }, 'Start remote collaboration in the active document editor before linking it to this call.'));
		}
		await this.calls.shareDocument({ ...document, title: active?.label || document.title });
	}

	private async openDocument(document: CallDocument): Promise<void> {
		const resource = URI.from({ scheme: 'untitled', path: `/call-document/${generateUuid()}` });
		if (!DocumentTypes.find({ resource, contentType: document.contentType })) {
			throw new Error(localize({ bundle: 'ash.workbench', key: 'call.document.unavailable' }, 'Enable an editor for this document format before opening it.'));
		}
		await this.editors.openEditor({ resource, contentType: document.contentType, label: document.title });
		if (this.isDisposed) return;
		const pane = this.editors.visibleEditorPanes.find(pane => pane.workingCopy?.resource.toString() === resource.toString());
		if (!isCollabEditor(pane)) {
			throw new Error(localize({ bundle: 'ash.workbench', key: 'call.document.unavailable' }, 'Enable an editor for this document format before opening it.'));
		}
		await pane.joinCollaborationDocument(document);
	}

	private renderDocuments(): void {
		const state = this.calls.state;
		const active = state?.connection === 'connected';
		const documents = state && !['ended', 'failed'].includes(state.connection) ? state.documents : [];
		const keys = new Set(documents.map(document => JSON.stringify([document.serverUrl, document.roomId])));
		for (const [key] of this.documents) {
			if (!keys.has(key)) this.documents.deleteAndDispose(key);
		}
		for (const document of documents) {
			const key = JSON.stringify([document.serverUrl, document.roomId]);
			let item = this.documents.get(key);
			if (!item) {
				item = new CallDocumentItem(this.documentsDomNode, async (document, remove) => {
					if (this.working) return;
					this.working = true;
					this.render();
					let failure: string | undefined;
					try {
						if (remove) await this.calls.unshareDocument(document);
						else await this.openDocument(document);
					} catch (error) {
						if (!isCancellationError(error)) failure = error instanceof Error ? error.message : localize({ bundle: 'ash.workbench', key: 'call.document.failed' }, 'Could not open the shared document.');
					} finally {
						this.working = false;
						if (!this.isDisposed) {
							this.render();
							if (failure) this.statusDomNode.textContent = failure;
							if (remove) this.buttons.get('link-document')?.focus();
						}
					}
				});
				this.documents.set(key, item);
			}
			item.update(document, !!state?.canManage, !active || this.working);
		}
	}

	private renderScreens(): void {
		const frames = this.calls.screens;
		const activeIds = new Set(frames.map(frame => frame.trackId));
		for (const [id] of this.screens) { if (!activeIds.has(id)) { this.screens.deleteAndDispose(id); } }
		for (const frame of frames) {
			let screen = this.screens.get(frame.trackId);
			if (!screen) {
				screen = new SharedScreen(this.screensDomNode);
				this.screens.set(frame.trackId, screen);
			}
			const index = this.calls.state?.participants.findIndex(person => person.id === frame.participantId) ?? -1;
			const person = index < 0 ? undefined : this.calls.state?.participants[index];
			screen.update(frame, index < 0 ? localize('call.screen', 'Shared screen') : localize('call.participantScreen', '{0} shared screen', person?.name?.trim() || localize('call.participant', 'Participant {0}', index + 1)));
		}
		const status = this.calls.screenError ?? (this.calls.state?.screenSharing ? localize('call.sharing', 'You are sharing your screen.') : frames.length ? localize('call.screenCount', '{0} shared screens.', frames.length) : '');
		if (this.screenStatusDomNode.textContent !== status) { this.screenStatusDomNode.textContent = status; }
	}
}

class CallDocumentItem extends Disposable {
	private document: CallDocument | undefined;
	private readonly label: HTMLSpanElement;
	private readonly open: HTMLButtonElement;
	private readonly remove: HTMLButtonElement;

	constructor(container: HTMLElement, run: (document: CallDocument, remove: boolean) => Promise<void>) {
		super();
		const item = h(container.ownerDocument, 'li');
		item.className = 'call-document';
		this.label = h(container.ownerDocument, 'span');
		this.open = h(container.ownerDocument, 'button');
		this.remove = h(container.ownerDocument, 'button');
		this.open.type = this.remove.type = 'button';
		this.open.textContent = localize({ bundle: 'ash.workbench', key: 'call.document.open' }, 'Open document');
		this.remove.textContent = localize({ bundle: 'ash.workbench', key: 'call.document.remove' }, 'Unlink document');
		this._register(addDisposableListener(this.open, 'click', () => { if (this.document) void run(this.document, false); }));
		this._register(addDisposableListener(this.remove, 'click', () => { if (this.document) void run(this.document, true); }));
		item.append(this.label, this.open, this.remove);
		container.append(item);
		this._register(toDisposable(() => item.remove()));
	}

	update(document: CallDocument, canManage: boolean, disabled: boolean): void {
		this.document = document;
		this.label.textContent = document.title;
		this.open.setAttribute('aria-label', localize({ bundle: 'ash.workbench', key: 'call.document.openNamed' }, 'Open {0}', document.title));
		this.remove.setAttribute('aria-label', localize({ bundle: 'ash.workbench', key: 'call.document.removeNamed' }, 'Unlink {0}', document.title));
		this.remove.hidden = !canManage;
		this.open.disabled = this.remove.disabled = disabled;
	}
}

class SharedScreen extends Disposable {
	private readonly imageDomNode: HTMLImageElement;
	private readonly canvas: HTMLCanvasElement;
	private readonly video = this._register(new MutableDisposable<ScreenVideo>());
	private readonly captionDomNode: HTMLElement;
	private readonly imageUrl = this._register(new MutableDisposable());
	private frame: ScreenFrame | undefined;

	constructor(container: HTMLElement) {
		super();
		const figure = h(container.ownerDocument, 'figure');
		figure.className = 'call-screen';
		this.imageDomNode = h(container.ownerDocument, 'img');
		this.captionDomNode = h(container.ownerDocument, 'figcaption');
		this.canvas = h(container.ownerDocument, 'canvas');
		this.canvas.hidden = true;
		this.canvas.setAttribute('role', 'img');
		figure.append(this.imageDomNode, this.canvas, this.captionDomNode);
		container.append(figure);
		this._register(toDisposable(() => { this.imageDomNode.removeAttribute('src'); figure.remove(); }));
	}

	public update(frame: ScreenFrame, label: string): void {
		if (this.imageDomNode.alt !== label) {
			this.imageDomNode.alt = label;
			this.canvas.setAttribute('aria-label', label);
			this.captionDomNode.textContent = label;
		}
		if (this.frame === frame) { return; }
		this.frame = frame;
		if (frame.chunks) {
			if (!this.video.value) {
				this.imageUrl.clear();
				this.imageDomNode.removeAttribute('src');
				this.imageDomNode.hidden = true;
				this.canvas.hidden = false;
				this.video.value = new ScreenVideo(this.canvas);
			}
			this.video.value.submit(frame.chunks);
			return;
		}
		this.video.clear();
		this.canvas.hidden = true;
		this.imageDomNode.hidden = false;
		const url = URL.createObjectURL(new Blob([frame.data], { type: 'image/jpeg' }));
		this.imageDomNode.src = url;
		this.imageUrl.value = toDisposable(() => URL.revokeObjectURL(url));
	}
}
