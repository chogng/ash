import { channelNotesInput, meetingResource, MEETING_EDITOR_ID } from '../common/collab.js';
import { Emitter } from '../../../../base/common/event.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { ICallService } from '../../../../platform/call/common/callService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import './media/collab.css';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { IsSessionsWindowContext } from '../../../common/contextkeys.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import type { ObjectTreeElement } from '../../../../base/browser/ui/tree/objectTreeModel.js';
import type { IAction } from '../../../../base/common/actions.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { DisposableMap, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { IChannelService, isArchivedDirect, type Channel, type ChannelRole, type ChannelFailure } from '../../../../platform/collab/common/channelService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { localize } from '../../../../nls.js';
import { AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hoverService.js';
import { WorkbenchObjectTree } from '../../../../platform/list/browser/listService.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ViewPane, type IViewPaneOptions } from '../../../browser/parts/views/viewPane.js';
import { MeetingHistory } from '../../call/browser/meetingWidget.js';
import { CallsFocusedContext, CallWidget } from '../../call/browser/callWidget.js';

/** Hosts the channel tree and optional call controls in a single sidebar pane. */
export class CollabViewPane extends ViewPane {
	readonly callControls: CallWidget | undefined;
	private readonly history: MeetingHistory | undefined;
	private readonly busyProgress = this._register(new MutableDisposable());
	private readonly tree: WorkbenchObjectTree<Channel>;
	private readonly search: InputBox;
	private readonly message: HTMLElement;
	private readonly connectionNote: HTMLElement;
	private readonly connectButton: Button;
	private readonly toolbar: WorkbenchToolBar;
	private readonly selectionLabel: HTMLElement;
	private readonly selectionToolbar: WorkbenchToolBar;
	private readonly watching = this._register(new MutableDisposable<IDisposable>());
	private readonly pickerToken = cancelOnDispose(this._store);
	private readonly rowResources = this._register(new DisposableMap<string>());
	private readonly channelService: IChannelService | undefined;
	private readonly callService: ICallService | undefined;
	private get channels(): readonly Channel[] | undefined { return this.channelService?.space?.channels; }
	private get role(): ChannelRole | undefined { const space = this.channelService?.space; return space?.members.find(member => member.id === space.memberId)?.role; }
	private get writable(): boolean { return !!this.channelService && !this.channelService.busy && !this.channelService.error && (this.role === 'owner' || this.role === 'editor'); }
	private selectedId: string | undefined;
	private readonly selection = this._register(new Emitter<string>());
	readonly onDidSelectChannel = this.selection.event;
	private readonly collapsedChannels = new Set<string>();
	private connectionGeneration = 0;
	private resourceBusy = false;
	private resourceError: string | undefined;

	constructor(
		container: HTMLElement, options: IViewPaneOptions,
		@IConfigurationService configuration: IConfigurationService,
		@IAccessibleViewService accessibleView: IAccessibleViewService,
		@IHoverService private readonly hover: IHoverService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IDialogService private readonly dialogs: IDialogService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService contextKeys: IContextKeyService,
	) {
		super(container, { ...options, headerActionsVisibility: 'whenExpanded' });
		this.channelService = instantiation.invokeFunction(accessor => accessor.getOptional(IChannelService));
		this.callService = instantiation.invokeFunction(accessor => accessor.getOptional(ICallService));
		const document = container.ownerDocument;
		this.contentElement.classList.add('ash-collab-content');
		const channels = h(document, 'section', {
			className: 'ash-collaboration',
			attributes: { 'aria-label': localize('collaboration.channels', 'Channels') },
		});
		this.contentElement.append(channels);
		const sessions = contextKeys.getValue(IsSessionsWindowContext.key);
		const label = localize('collaboration.search', 'Search channels');
		this.search = this._register(new InputBox(channels, {
			type: 'search', placeholder: label, ariaLabel: label,
			presentation: sessions ? 'search' : 'default',
		}));
		if (!sessions) this.search.inputElement.classList.add('collaboration-search');
		this.connectionNote = h(document, 'div');
		this.connectionNote.className = 'collaboration-connection';
		this.connectionNote.setAttribute('role', 'status');
		this.message = h(document, 'div');
		this.message.className = 'collaboration-empty';
		this.message.setAttribute('role', 'status');
		channels.append(this.connectionNote, this.message);
		this.connectButton = this._register(new Button(channels, { ...defaultButtonStyles, presentation: 'secondary', label: localize('collaboration.connect', 'Connect Channels') }));
		this.connectButton.element.classList.add('collaboration-connect-button');
		this.connectButton.label = localize('collaboration.connect', 'Connect Channels');
		this._register(this.connectButton.onDidClick(() => { void this.connect(); }));
		this.tree = this._register(new WorkbenchObjectTree<Channel>(channels, {
			configurationService: configuration,
			modelOptions: { identityProvider: { getId: channel => channel.id } },
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: channel => channel.name },
			multipleSelectionSupport: false, expandOnlyOnTwistieClick: true, indent: 16,
			getHeight: () => 32,
			onDidRemoveRow: row => this.rowResources.deleteAndDispose(row.dataset.treeId!),
			renderElement: channel => {
				const row = h(document, 'span');
				row.className = 'collaboration-channel';
				row.dataset.channelId = channel.id;
				const icon = h(document, 'span');
				icon.className = 'collaboration-channel-icon';
				icon.textContent = '#';
				icon.setAttribute('aria-hidden', 'true');
				const label = h(document, 'span');
				label.className = 'collaboration-channel-name';
				label.textContent = channel.name;
				row.append(icon, label);
				this.rowResources.set(channel.id, this.hover.setupDelayedHover(row, { content: channel.name }));
				return row;
			},
		}));
		this.tree.domNode.classList.add('collaboration-tree');
		const selection = h(document, 'div');
		selection.className = 'collaboration-selection';
		this.selectionLabel = h(document, 'span');
		this.selectionLabel.className = 'collaboration-selection-label';
		selection.append(this.selectionLabel);
		this.selectionToolbar = this._register(new WorkbenchToolBar(selection, menus, { ariaLabel: localize('collaboration.channelActions', 'Channel Actions') }));
		channels.append(selection);
		if (this.callService) {
			const editors = instantiation.invokeFunction(accessor => accessor.getOptional(IEditorService));
			this.history = this._register(new MeetingHistory(document, this.callService, editors ? (ref, entry) => {
				const space = this.channelService?.space;
				if (!space || space.id !== ref.spaceId || space.serverUrl !== ref.serverUrl) return;
				const resource = meetingResource(space, ref.channelId, entry.id);
				void editors.openEditor({ resource, editorId: MEETING_EDITOR_ID, label: localize('meeting.editor', 'Meeting notes'), showBreadcrumbs: false },
					{ pinned: true, revealIfOpened: true }).catch(() => {
						if (this.isDisposed) return;
						this.resourceError = localize('meeting.failed', 'Meeting unavailable.');
						this.render();
					});
			} : undefined));
			channels.append(this.history.element);
			this.callControls = this._register(instantiation.createInstance(CallWidget, this.contentElement, this.getProgressIndicator()));
			const callContext = this._register(contextKeys.createScoped(this.callControls.element));
			CallsFocusedContext.bindTo(callContext).set(true);
		}
		this._register(hover.setupDelayedHover(this.selectionLabel, () => ({ content: this.selectionLabel.textContent ?? '' }), { appearance: { compact: true } }));
		this.toolbar = this._register(new WorkbenchToolBar(this.headerActionsElement, menus, { ariaLabel: localize('collaboration.actions', 'Channels Actions') }));
		this._register(this.tree.onDidChangeSelection(({ elements, browserEvent }) => {
			if (!browserEvent) return;
			this.history?.clear();
			this.selectedId = elements[0]?.id;
			this.updateActions();
			if (this.selectedId) this.selection.fire(this.selectedId);
		}));
		this._register(this.tree.onDidChangeCollapseState(({ element, collapsed, browserEvent }) => {
			if (!browserEvent || this.search.value.trim()) return;
			if (collapsed) this.collapsedChannels.add(element.id); else this.collapsedChannels.delete(element.id);
		}));
		this._register(addDisposableListener(this.search.inputElement, 'input', () => this.render()));
		this._register(addDisposableListener(this.search.inputElement, 'keydown', event => {
			if (event.key === 'Escape' && this.search.value) { event.preventDefault(); event.stopPropagation(); this.search.value = ''; this.render(); }
			if (event.key === 'ArrowDown') { event.preventDefault(); this.focusTree(); }
		}));
		this._register(addDisposableListener(this.tree.element, 'contextmenu', event => {
			const row = (event.target as HTMLElement).closest<HTMLElement>('[data-channel-id]');
			const id = row?.dataset.channelId ?? this.tree.focus?.id;
			if (id) { event.preventDefault(); this.showChannelMenu(id, false); }
		}));
		this._register(addDisposableListener(this.tree.element, 'dblclick', event => {
			const id = (event.target as HTMLElement).closest<HTMLElement>('[data-channel-id]')?.dataset.channelId;
			if (id && this.canOpenNotes()) void this.openResource(id, 'notes');
		}));
		this._register(addDisposableListener(this.tree.element, 'keydown', event => {
			const id = this.tree.focus?.id;
			if (id && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
				event.preventDefault(); event.stopPropagation(); this.showChannelMenu(id, true);
			} else if (id && event.key === 'Enter' && this.canOpenNotes()) {
				event.preventDefault(); event.stopPropagation(); void this.openResource(id, 'notes');
			} else if (id && event.key === 'F2') {
				event.preventDefault(); event.stopPropagation(); void this.editChannel(id);
			}
		}));
		const updateHint = () => {
			const hint = accessibleView.getOpenAriaHint(AccessibilityVerbositySettingId.Collaboration);
			this.tree.element.setAttribute('aria-label', [localize('collaboration.channels', 'Channels'), hint].filter(Boolean).join('. '));
		};
		this._register(configuration.onDidChangeConfiguration(event => { if (event.affectsConfiguration(AccessibilityVerbositySettingId.Collaboration)) updateHint(); }));
		updateHint();
		if (this.channelService) {
			const identity = () => { const space = this.channelService?.space; return space && JSON.stringify([space.serverUrl, space.id, space.memberId]); };
			let spaceId = identity();
			let revision = this.channelService.space?.revision;
			this._register(this.channelService.onDidChange(() => {
				const space = this.channelService?.space;
				if (identity() !== spaceId || revision !== space?.revision || this.channelService?.error) this.history?.clear();
				if (identity() !== spaceId) { this.connectionGeneration++; this.selectedId = undefined; this.collapsedChannels.clear(); this.search.value = ''; this.resourceError = undefined; }
				if (revision !== undefined && space && identity() === spaceId && space.revision !== revision) status(localize('collaboration.updated', 'Channels and members updated.'));
				spaceId = identity(); revision = space?.revision;
				this.render();
			}));
			this._register(this.onDidChangeVisibility(visible => { if (visible) this.watching.value = this.channelService!.watch(); else this.watching.clear(); }));
		}
		this.render();
	}

	public selectChannel(id: string | undefined): void {
		if (id === this.selectedId || (id && !this.channels?.some(c => c.id === id))) return;
		this.history?.clear();
		this.selectedId = id;
		this.tree.setSelection(id && this.tree.model.has(id) ? [id] : []);
		this.updateActions();
	}

	public override focus(): void { if (this.channels) this.search.focus(); else this.connectButton.focus(); }

	public getAccessibleContent(): string {
		return [localize('collaboration.channels', 'Channels'), this.connectionNote.hidden ? '' : this.connectionNote.textContent,
		this.message.hidden ? '' : this.message.textContent,
		...this.tree.getVisibleElements().map(channel => this.path(channel)),
		this.selectionLabel.textContent,
		...(this.channelService?.space?.members.map(member => `${member.name}: ${this.roleLabel(member.role)}`) ?? [])].filter(Boolean).join('\n');
	}


	private path(channel: Channel): string {
		const parent = this.channels?.find(entry => entry.id === channel.parentId);
		return parent ? `${this.path(parent)} / ${channel.name}` : `# ${channel.name}`;
	}

	private render(): void {
		if (this.channelService?.busy && !this.busyProgress.value) {
			const progress = this.getProgressIndicator().show(true, 150);
			this.busyProgress.value = toDisposable(() => progress.done());
		} else if (!this.channelService?.busy) this.busyProgress.clear();
		const query = this.search.value.trim().toLocaleLowerCase();
		const build = (parentId?: string): ObjectTreeElement<Channel>[] => (this.channels ?? [])
			.filter(channel => channel.parentId === parentId).flatMap(channel => {
				const children = build(channel.id);
				if (query && !channel.name.toLocaleLowerCase().includes(query) && !children.length) return [];
				return [{ element: channel, children, collapsed: !query && this.collapsedChannels.has(channel.id) }];
			});
		const focus = this.tree.focus?.id;
		this.tree.setChildren(build());
		// ObjectTree keeps collapse state for retained identities. Search temporarily
		// expands matching paths, then restores the user's unfiltered view state.
		for (const channel of this.channels ?? []) {
			if (!this.tree.model.has(channel.id)) continue;
			if (!query && this.collapsedChannels.has(channel.id)) this.tree.collapse(channel.id);
			else this.tree.expand(channel.id);
		}
		if (focus && this.tree.model.has(focus)) this.tree.setFocus(focus);
		this.tree.setSelection(this.selectedId && this.tree.model.has(this.selectedId) ? [this.selectedId] : []);
		this.search.element.hidden = !this.channels;
		this.connectionNote.hidden = !this.channels && !this.channelService?.error;
		const space = this.channelService?.space;
		this.connectionNote.textContent = this.resourceError ?? (this.channelService?.error ? this.errorText(this.channelService.error)
			: space ? localize('collaboration.connection', '{0} · {1} · {2} members', space.name, this.roleLabel(this.role!), space.members.length) : '');
		this.connectButton.enabled = !!this.channelService && !this.channelService.busy;
		this.connectButton.element.hidden = !!this.channels;
		this.tree.domNode.hidden = !this.tree.getVisibleElements().length;
		this.message.hidden = !this.tree.domNode.hidden;
		this.message.textContent = !this.channels
			? this.channelService ? localize('collaboration.connectHelp', 'Connect to a collaboration server to create a space or join with an invitation.') : localize('collaboration.unavailable', 'Channels require a connected Ash backend.')
			: query ? localize('collaboration.noResults', 'No matching channels. Try another search.')
				: localize('collaboration.empty', 'No channels yet. Create a channel to get started.');
		this.updateActions();
	}

	private action(id: string, label: string, run: () => void | Promise<void>): IAction { return { id, label, tooltip: label, enabled: this.writable, run }; }

	private channelActions(id: string): IAction[] {
		if (this.channels?.some(channel => channel.id === id && channel.direct)) return this.resourceActions(id);
		return [
			...this.resourceActions(id),
			...(this.channels?.find(c => c.id === id)?.memberIds ? [] : [this.action('collaboration.newChild', localize('collaboration.newChild', 'New Subchannel'), () => this.editChannel(undefined, id))]),
			this.action('collaboration.rename', localize('collaboration.rename', 'Rename Channel'), () => this.editChannel(id)),
			this.action('collaboration.remove', localize('collaboration.remove', 'Remove Channel and Subchannels'), async () => {
				const channel = this.channels?.find(entry => entry.id === id);
				if (!channel || !this.writable) return;
				const generation = this.connectionGeneration;
				const { confirmed } = await this.dialogs.confirm({
					custom: true, destructive: true,
					message: localize('collaboration.confirmRemove', 'Remove {0} and all subchannels?', channel.name),
					detail: localize('collaboration.removeHelp', 'These channels and their messages will be deleted for everyone in the space.'),
					primaryButton: localize('collaboration.removeChannel', 'Remove Channel'),
				});
				if (!confirmed || this.isDisposed || generation !== this.connectionGeneration || !this.writable) return;
				await this.channelService?.edit({ type: 'remove', channelId: id });
				if (this.isDisposed || generation !== this.connectionGeneration) return;
				this.selectedId = channel.parentId; this.render(); this.focusTree();
			}),
		];
	}

	private canOpenNotes(): boolean {
		return this.instantiation.invokeFunction(accessor => !!accessor.getOptional(IEditorService));
	}

	private resourceActions(id: string): IAction[] {
		const channel = this.channels?.find(channel => channel.id === id);
		const enabled = !!this.channelService?.space && !this.channelService.error && !this.channelService.busy && !this.resourceBusy;
		const calls = this.callService;
		return [
			{ ...this.action('collaboration.notes', localize('collaboration.notes', 'Open channel notes'), () => this.openResource(id, 'notes')), enabled: enabled && this.canOpenNotes(), icon: Lxicon.fileText },
			{ ...this.action('collaboration.meetings', localize('meeting.history', 'Meeting history'), () => this.openResource(id, 'history')), enabled: enabled && !!calls?.meetingHistory, icon: Lxicon.clockface },
			{ ...this.action('collaboration.call', localize('collaboration.call', 'Join or start channel call'), () => this.openResource(id, 'call')), enabled: enabled && !!calls && calls.canStart !== false && !(channel && isArchivedDirect(channel)), tooltip: calls?.canStart === false ? localize('collaboration.desktopCalls', 'Channel calls are available in the desktop app.') : localize('collaboration.call', 'Join or start channel call'), icon: Lxicon.voiceMode },
		];
	}

	public async openResource(id: string, kind: 'notes' | 'call' | 'history'): Promise<void> {
		const service = this.channelService, space = service?.space;
		const channel = space?.channels.find(channel => channel.id === id);
		if (!service || !space || !channel || this.resourceBusy) return;
		const generation = this.connectionGeneration;
		const reference = { spaceId: space.id, channelId: id, serverUrl: space.serverUrl };
		this.resourceBusy = true; this.resourceError = undefined; this.updateActions();
		try {
			if (kind === 'history') {
				await this.history?.open(reference, channel.name);
			} else if (kind === 'call') {
				const calls = this.callService;
				if (!calls || calls.canStart === false) return;
				if (calls.state && calls.state.connection !== 'ended' && calls.state.connection !== 'failed') {
					throw new Error(localize('collaboration.leaveCallFirst', 'Leave the current call before joining a channel call.'));
				}
				const access = await service.call(reference);
				if (this.isDisposed || generation !== this.connectionGeneration) return;
				await calls.start({ type: 'invitation', url: access.serverUrl, credential: access.credential });
				status(localize('collaboration.callJoined', 'Joined the call in {0}.', channel.name));
			} else {
				const editors = this.instantiation.invokeFunction(accessor => accessor.getOptional(IEditorService));
				if (!editors) return;
				await editors.openEditor(channelNotesInput(space, channel), { pinned: true, revealIfOpened: true });
			}
		} catch (error) {
			if (!this.isDisposed && generation === this.connectionGeneration && !isCancellationError(error)) {
				this.resourceError = error instanceof Error ? error.message : localize('collaboration.resourceFailed', 'Could not open the channel resource. Check the collaboration server and its call hosting configuration.');
			}
		} finally {
			this.resourceBusy = false;
			if (!this.isDisposed) this.render();
		}
	}

	private updateActions(): void {
		const service = this.channelService;
		const enabled = !!service && !service.busy;
		const secondary: IAction[] = service ? [
			{ ...this.action('collaboration.refresh', localize('collaboration.refresh', 'Refresh Channels'), () => service.refresh()), enabled },
			{ ...this.action('collaboration.connect', localize('collaboration.connect', 'Connect Channels'), () => this.connect()), enabled },
			{ ...this.action('collaboration.copyKey', localize('collaboration.copyKey', 'Copy My Sign-in Key'), () => this.copyKey()), enabled: enabled && !!service.space },
			{ ...this.action('collaboration.disconnect', localize('collaboration.disconnect', 'Disconnect This Account'), () => this.disconnect()), enabled },
		] : [];
		if (this.channels) secondary.unshift({
			...this.action('collaboration.collapse', localize('collaboration.collapse', 'Collapse All Channels'), () => {
				this.search.value = ''; for (const channel of this.channels ?? []) this.collapsedChannels.add(channel.id); this.render();
			}), enabled: true
		});
		this.toolbar.setActions(this.channels ? [
			{ ...this.action('collaboration.new', localize('collaboration.new', 'New Channel'), () => this.editChannel()), icon: Lxicon.add },
			{ ...this.action('collaboration.members', localize('collaboration.members', 'Members and Permissions'), () => this.members()), enabled, icon: Lxicon.collab },
		] : [], secondary);
		const channel = this.channels?.find(channel => channel.id === this.selectedId);
		this.selectionLabel.parentElement!.hidden = !channel;
		this.selectionLabel.textContent = channel ? this.path(channel) : '';
		const resources = channel ? this.resourceActions(channel.id) : [];
		this.selectionToolbar.setActions(resources, channel ? this.channelActions(channel.id).slice(resources.length) : []);
	}

	private focusTree(): void {
		const first = this.tree.getVisibleElements()[0];
		if (!first) { this.search.focus(); return; }
		const id = this.selectedId && this.tree.model.has(this.selectedId) ? this.selectedId : first.id;
		this.tree.expandTo(id); this.tree.setFocus(id); this.tree.reveal(id); this.tree.domFocus();
	}

	private showChannelMenu(id: string, autoSelectFirstItem: boolean): void {
		this.selectedId = id; this.tree.setSelection([id]); this.tree.setFocus(id); this.updateActions();
		const anchor = this.tree.element.querySelector<HTMLElement>(`[data-channel-id="${id}"]`) ?? this.tree.element;
		this.menus.showContextMenu({
			getAnchor: () => anchor, getActions: () => this.channelActions(id), autoSelectFirstItem,
			onHide: cancelled => { if (cancelled && !this.isDisposed) this.tree.domFocus(); }
		});
	}

	private async editChannel(id?: string, parentId?: string): Promise<void> {
		if (!this.writable || this.channels?.some(c => c.direct && c.id === id)) return;
		const generation = this.connectionGeneration;
		const existing = this.channels?.find(channel => channel.id === id);
		parentId = existing?.parentId ?? parentId;
		const name = await this.quickInput.input({
			title: existing ? localize('collaboration.rename', 'Rename Channel') : parentId ? localize('collaboration.newChild', 'New Subchannel') : localize('collaboration.new', 'New Channel'),
			placeHolder: localize('collaboration.namePrompt', 'Channel name'), value: existing?.name ?? '',
			validateInput: async value => {
				const name = value.trim();
				if (!name || name.length > 80 || /[\r\n\x00-\x1f/]/.test(name)) return localize('collaboration.invalidName', 'Use 1–80 characters without slashes or control characters.');
				if (!existing?.memberIds && this.channels?.some(channel => !channel.memberIds && channel.id !== id && channel.parentId === parentId && channel.name.toLocaleLowerCase() === name.toLocaleLowerCase())) return localize('collaboration.duplicateName', 'A channel with this name already exists here.');
				return undefined;
			},
		});
		if (this.isDisposed || generation !== this.connectionGeneration || !this.channels) return;
		if (name !== undefined) {
			const before = new Set(this.channels.map(channel => channel.id));
			await this.channelService?.edit(existing ? { type: 'rename', channelId: existing.id, name: name.trim() } : { type: 'create', parentId, name: name.trim() });
			if (this.isDisposed || generation !== this.connectionGeneration) return;
			this.selectedId = existing?.id ?? this.channels?.find(channel => !before.has(channel.id))?.id;
			let parent = parentId;
			while (parent) { this.collapsedChannels.delete(parent); parent = this.channels?.find(entry => entry.id === parent)?.parentId; }
			this.search.value = ''; this.render();
			if (this.selectedId && !existing) this.selection.fire(this.selectedId);
		}

		this.focusTree();
	}
	private async copyKey(): Promise<void> {
		const key = await this.channelService?.signInKey();
		if (key && !this.isDisposed) {
			await this.instantiation.invokeFunction(accessor => accessor.get(IClipboardService).writeText(JSON.stringify(key)));
			status(localize('collaboration.keyCopied', 'Sign-in key copied. Keep it privately to reconnect as this member. Use Invite Member for another person.'));
		}
	}
	private async confirmAccountChange(): Promise<boolean> {
		if (!this.channelService?.space) return true;
		const generation = this.connectionGeneration;
		const { result } = await this.dialogs.prompt<'copy' | 'continue'>({
			custom: true,
			title: localize('collaboration.accountChange', 'Change Collab Account'),
			message: localize('collaboration.keepKey', 'Keep your sign-in key before leaving. Without it, you will need another administrator to invite you.'),
			buttons: [
				{ label: localize('collaboration.copyKey', 'Copy My Sign-in Key'), run: () => 'copy' },
				{ label: localize('collaboration.forgetAccount', 'Continue and Forget Saved Account'), run: () => 'continue' },
			],
		});
		if (this.isDisposed || generation !== this.connectionGeneration) return false;
		if (result === 'copy') await this.copyKey();
		return result === 'continue';
	}
	private async disconnect(): Promise<void> {
		if (await this.confirmAccountChange()) await this.channelService?.disconnect();
	}

	private async connect(): Promise<void> {
		const service = this.channelService;
		if (!service || service.busy || !(await this.confirmAccountChange())) return;
		const generation = this.connectionGeneration;
		const { result: mode } = await this.dialogs.prompt<'join' | 'create'>({
			custom: true,
			title: localize('collaboration.connect', 'Connect Channels'),
			message: localize('collaboration.connectHelp', 'Connect to a collaboration server to create a space or join with an invitation.'),
			buttons: [
				{ label: localize('collaboration.join', 'Join with Invitation'), run: () => 'join' },
				{ label: localize('collaboration.createSpace', 'Create Collab Space'), run: () => 'create' },
			],
		});
		if (!mode || this.isDisposed || generation !== this.connectionGeneration) return;
		if (mode === 'join') {
			const invitation = await this.quickInput.input({
				title: localize('collaboration.join', 'Join with Invitation'), password: true,
				placeHolder: localize('collaboration.invitationPrompt', 'Paste the invitation copied by a space administrator'),
				validateInput: async value => this.parseInvitation(value) ? undefined : localize('collaboration.invalidInvitation', 'Paste a complete channel invitation.')
			});
			const parsed = invitation && this.parseInvitation(invitation);
			if (parsed && !this.isDisposed) await service.connect({ type: 'join', ...parsed });
		} else {
			const serverUrl = await this.quickInput.input({
				title: localize('collaboration.server', 'Collab Server'), placeHolder: 'https://collaboration.example.com', value: service.space?.serverUrl,
				validateInput: async value => this.validServer(value) ? undefined : localize('collaboration.invalidServer', 'Use an HTTPS server origin, or HTTP on localhost.')
			});
			if (!serverUrl || this.isDisposed) return;
			const administrator = await this.quickInput.input({ title: localize('collaboration.administrator', 'Server Administrator Credential'), password: true });
			if (!administrator || this.isDisposed) return;
			const name = await this.quickInput.input({ title: localize('collaboration.spaceName', 'Space Name'), validateInput: async value => this.validateName(value) });
			if (!name || this.isDisposed) return;
			const memberName = await this.quickInput.input({ title: localize('collaboration.memberName', 'Your Display Name'), validateInput: async value => this.validateName(value) });
			if (memberName && !this.isDisposed) await service.connect({ type: 'create', serverUrl: serverUrl.trim(), administrator, name: name.trim(), memberName: memberName.trim() });
		}
		if (!this.isDisposed) this.focus();
	}

	private async members(): Promise<void> {
		const service = this.channelService;
		const space = service?.space;
		if (!service || !space || service.busy) return;
		const generation = this.connectionGeneration;
		const owner = this.role === 'owner';
		const items = space.members.map(member => ({ label: member.name, description: this.roleLabel(member.role), id: member.id }));
		if (owner) items.unshift({ label: localize('collaboration.invite', 'Invite Member'), description: '', id: 'invite' });
		const member = await this.quickInput.pick(items, { ariaLabel: localize('collaboration.members', 'Members and Permissions'), placeHolder: localize('collaboration.inheritance', 'Space members can access public channels. Private discussions are limited to their participants.') }, this.pickerToken);
		if (!member || !owner || this.isDisposed || generation !== this.connectionGeneration) return;
		if (member.id === 'invite') {
			const name = await this.quickInput.input({ title: localize('collaboration.invitee', 'Member Display Name'), validateInput: async value => this.validateName(value) });
			if (!name || this.isDisposed || generation !== this.connectionGeneration) return;
			const role = await this.pickRole();
			if (!role || this.isDisposed || generation !== this.connectionGeneration) return;
			const invitation = await service.invite(name.trim(), role);
			if (!invitation || this.isDisposed || generation !== this.connectionGeneration) return;
			const { confirmed } = await this.dialogs.confirm({
				custom: true,
				title: localize('collaboration.invitationReady', 'Invitation for {0}', name.trim()),
				message: localize('collaboration.invitationSecret', 'This invitation grants access. Share it privately with this member.'),
				primaryButton: localize('collaboration.copyInvitation', 'Copy Invitation'),
			});
			if (confirmed && !this.isDisposed && generation === this.connectionGeneration) {
				await this.instantiation.invokeFunction(accessor => accessor.get(IClipboardService).writeText(JSON.stringify(invitation)));
			}
		} else {
			const changeRole = { label: localize('collaboration.changeRole', 'Change Role'), run: () => 'role' as const };
			const remove = { label: localize('collaboration.removeMember', 'Remove Member'), run: () => 'remove' as const };
			const { result: action } = await this.dialogs.prompt({
				custom: true, title: member.label, message: member.description,
				buttons: member.id === space.memberId ? [changeRole] : [changeRole, remove],
			});
			if (!action || this.isDisposed || generation !== this.connectionGeneration) return;
			if (action === 'role') {
				const role = await this.pickRole();
				if (role && !this.isDisposed && generation === this.connectionGeneration) await service.edit({ type: 'setRole', memberId: member.id, role });
			} else {
				const { confirmed } = await this.dialogs.confirm({
					custom: true, destructive: true,
					message: localize('collaboration.confirmMember', 'Revoke access for {0}?', member.label),
					primaryButton: remove.label,
				});
				if (confirmed && !this.isDisposed && generation === this.connectionGeneration && this.role === 'owner') await service.edit({ type: 'removeMember', memberId: member.id });
			}
		}
	}
	private async pickRole(): Promise<ChannelRole | undefined> {
		return (await this.quickInput.pick((['viewer', 'editor', 'owner'] as const).map(role => ({ label: this.roleLabel(role), role })), { ariaLabel: localize('collaboration.role', 'Member Role'), placeHolder: localize('collaboration.roleHelp', 'Viewers read channels; editors change channels; administrators also manage members.') }, this.pickerToken))?.role;
	}
	private roleLabel(role: ChannelRole): string {
		return role === 'owner' ? localize('collaboration.owner', 'Administrator') : role === 'editor' ? localize('collaboration.editor', 'Editor') : localize('collaboration.viewer', 'Viewer');
	}
	private validateName(value: string): string | undefined {
		return !value.trim() || value.trim().length > 80 || /[\x00-\x1f\x7f/]/.test(value) ? localize('collaboration.invalidName', 'Use 1–80 characters without slashes or control characters.') : undefined;
	}
	private validServer(value: string): boolean {
		try { const url = new URL(value.trim()); return (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/'; } catch { return false; }
	}
	private parseInvitation(value: string): { serverUrl: string; credential: string; } | undefined {
		try { const parsed: unknown = JSON.parse(value); if (!parsed || typeof parsed !== 'object' || !('serverUrl' in parsed) || !('credential' in parsed) || typeof parsed.serverUrl !== 'string' || typeof parsed.credential !== 'string' || !this.validServer(parsed.serverUrl) || !/^[0-9a-f]{64}$/i.test(parsed.credential)) return undefined; return { serverUrl: parsed.serverUrl, credential: parsed.credential }; } catch { return undefined; }
	}
	private errorText(error: ChannelFailure): string {
		switch (error) {
			case 'denied': return localize('collaboration.denied', 'Access denied. Your invitation may have been revoked.');
			case 'conflict': return localize('collaboration.conflict', 'Channels or permissions changed. Refresh before trying again.');
			case 'invalid': return localize('collaboration.invalid', 'The change is not allowed. Check names, hierarchy, and that at least one administrator remains.');
			case 'storage': return localize('collaboration.storageError', 'Could not load or save collaboration data. Check the server and secret storage, then retry.');
			case 'transport': return localize('collaboration.transportError', 'Could not reach the collaboration server. Refresh to check whether your change was saved.');
		}
	}

}
