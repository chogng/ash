import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { languagePackCatalog as chineseCatalog } from '../../../../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import { ChannelServiceFixture } from '../../../../../../../../test/fixtures/browser/channelServiceFixture.js';
import { IChannelService, type ChannelRole } from '../../../../../../platform/collab/common/channelService.js';
import { URI } from '../../../../../../base/common/uri.js';
import { IChatService } from '../../../../../services/chat/common/chatService.js';
import { ISessionsManagementService } from '../../../../sessions/common/sessionsManagement.js';
import { ICollabService } from '../../../../../services/collab/common/collabService.js';
import { IWorkingCopyService } from '../../../../../services/workingCopy/common/workingCopyService.js';
import { IDialogService, IFileDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { DialogService } from '../../../../../services/dialogs/common/dialogService.js';
import { DialogHandlerContribution } from '../../../../../browser/parts/dialogs/dialog.web.contribution.js';
import { BrowserDialogHandler } from '../../../../../browser/parts/dialogs/dialogHandler.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import '../../../../../../base/browser/ui/styles.css';
import '../../../../../browser/media/style.css';
import '../../../../../common/theme.js';
import '../../../../../../platform/theme/common/sizes/baseSizes.js';
import { setARIAContainer } from '../../../../../../base/browser/ui/aria/aria.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { localize, setNlsMessages } from '../../../../../../nls.js';
import { IAccessibleViewService, AccessibleViewType } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { MenuService } from '../../../../../../platform/actions/common/menuService.js';
import { IMenuService } from '../../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { ICallService, type CallState, type CallDeployment, type MeetingMinutes, type MeetingAssignment } from '../../../../../../platform/call/common/callService.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { ContextKeyService, IContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextMenuService } from '../../../../../../platform/contextview/browser/contextMenuService.js';
import { ContextViewService } from '../../../../../../platform/contextview/browser/contextViewService.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { HoverService, IHoverService } from '../../../../../../platform/hover/browser/hoverService.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import type { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { BrowserLayoutService, ILayoutService } from '../../../../../../platform/layout/browser/layoutService.js';
import { QuickInputService } from '../../../../../../platform/quickinput/browser/quickInputService.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../../../services/storage/browser/storageService.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { darkColorTheme, lightColorTheme, highContrastDarkColorTheme, highContrastLightColorTheme } from '../../../../../../platform/theme/common/colorTheme.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { WorkbenchContributionsRegistry, WorkbenchPhase } from '../../../../../common/contributions.js';
import { WorkbenchViewRegistry } from '../../../../../common/views.js';
import { FocusedViewContext, IsSessionsWindowContext } from '../../../../../common/contextkeys.js';
import { PaneComposite } from '../../../../../browser/panecomposite.js';
import { ViewDescriptorService } from '../../../../../services/views/browser/viewDescriptorService.js';
import { CHANNELS_VIEW_ID, COLLAB_CONTAINER_ID } from '../../../common/collab.js';
import { CommandService } from '../../../../../services/commands/common/commandService.js';
import type { IResourceEditorInput } from '../../../../../common/editor.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { TestNotificationService } from '../../../../../../../../test/fixtures/browser/notificationFixture.js';
import { IViewsService } from '../../../../../services/views/common/viewsService.js';
import { emptyEditorServiceState } from '../../../../../test/common/testEditorService.js';
import { bindTestColorTheme } from '../../../../../../../../test/fixtures/browser/themeFixture.js';

const parameters = new URLSearchParams(location.search);
if (parameters.get('locale') === 'zh-CN') { setNlsMessages('zh-CN', chineseCatalog.bundles); document.documentElement.lang = 'zh-CN'; }
const { registerCollabViews } = await import('../../../browser/collab.contribution.js');
const resources = new DisposableStore();
const services = resources.add(new InstantiationService());
services.registerInstance(IStorageService, resources.add(new BrowserStorageService({ ownerWindow: window, workspaceId: 'collaboration', flushInterval: 0 })));
const root = document.querySelector<HTMLElement>('#app')!;
setARIAContainer(root);
document.querySelector('#title h1')!.textContent = localize('collaboration.title', 'Collab');
const configuration = resources.add(new InMemoryConfigurationService());
services.registerInstance(IConfigurationService, configuration);
const context = resources.add(new ContextKeyService());
services.registerInstance(IContextKeyService, context);
if (parameters.has('sessions')) {
	await import('../../../../sessions/common/theme.js');
	await import('../../../../../../sessions/browser/media/style.css');
	IsSessionsWindowContext.bindTo(context).set(true);
	root.classList.add('ash-sessions-window');
}
services.registerInstance(ILayoutService, resources.add(new BrowserLayoutService({ root })));
const theme = resources.add(new TestThemeService(({ dark: darkColorTheme, hcDark: highContrastDarkColorTheme, hcLight: highContrastLightColorTheme } as const)[parameters.get('theme') as 'dark'] ?? lightColorTheme));
services.registerInstance(IThemeService, theme);
resources.add(bindTestColorTheme(theme, root));
const commands = resources.add(new CommandService(services));
services.registerInstance(ICommandService, commands);
const menuService = new MenuService(commands, context);
services.registerInstance(IMenuService, menuService);
const contextView = resources.add(new ContextViewService(root));
const notifications = resources.add(new TestNotificationService());
const menus = resources.add(new ContextMenuService(menuService, context,
	{ lookupKeybinding: () => undefined } as unknown as IKeybindingService, contextView, notifications, NullTelemetryService));
services.registerInstance(IContextMenuService, menus);
services.registerInstance(IHoverService, resources.add(new HoverService(configuration, contextView, menus)));
services.registerInstance(IOpenerService, { open: async () => { throw new Error('Unexpected collaboration picker link'); } } as unknown as IOpenerService);
const dialogs = resources.add(new DialogService());
services.registerInstance(IDialogService, dialogs);
resources.add(new DialogHandlerContribution(dialogs.model, new BrowserDialogHandler(root, parameters.has('sessions') ? { layout: 'form' } : undefined)));
services.registerInstance(IQuickInputService, resources.add(services.createInstance(QuickInputService)));
services.registerInstance(IAccessibleViewService, {
	getOpenAriaHint: key => configuration.getValue<boolean>(key) ? 'Alt+F1' : undefined,
} as IAccessibleViewService);
const channelService = resources.add(new ChannelServiceFixture());
if (!parameters.has('noChannels')) services.registerInstance(IChannelService, channelService);
let clipboard = '';
services.registerInstance(IClipboardService, { writeText: async value => { clipboard = value; } } as IClipboardService);
const changed = resources.add(new Emitter<void>());
let callState: CallState | undefined;
const operations: string[] = [];
if (parameters.has('meeting')) {
	let sent = false;
	services.registerInstance(IFileDialogService, { showOpenDialog: async () => [URI.file('/chosen')] } as unknown as IFileDialogService);
	services.registerInstance(ISessionsManagementService, {
		resolveNewSessionTarget: async () => ({ providerId: 'local-agent-host', workspace: { type: 'local', root: '/workspace' } }),
		startNewSession: async (_title: string, options: unknown) => {
			const { creationId, workspace } = options as { creationId: string; workspace: { root: string } };
			operations.push('create/' + creationId + '/' + workspace.root);
			return { session: { sessionId: 'personal' }, threadId: 'private' };
		},
		getSessionForChatResource: () => ({ session: {}, chat: {} }),
		sendRequest: async (_session: unknown, _chat: unknown, input: { text: string; commandId: string; commandInterpretation: string }) => {
			operations.push('send/' + input.commandId + '/' + input.commandInterpretation + '/' + input.text);
			sent = true;
		},
		openThread: async () => { operations.push('open'); },
	} as unknown as ISessionsManagementService);
	services.registerInstance(IChatService, { readThread: async () => ({
		thread: { sequence: 1, turns: sent ? [{ status: 'completed', items: [
			{ type: 'reasoning', text: 'private reasoning' }, { type: 'toolResult', text: 'private tool output' },
			{ type: 'agentMessage', phase: 'final_answer', text: 'The checklist is ready.' },
			{ type: 'agentMessage', phase: 'commentary', text: 'unrelated commentary' },
		] }] : [] }, history: { hasOlderTurns: parameters.has('continued') && sent },
	}) } as unknown as IChatService);
	services.registerInstance(IWorkingCopyService, {
		get: () => undefined, register: () => toDisposable(() => {}), registerAutoSave: () => toDisposable(() => {}),
	} as unknown as IWorkingCopyService);
	services.registerInstance(ICollabService, {
		open: async () => {
			const { loadArkdown } = await import('../../../../markdown/browser/arkdown/arkdownRuntime.js');
			const runtime = await loadArkdown();
			const doc = runtime.createBuffer(75, 'Existing notes');
			return {
				clientId: 'fixture', canEdit: true, initialSnapshot: { version: 0, document: doc.encodeUpdate() },
				onDidReceiveUpdate: Event.None, onDidReceiveSnapshot: Event.None, onDidFail: Event.None,
				readStatus: async () => ({ version: 0, canEdit: true }),
				submit: async (update: { transaction: Uint8Array }) => {
					doc.applyUpdate(update.transaction);
					operations.push('notes/' + doc.source);
					return { kind: 'accepted', update: { ...update, version: 1 } };
				},
				dispose: () => doc.dispose(),
				[Symbol.dispose]: () => doc.dispose(),
			};
		},
	} as unknown as ICollabService);
}

function meetingFixture(): Pick<ICallService, 'meetingHistory' | 'summarizeMeeting' | 'askMeeting' | 'assignMeeting'> {
	let assignments: MeetingAssignment[] = [];
	let loseReply = parameters.has('lost');
	let minutes: MeetingMinutes = {
		version: 1, fromSequence: 7, throughSequence: 51, createdAt: 1700000100000, items: [
			{ kind: 'summary', text: 'Reviewed the launch plan.', sources: [7] },
			{ kind: 'decision', text: 'Release on Tuesday.', sources: [51] },
			{ kind: 'action', text: 'Lance will update the checklist.', sources: [8] },
		],
	};
	const segments = Array.from({ length: 45 }, (_, i) => ({
		sequence: 7 + i, memberId: i === 44 ? 'guest' : 'owner', speaker: i === 44 ? 'Alice' : 'Lance',
		startMs: i * 2000, endMs: i * 2000 + 800,
		text: i === 44 ? 'We agreed to ship Tuesday.' : i === 1 ? 'I will update the checklist.' : 'Planning the release ' + (i + 1),
	}));
	let attempts = 0;
	const live = parameters.has('live');
	const isHost = !parameters.has('formerHost');
	return {
		askMeeting: async ({ question, fromSequence, throughSequence }, signal) => {
			operations.push(['ask', question, fromSequence, throughSequence].join('/'));
			if (parameters.has('slow')) await new Promise<void>((_, reject) => {
				signal.addEventListener('abort', () => { operations.push('cancelled'); reject(signal.reason); }, { once: true });
			});
			return question === 'unknown' ? [] : [{ kind: 'summary', text: 'Tuesday is confirmed.', sources: [51] }];
		},
		assignMeeting: async ({ claimId, itemIndex, version, memberId, change, operationId }) => {
			operations.push(change + '/' + operationId);
			assignments = change === 'release' ? [] : [{ itemIndex, version, memberId, claimId, started: change === 'start' }];
			if (change === 'start' && loseReply) { loseReply = false; throw new Error('Reply lost'); }
			return assignments;
		},
		meetingHistory: async ({ after, purpose }) => {
			if (purpose) operations.push('authorize/' + purpose);
			if (purpose && parameters.has('revokeShare')) parameters.set('noSharing', '');
			if (live && after === 51) segments.push({ ...segments[0], sequence: 52, startMs: 500, text: 'Late recognition' });
			return {
				permissions: { revision: 1, transcription: true, minutes: !parameters.has('noMinutes'),
					questions: !parameters.has('noQuestions'), sharing: !parameters.has('noSharing') },
				assignments, readerId: 'owner',
				meetings: [{ id: 'meeting', ordinal: 1, title: 'Launch review', host: isHost ? 'Lance' : 'Alice', hostId: isHost ? 'owner' : 'guest', hostRevision: 1, startedAt: 1700000000000, endedAt: live ? 0 : 1700000090000,
					state: live ? 'recording' : 'ended', confirmed: true, canManage: isHost, canRead: true, failure: false, pending: 0 }],
				segments: segments.filter(s => s.sequence > after).slice(0, 40), hasMore: !after,
				gaps: [{ startMs: 3000, endMs: 4000 }], minutes: after || live ? undefined : minutes,
			};
		},
		summarizeMeeting: async ({ fromSequence, throughSequence, expectedVersion }, signal) => {
			operations.push([fromSequence, throughSequence, expectedVersion].join('/'));
			if (parameters.has('slow')) await new Promise<void>((_, reject) => {
				signal.addEventListener('abort', () => { operations.push('cancelled'); reject(signal.reason); }, { once: true });
			});
			if (++attempts === 1) throw new Error('Provider offline');
			return minutes = { version: expectedVersion + 1, fromSequence, throughSequence, createdAt: Date.now(),
				items: [{ kind: 'summary', text: 'Discussed timing.', sources: [fromSequence] }, { kind: 'decision', text: 'Ship Tuesday.', sources: [throughSequence] }] };
		},
	};
}
if (!parameters.has('noCalls')) services.registerInstance(ICallService, {
	...(parameters.has('meeting') ? meetingFixture() : {}),
	_serviceBrand: undefined,
	get state() { return callState; }, screens: [], screenError: undefined, onDidChange: changed.event, onDidChangeScreens: Event.None,
	start: async (deployment: CallDeployment) => {
		operations.push(deployment.type);
		callState = { connection: 'connected', muted: true, deafened: false, microphoneAllowed: true, canManage: true, screenSharing: false, screenAllowed: false, participants: [{ id: 'one', muted: true }, { id: 'two', muted: false }], documents: [], error: null };
		changed.fire();
	},
	mute: async muted => { if (callState) callState = { ...callState, muted }; changed.fire(); },
	deafen: async deafened => { if (callState) callState = { ...callState, deafened }; changed.fire(); },
	leave: async () => { operations.push('leave'); callState = undefined; changed.fire(); },
	end: async () => { operations.push('end'); callState = undefined; changed.fire(); },
	selectDevice: async () => { }, screenSources: async () => [], shareScreen: async () => { }, stopScreenShare: async () => { },
	invite: async () => ({ url: 'https://fixture.invalid', credential: 'fixture-secret' }), shareDocument: async () => { }, unshareDocument: async () => { },
});
services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async (input: IResourceEditorInput) => {
	operations.push(input.editorId!, input.resource.scheme);
	if (parameters.has('meeting') && input.resource.scheme === 'ash-channel-notes') operations.push('title/' + input.label);
	if (parameters.has('meeting') && parameters.has('history') && input.resource.scheme === 'ash-meeting') await openMeeting(input);
}, onDidActiveEditorChange: Event.None, onDidVisibleEditorsChange: Event.None } as unknown as IEditorService);
const registry = resources.add(new WorkbenchViewRegistry());
registerCollabViews(registry);
const contributions = resources.add(WorkbenchContributionsRegistry.createHost(services, undefined, ['workbench.contrib.call']));
contributions.advance(WorkbenchPhase.BlockStartup);
const paneHost = document.querySelector<HTMLElement>('#panes')!;
const descriptors = resources.add(services.createInstance(ViewDescriptorService, { registry }));
const container = descriptors.getViewContainerById(COLLAB_CONTAINER_ID)!;
const composite = resources.add(services.createInstance(PaneComposite, paneHost, {
	viewContainer: container, model: descriptors.getViewContainerModel(container.id),
	paneLayout: 'fill', mergeViewWithContainerWhenSingleView: container.mergeViewWithContainerWhenSingleView,
	onDidFailCreateView: (error: unknown) => { throw error; },
}));
const focusedView = FocusedViewContext.bindTo(context);
resources.add(composite.onDidFocusView(view => focusedView.set(view.id)));
resources.add(composite.onDidBlurView(() => focusedView.reset()));
composite.setVisible(true);
composite.setMergedTitleActionsHost(document.querySelector<HTMLElement>('#title-actions')!);
services.registerInstance(IViewsService, {
	getViewWithId: id => composite.getView(id) ?? null,
	isViewVisible: id => composite.getView(id)?.isVisible() ?? false,
	focusView: async id => composite.focusView(id),
} as IViewsService);
const resize = new ResizeObserver(() => composite.layout({ height: paneHost.clientHeight, width: paneHost.clientWidth }));
resize.observe(paneHost);
window.addEventListener('pagehide', () => { resize.disconnect(); resources.dispose(); }, { once: true });
declare global {
	interface Window {
		ashCollaboration: { setRole(role: ChannelRole): void; revoke(): void; clipboard(): string; operations(): readonly string[]; notifications(): readonly string[]; accessible(type: 'help' | 'view'): string; verbosity(value: boolean): Promise<void>; openCalls(): Promise<boolean>; };
	}
}
window.ashCollaboration = {
	setRole: role => channelService.setRole(role), revoke: () => channelService.revoke(), clipboard: () => clipboard,
	operations: () => operations,
	notifications: () => notifications.model.getNotifications().map(notification => notification.message),
	accessible: type => {
		const active = document.activeElement;
		const viewType = type === 'help' ? AccessibleViewType.Help : AccessibleViewType.View;
		const implementations = AccessibleViewRegistry.getImplementations()
			.filter(implementation => implementation.type === viewType && context.contextMatchesRules(implementation.when, active))
			.sort((left, right) => right.priority - left.priority);
		for (const implementation of implementations) {
			using provider = implementation.getProvider(services, active);
			if (provider) return provider.provideContent();
		}
		return '';
	},
	verbosity: value => configuration.updateValue('accessibility.verbosity.collaboration', value),
	openCalls: () => commands.executeCommand<boolean>('ash.call.open'),
};

async function openMeeting(input: IResourceEditorInput) {
	const { MeetingEditor } = await import('../../../browser/meetingEditor.js');
	const editor = resources.add(services.createInstance(MeetingEditor));
	root.style.width = '100vw';
	root.replaceChildren();
	editor.create(root);
	await editor.setInput(input, new AbortController().signal);
}
if (parameters.has('meeting') && !parameters.has('history')) {
	const { meetingResource } = await import('../../../common/collab.js');
	await openMeeting({ resource: meetingResource(channelService.space!, 'general', 'meeting') });
}
