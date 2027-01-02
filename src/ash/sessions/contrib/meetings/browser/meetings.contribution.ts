import { getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { EditorInputCapabilities } from '../../../../workbench/common/editor.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { DictationConfiguration } from '../../../../workbench/contrib/chat/common/constants.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ActiveMeetingContext, MeetingsPageContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { entryOpenOptions, IAgentWindowService, type IAgentWindowEntry } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import type { SearchResult } from '../../search/browser/searchModel.js';
import { ISessionsSearchService } from '../../search/browser/searchService.js';
import { ActiveMeetingActionViewItem } from './activeMeetingBar.js';
import { LocalMeetingsService } from './localMeetingsService.js';
import { registerLocalMinutesOnEnd } from './meetingMinutesOnEnd.js';
import {
	ILocalMeetingsService,
	IMeetingsService,
	MEETINGS_VIEW_ID,
	MEETING_WORKSPACE_EDITOR_ID,
	MEETING_WORKSPACE_SCHEME,
	meetingWorkspaceResource,
	meetingsTitle,
	OPEN_ACTIVE_MEETING_COMMAND,
	OPEN_MEETINGS_COMMAND,
	SHOW_MEETING_WORKSPACE_COMMAND,
	START_LOCAL_MEETING_COMMAND,
} from './meetings.js';
import { MeetingsService } from './meetingsService.js';
import { meetingsFocusedContext, MeetingsView } from './meetingsView.js';
import { MeetingWorkspaceEditor } from './meetingWorkspaceEditor.js';

registerSingleton(ILocalMeetingsService, LocalMeetingsService, InstantiationType.Delayed);
registerSingleton(IMeetingsService, MeetingsService, InstantiationType.Delayed);

registerEditorPane({
	id: MEETING_WORKSPACE_EDITOR_ID,
	name: meetingsTitle.value,
	canOpen: input => input.resource.scheme === MEETING_WORKSPACE_SCHEME ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(MeetingWorkspaceEditor),
});

CommandsRegistry.register(SHOW_MEETING_WORKSPACE_COMMAND, (accessor, source) => {
	const meetings = accessor.get(IMeetingsService);
	const target = meetings.selected.get();
	if (!target) {
		meetings.openCatalog(source);
		return;
	}
	const title = target.kind === 'local'
		? accessor.get(ILocalMeetingsService).get(target.id)?.title ?? meetingsTitle.value
		: target.title;
	const entry: IAgentWindowEntry = {
		id: 'meetings',
		agentWindowMode: 'current',
		activityContext: MeetingsPageContext.key,
		content: 'editor',
		showEditorTabs: false,
		restoreCommand: SHOW_MEETING_WORKSPACE_COMMAND,
		editorInput: {
			resource: meetingWorkspaceResource(target),
			editorId: MEETING_WORKSPACE_EDITOR_ID,
			label: title,
			showBreadcrumbs: false,
			readOnly: true,
			capabilities: EditorInputCapabilities.CannotClose,
		},
	};
	return accessor.get(IAgentWindowService).openEntry(entry, () => {
		if (!meetings.selected.get()) meetings.openCatalog();
		return entry;
	}, entryOpenOptions(source));
});

registerAction2(class OpenMeetings extends Action2 {
	constructor() {
		super({
			id: OPEN_MEETINGS_COMMAND,
			title: meetingsTitle,
			icon: Lxicon.meetings,
			toggled: MeetingsPageContext.isEqualTo(true),
			f1: true,
			menu: { id: Menus.ActivityBar, group: 'navigation', order: 25 },
		});
	}

	override run(accessor: ServicesAccessor, source?: unknown): void {
		const meetings = accessor.get(IMeetingsService);
		if (source === 'restore' && meetings.selected.get()) {
			void meetings.openMeeting(meetings.selected.get()!, source);
			return;
		}
		meetings.openCatalog(source);
	}
});

registerAction2(class StartLocalMeeting extends Action2 {
	constructor() {
		super({
			id: START_LOCAL_MEETING_COMMAND,
			title: localize2('sessions.meetings.startLocal', 'New Meeting'),
			icon: Lxicon.addLarge,
			f1: true,
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IMeetingsService).startLocalMeeting();
	}
});

registerAction2(class OpenActiveMeeting extends Action2 {
	constructor() {
		super({
			id: OPEN_ACTIVE_MEETING_COMMAND,
			title: localize2('sessions.meetings.openActive', 'Open Active Meeting'),
			icon: Lxicon.voiceMode,
			f1: true,
			precondition: ActiveMeetingContext.isEqualTo(true),
			menu: { id: Menus.SidebarFooter, when: ActiveMeetingContext.isEqualTo(true), group: 'navigation', order: 5 },
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IMeetingsService).openActiveMeeting();
	}
});

registerWorkbenchContribution('sessions.contrib.meetings', WorkbenchPhase.BlockRestore, accessor => {
	const store = new DisposableStore();
	store.add(accessor.get(ICustomViewService).registerCustomView({
		id: MEETINGS_VIEW_ID,
		ctor: new SyncDescriptor(MeetingsView),
		layout: 'catalog',
		activityContext: MeetingsPageContext.key,
	}));
	store.add(accessor.get(IActionViewItemService).register(
		Menus.SidebarFooter,
		OPEN_ACTIVE_MEETING_COMMAND,
		(action, options, instantiation) => instantiation.createInstance(ActiveMeetingActionViewItem, action, options),
	));
	store.add(registerLocalMinutesOnEnd(accessor));
	const meetings = accessor.get(IMeetingsService);
	const results = meetings.entries.map<readonly SearchResult[]>(entries => entries.map(entry => ({
		id: `meeting:${entry.key}`,
		category: 'meetings',
		title: entry.kind === 'local' ? entry.title : entry.info.title,
		description: entry.kind === 'local'
			? localize('meetings.search.description', 'Meeting · {0}', entry.host)
			: localize('meetings.search.channelDescription', '#{0} · {1}', entry.channelName, entry.spaceName),
		icon: entry.kind === 'local' ? Lxicon.mic : Lxicon.voiceMode,
		target: {
			kind: 'contributed',
			open: () => entry.kind === 'local'
				? meetings.openLocalMeeting(entry.id)
				: meetings.openChannelMeeting(entry.ref, entry.info.title, entry.channelName),
		},
	})));
	store.add(accessor.get(ISessionsSearchService).registerSource(results, () => meetings.refreshChannelMeetings()));
	return store;
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Meetings,
	defaultValue: true,
	parse: value => {
		if (typeof value !== 'boolean') throw new TypeError(localize('sessions.meetings.verbosityInvalid', 'Meetings accessibility verbosity must be boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('sessions.meetings.verbosityTitle', 'Accessibility help'); },
		get description() { return localize('sessions.meetings.verbosityDescription', 'Announce how to open accessibility help when Meetings receives focus.'); },
	},
});

registerSettingsSection({
	id: 'meetings.transcription', categoryId: 'meetings', host: 'sessions', order: -1,
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
	createForm: (_instantiation, { requestItemReveal }) => ({
		categoryId: 'meetings', itemId: 'meetings.transcription', presentation: 'row',
		get groupTitle() { return meetingsTitle.value; },
		get title() { return localize('meetings.settings.transcription', 'Local meeting transcription'); },
		get description() { return localize('meetings.settings.transcriptionDescription', 'Voice settings control the microphone, language, and transcription model.'); },
		get help() { return this.description; },
		fields: [{
			id: 'voice', kind: 'action', enabled: true,
			get label() { return localize('meetings.settings.openVoice', 'Open voice settings'); },
			run: async () => requestItemReveal?.({
				sectionId: 'dictation', itemId: DictationConfiguration.backend,
				unavailableMessage: localize('meetings.settings.transcriptionUnavailable', 'Transcription settings are unavailable.'),
			}),
		}],
	}),
});

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		type,
		priority: 130,
		name: `sessionsMeetings.${type}`,
		when: ContextKeyExpr.has(meetingsFocusedContext),
		getProvider: accessor => {
			const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument);
			const region = focused?.closest<HTMLElement>('.ash-meetings-view, .ash-meeting-workspace');
			return new AccessibleContentProvider(
				AccessibleViewProviderId.Meetings,
				{ type },
				() => {
					if (type === AccessibleViewType.Help) {
						return localize(
							'sessions.meetings.help',
							'Meetings unifies personal meetings and shared collaboration calls. In the catalog, type in Search to filter meetings, use Up and Down Arrow to move between meetings, Enter to open one, and F2 to rename a meeting. Choose New Meeting to open a meeting workspace without starting the microphone automatically. In a personal meeting, use the title bar to switch meetings or manage the current meeting. The bottom toolbar controls recording and invitations. Use Left and Right Arrow to focus Transcript, Ask Ash, or Details, then Enter or Space to select it. In a call, the bottom toolbar controls the microphone, screen sharing, participants, chat, and leaving the call. <keybinding:editor.action.accessibleView> reads the current view.',
						);
					}
					return region?.innerText ?? '';
				},
				() => {
					if (isHTMLElement(focused) && focused.isConnected) focused.focus();
					else region?.focus();
				},
				AccessibilityVerbositySettingId.Meetings,
			);
		},
	});
}
