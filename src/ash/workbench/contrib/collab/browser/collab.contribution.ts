import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { FocusedViewContext } from '../../../common/contextkeys.js';
import { ViewContainerLocation, type WorkbenchViewRegistry, ViewsRegistry } from '../../../common/views.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { registerEditorPane } from '../../../browser/editor.js';
import { EditorPaneMatch } from '../../../browser/parts/editor/editorPane.js';
import { CHANNEL_NOTES_EDITOR_ID, CHANNEL_NOTES_SCHEME, CHANNELS_VIEW_ID, COLLAB_CONTAINER_ID, MEETING_EDITOR_ID, MEETING_SCHEME } from '../common/collab.js';
import { CollabViewPane } from './collabViewPane.js';
import { registerCallActions } from '../../call/browser/call.contribution.js';
import { CallsFocusedContext } from '../../call/browser/callWidget.js';


registerEditorPane({
	id: MEETING_EDITOR_ID,
	name: localize('meeting.editor', 'Meeting notes'),
	canOpen: input => input.resource.scheme === MEETING_SCHEME ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: async options => {
		if (!options.instantiationService) throw new Error('Meetings require Workbench services');
		const { MeetingEditor } = await import('./meetingEditor.js');
		return options.instantiationService.createInstance(MeetingEditor);
	},
});

registerEditorPane({
	id: CHANNEL_NOTES_EDITOR_ID,
	name: localize('collaboration.notes', 'Open channel notes'),
	canOpen: input => input.resource.scheme === CHANNEL_NOTES_SCHEME ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: async options => {
		if (!options.instantiationService) throw new Error('Channel notes require Workbench services');
		const { ArkdownEditorPane } = await import('../../markdown/browser/arkdown/arkdownEditorPane.js');
		const { ChannelNotesWorkingCopy } = await import('./channelNotesWorkingCopy.js');
		return options.instantiationService.createInstance(ArkdownEditorPane, { id: CHANNEL_NOTES_EDITOR_ID, openNotes: ChannelNotesWorkingCopy.acquire });
	},
});

export function collabViews(location: ViewContainerLocation) {
	const heading = { title: 'Collab', localizationKey: { bundle: 'ash', key: 'collaboration.title' } };
	return {
		container: {
			id: COLLAB_CONTAINER_ID, ...heading, location, icon: Lxicon.collab, order: 5,
			mergeViewWithContainerWhenSingleView: location === ViewContainerLocation.Sidebar,
		},
		views: [{
			id: CHANNELS_VIEW_ID, ...heading, order: 0, canToggleVisibility: false,
			ctorDescriptor: new SyncDescriptor(CollabViewPane),
		}],
	};
}

export function registerCollabViews(registry: WorkbenchViewRegistry = ViewsRegistry): void {
	const { container, views } = collabViews(ViewContainerLocation.Sidebar);
	registry.registerStaticViewContainer(container);
	registry.registerStaticViews(container.id, views);
	registerCallActions();
	registerAction2(class OpenCollab extends Action2 {
		constructor() { super({ id: 'ash.collaboration.open', title: localize2('collaboration.open', 'Open Collab'), f1: true }); }
		public override async run(accessor: ServicesAccessor): Promise<void> {
			await accessor.get(IViewsService).focusView(CHANNELS_VIEW_ID);
		}
	});
}

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Collaboration, defaultValue: true, scope: ConfigurationScope.APPLICATION,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('collaboration.invalidVerbosity', 'Collab accessibility verbosity must be a boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('collaboration.verbosityTitle', 'Collab accessibility help'); },
		get description() { return localize('collaboration.verbosityDescription', 'Announce how to open accessibility help when the channel tree receives focus.'); },
	},
});

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		type, priority: 100, name: `collaboration${type}`,
		when: ContextKeyExpr.and(FocusedViewContext.isEqualTo(CHANNELS_VIEW_ID), ContextKeyExpr.not(CallsFocusedContext.key)),
		getProvider: accessor => {
			const view = accessor.get(IViewsService).getViewWithId(CHANNELS_VIEW_ID);
			if (!(view instanceof CollabViewPane)) return undefined;
			const focused = view.element.ownerDocument.activeElement;
			return new AccessibleContentProvider(AccessibleViewProviderId.Collaboration, { type },
				() => type === AccessibleViewType.Help
					? localize('collaboration.help', 'Channels\nConnect to a collaboration server to create a space or join with an invitation. Channels and membership are saved by the server. Subchannels inherit space permissions. Administrators manage members, editors change channels, and viewers read channels. Use Up and Down to navigate, Left and Right to collapse or expand, and Enter to open channel notes. Search includes parents. Escape clears search. Use New Channel, or Shift+F10 for subchannel, rename and remove actions. F2 renames the focused channel. Removing a channel removes its subchannels for everyone. Members and Permissions manages invitations and access. Disconnect forgets this profile’s saved account without deleting shared channels. Open channel notes to edit together; viewers can read. Join or start channel call joins the current call, or starts one for an editor or administrator. Viewers can listen to an existing call. Call controls appear below. Channel membership controls access to notes and calls. Press Alt+F2 for a text view. Escape closes help.')
					: view.getAccessibleContent(),
				() => { if (focused instanceof HTMLElement && focused.isConnected) focused.focus(); else view.focus(); },
				AccessibilityVerbositySettingId.Collaboration);
		},
	});
}
