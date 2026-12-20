import { SPEECH_LANGUAGE_CONFIG, SPEECH_LANGUAGES } from '../../speech/common/speechService.js';
import { localize } from '../../../../nls.js';
import { AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { AccessibilitySignal } from '../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.QuickInput,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('quickInput.verbosityInvalid', 'Quick Input accessibility verbosity must be boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('quickInput.verbosityTitle', 'Quick Input accessibility help'); },
		get description() { return localize('quickInput.verbosityDescription', 'Announce how to open accessibility help in Quick Pick and Quick Tree.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Hover,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') { throw new TypeError(localize('hover.verbosityInvalid', 'Hover accessibility verbosity must be boolean.')); }
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('hover.verbosityTitle', 'Hover accessibility help'); },
		get description() { return localize('hover.verbosityDescription', 'Announce how to open accessibility help when reading hover content.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.InlayHints,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('inlayHints.verbosityInvalid', 'Inlay hints accessibility verbosity must be boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('inlayHints.verbosityTitle', 'Inlay hints accessibility help'); },
		get description() { return localize('inlayHints.verbosityDescription', 'Announce how to open accessibility help while reading inlay hints.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.WorkspaceTrust, defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('workspaceTrust.verbosityInvalid', 'Workspace Trust accessibility verbosity must be boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('workspaceTrust.verbosityTitle', 'Workspace Trust accessibility help'); },
		get description() { return localize('workspaceTrust.verbosityDescription', 'Announce how to open accessibility help for workspace directory permissions.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.SandboxSettings, defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize({ bundle: 'ash.settings', key: 'sandbox.verbosityInvalid' }, 'Sandbox accessibility verbosity must be boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize({ bundle: 'ash.settings', key: 'sandbox.verbosityTitle' }, 'Sandbox settings accessibility help'); },
		get description() { return localize({ bundle: 'ash.settings', key: 'sandbox.verbosityDescription' }, 'Announce how to open accessibility help for sandbox settings.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.AgentRolesSettings, defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') { throw new TypeError(localize({ bundle: 'ash.settings', key: 'roles.verbosityInvalid' }, 'Agent definitions accessibility verbosity must be boolean.')); }
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize({ bundle: 'ash.settings', key: 'roles.verbosityTitle' }, 'Agent definitions accessibility help'); },
		get description() { return localize({ bundle: 'ash.settings', key: 'roles.verbosityDescription' }, 'Announce how to open accessibility help for Agent definitions.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Terminal,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('terminal.accessibility.invalidVerbosity', 'Terminal accessibility verbosity must be boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('terminal.accessibility.verbosityTitle', 'Terminal accessibility help'); },
		get description() { return localize('terminal.accessibility.verbosityDescription', 'Announce how to open accessibility help when the terminal receives focus.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.TerminalChatOutput,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('terminalChatOutput.verbosityInvalid', 'Chat terminal output verbosity must be boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('terminalChatOutput.verbosityTitle', 'Chat terminal output accessibility help'); },
		get description() { return localize('terminalChatOutput.verbosityDescription', 'Announce how to open accessibility help when terminal tool or background shell output in Chat receives focus.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.ChatPetJumpGame,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('chat.petJump.verbosityInvalid', 'Mossball Jump accessibility verbosity must be boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('chat.petJump.verbosityTitle', 'Mossball Jump accessibility help'); },
		get description() { return localize('chat.petJump.verbosityDescription', 'Announce how to open accessibility help when Mossball Jump receives focus.'); },
	},
});

for (const signal of AccessibilitySignal.allAccessibilitySignals) {
	const hasAnnouncement = signal.announcementMessage !== undefined;
	Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
		key: signal.settingsKey,
		scope: ConfigurationScope.WINDOW,
		defaultValue: hasAnnouncement ? { sound: 'auto', announcement: 'off' } : { sound: 'auto' },
		parse(value: unknown): { sound: string; announcement?: string; } {
			const invalid = (): TypeError => new TypeError(hasAnnouncement
				? localize('accessibility.signals.policy.invalid', 'Signals require sound (auto, on, off) and announcement (auto, off).')
				: localize('accessibility.signals.sound.invalid', 'This signal requires sound (auto, on, off).'));
			if (typeof value !== 'object' || value === null || Array.isArray(value)) { throw invalid(); }
			const policy = value as Record<string, unknown>;
			if (Object.keys(policy).some(key => key !== 'sound' && (key !== 'announcement' || !hasAnnouncement))
				|| typeof policy.sound !== 'string' || !['auto', 'on', 'off'].includes(policy.sound)
				|| (hasAnnouncement && (typeof policy.announcement !== 'string' || !['auto', 'off'].includes(policy.announcement)))) {
				throw invalid();
			}
			return hasAnnouncement ? { sound: policy.sound, announcement: policy.announcement as string } : { sound: policy.sound };
		},
		schema: {
			type: 'object', additionalProperties: false, required: hasAnnouncement ? ['sound', 'announcement'] : ['sound'],
			properties: {
				sound: { type: 'string', enum: ['auto', 'on', 'off'] },
				...(hasAnnouncement ? { announcement: { type: 'string', enum: ['auto', 'off'] } } : {}),
			},
		},
		setting: {
			valueType: 'stringMap',
			get title() { return signal.name; },
			get description() {
				if (signal === AccessibilitySignal.progress) {
					return localize('accessibility.signals.progress.description', 'Play a cue every five seconds while workspace tasks run, starting after five seconds. Sound accepts auto, on, off; announcement accepts auto, off. Auto follows screen reader optimization. Changes apply immediately.');
				}
				return hasAnnouncement
					? localize('accessibility.signals.policy.description', 'Sound accepts auto, on, off; announcement accepts auto, off. Auto follows screen reader optimization. Changes apply immediately.')
					: localize('accessibility.signals.sound.description', 'Sound accepts auto, on, off. Auto follows screen reader optimization. Changes apply immediately.');
			},
			get keyLabel() { return localize('accessibility.signals.progress.key', 'Modality'); },
			get valueLabel() { return localize('accessibility.signals.progress.value', 'Mode'); },
			get addLabel() { return localize('accessibility.signals.progress.add', 'Add modality'); },
			get removeLabel() { return localize('accessibility.signals.progress.remove', 'Remove modality'); },
			get incompleteMessage() { return localize('accessibility.signals.progress.incomplete', 'Enter a modality and mode.'); },
			get duplicateMessage() { return localize('accessibility.signals.progress.duplicate', 'Each modality can appear only once.'); },
		},
	});
}

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: 'accessibility.signalOptions.volume',
	scope: ConfigurationScope.WINDOW,
	defaultValue: 70,
	parse(value: unknown): number {
		if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
			throw new TypeError(localize('accessibility.signals.volume.invalid', 'Signal volume must be between 0 and 100.'));
		}
		return value;
	},
	schema: { type: 'number', minimum: 0, maximum: 100 },
	setting: {
		valueType: 'number', minimum: 0, maximum: 100,
		get title() { return localize('accessibility.signals.volume.title', 'Signal volume'); },
		get description() { return localize('accessibility.signals.volume.description', 'Set the volume of accessibility sounds from 0 to 100 percent. Changes apply immediately.'); },
	},
});

export const accessibilityHelpIsShown = new RawContextKey<boolean>('accessibilityHelpIsShown', false);
export const accessibleViewIsShown = new RawContextKey<boolean>('accessibleViewIsShown', false);
export const accessibleViewVerbosityEnabled = new RawContextKey<boolean>('accessibleViewVerbosityEnabled', false);
export const accessibleViewCurrentProviderId = new RawContextKey<string>('accessibleViewCurrentProviderId', '');

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.ProcessExplorer, defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') { throw new TypeError(localize('processExplorer.verbosityInvalid', 'Process explorer accessibility verbosity must be a boolean.')); }
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('processExplorer.verbosityTitle', 'Process explorer accessibility help'); },
		get description() { return localize('processExplorer.verbosityDescription', 'Announce how to open accessibility help when the process explorer receives focus.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Scm,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('scm.welcome.verbosityInvalid', 'Source control accessibility verbosity must be a boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('scm.welcome.verbosityTitle', 'Source control accessibility help'); },
		get description() { return localize('scm.welcome.verbosityDescription', 'Announce how to open accessibility help when source control receives focus.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Disassembly, defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') { throw new TypeError(localize('debug.disassemblyVerbosityInvalid', 'Disassembly accessibility verbosity must be a boolean.')); }
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('debug.disassemblyVerbosityTitle', 'Disassembly accessibility help'); },
		get description() { return localize('debug.disassemblyVerbosityDescription', 'Announce how to open accessibility help when disassembly receives focus.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.WebviewEditor,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('webview.verbosity.invalid', 'Webview editor accessibility verbosity must be a boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('webview.verbosity.title', 'Webview editor accessibility help'); },
		get description() { return localize('webview.verbosity.description', 'Announce how to open accessibility help when a webview editor receives focus.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.ScmInput,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') {
			throw new TypeError(localize('scm.input.verbosityInvalid', 'Source control input accessibility verbosity must be a boolean.'));
		}
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('scm.input.verbosityTitle', 'Source control input accessibility help'); },
		get description() { return localize('scm.input.verbosityDescription', 'Announce how to open accessibility help when the commit message receives focus.'); },
	},
});

export const enum AccessibilityWorkbenchSettingId {
	DimUnfocusedEnabled = 'accessibility.dimUnfocused.enabled',
	DimUnfocusedOpacity = 'accessibility.dimUnfocused.opacity',
}

export const enum ViewDimUnfocusedOpacityProperties {
	Default = 0.75,
	Minimum = 0.2,
	Maximum = 1,
}

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityWorkbenchSettingId.DimUnfocusedEnabled,
	defaultValue: false,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') {
			throw new TypeError(localize('accessibility.invalidDimmingEnabled', 'Unfocused view dimming must be a boolean.'));
		}
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('accessibility.dimmingTitle', 'Dim unfocused views'); },
		get description() { return localize('accessibility.dimmingDescription', 'Keep the focused part prominent by reducing the opacity of other parts.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityWorkbenchSettingId.DimUnfocusedOpacity,
	defaultValue: ViewDimUnfocusedOpacityProperties.Default,
	parse(value: unknown): number {
		if (typeof value !== 'number' || !Number.isFinite(value) || value < ViewDimUnfocusedOpacityProperties.Minimum || value > ViewDimUnfocusedOpacityProperties.Maximum) {
			throw new TypeError(localize('accessibility.invalidDimmingOpacity', 'Unfocused view opacity must be between {0} and {1}.', ViewDimUnfocusedOpacityProperties.Minimum, ViewDimUnfocusedOpacityProperties.Maximum));
		}
		return value;
	},
	setting: {
		valueType: 'number',
		minimum: ViewDimUnfocusedOpacityProperties.Minimum,
		maximum: ViewDimUnfocusedOpacityProperties.Maximum,
		get title() { return localize('accessibility.dimmingOpacityTitle', 'Unfocused view opacity'); },
		get description() { return localize('accessibility.dimmingOpacityDescription', 'Choose how visible unfocused parts remain when dimming is enabled.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Editor,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') {
			throw new TypeError(localize('accessibility.invalidEditorVerbosity', 'Editor accessibility verbosity must be a boolean.'));
		}
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('accessibility.editorVerbosityTitle', 'Editor accessibility help'); },
		get description() { return localize('accessibility.editorVerbosityDescription', 'Announce how to open accessibility help when the editor receives focus.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.ScmRepositories,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('scm.repositories.verbosityInvalid', 'Repositories accessibility verbosity must be a boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('scm.repositories.verbosityTitle', 'Repositories accessibility help'),
		description: localize('scm.repositories.verbosityDescription', 'Announce how to open accessibility help when source control repositories receive focus.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.ScmHistoryDetails,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('SCM history details verbosity must be boolean');
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('scm.history.verbosityTitle', 'Commit details accessibility help'),
		description: localize('scm.history.verbosityDescription', 'Announce how to open accessibility help when commit details receive focus.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.BulkEditPreview,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Refactor preview verbosity must be boolean');
		return value;
	},
	setting: {
		title: localize('bulkEdit.verbosityTitle', 'Refactor preview accessibility help'),
		description: localize('bulkEdit.verbosityDescription', 'Announce how to open accessibility help in the refactor preview.'),
		valueType: 'boolean',
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.ChatEditing,
	defaultValue: true,
	parse(value: unknown): boolean { if (typeof value !== 'boolean') { throw new TypeError('Chat Editing verbosity must be boolean'); } return value; },
	setting: { valueType: 'boolean', title: localize('chatEditing.verbosity', 'Agent changes accessibility help'), description: localize('chatEditing.verbosityDescription', 'Announce how to open accessibility help when reviewing Agent changes.') },
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.AgentEditorComments,
	defaultValue: true,
	parse(value: unknown): boolean { if (typeof value !== 'boolean') { throw new TypeError('Agent comments verbosity must be boolean'); } return value; },
	setting: { valueType: 'boolean', title: localize('agentEditorComments.verbosity', 'Agent comments accessibility help'), description: localize('agentEditorComments.verbosityDescription', 'Announce how to open accessibility help when reviewing Agent comments.') },
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Dictation, defaultValue: true,
	parse(value: unknown): boolean { if (typeof value !== 'boolean') throw new TypeError('Dictation verbosity must be boolean'); return value; },
	setting: { valueType: 'boolean', title: localize('dictation.targetVerbosity', 'Dictation accessibility help'), description: localize('dictation.targetVerbosityDescription', 'Announce how to open accessibility help while dictating in an editor or terminal.') },
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.SessionsChanges,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') { throw new TypeError('Changes accessibility verbosity must be boolean'); }
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('sessions.changes.verbosity.title', 'Changes accessibility help'),
		description: localize('sessions.changes.verbosity.description', 'Announce how to open accessibility help when the Changes view receives focus.'),
	},
});

// The Sessions workspace status help also consumes this policy.
Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.AgentSessions,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Agent Sessions accessibility verbosity must be boolean');
		return value;
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Chat,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Chat accessibility verbosity must be boolean');
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('accessibility.chatVerbosityTitle', 'Chat accessibility help'),
		description: localize('accessibility.chatVerbosityDescription', 'Announce how to open accessibility help when the Chat input receives focus.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.QuickChat,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Quick Chat accessibility verbosity must be boolean');
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('quickChat.verbosityTitle', 'Quick Chat Accessibility Help'),
		description: localize('quickChat.verbosityDescription', 'Announce how to open accessibility help when Quick Chat receives focus.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.ChatTools,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize({ bundle: 'ash.settings', key: 'toolCatalog.verbosityInvalid' }, 'Tool catalog accessibility hints must be enabled or disabled.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize({ bundle: 'ash.settings', key: 'toolCatalog.verbosityTitle' }, 'Tool catalog accessibility help'); },
		get description() { return localize({ bundle: 'ash.settings', key: 'toolCatalog.verbosityDescription' }, 'Announce how to open accessibility help for the tool catalog.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.ChatUsage,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Chat usage accessibility verbosity must be boolean');
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('chat.usage.verbosityTitle', 'Chat usage accessibility help'),
		description: localize('chat.usage.verbosityDescription', 'Announce how to open accessibility help for Usage settings.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.ChatModelConfiguration,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Chat model configuration accessibility verbosity must be boolean');
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('accessibility.chatModelConfigurationVerbosityTitle', 'Chat model configuration accessibility help'),
		description: localize('accessibility.chatModelConfigurationVerbosityDescription', 'Announce how to open accessibility help when model controls or Models settings receive focus.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.DiffEditor,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Diff editor accessibility verbosity must be boolean');
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('accessibility.diffEditorVerbosityTitle', 'Diff editor accessibility help'),
		description: localize('accessibility.diffEditorVerbosityDescription', 'Announce how to open accessibility help when the diff editor receives focus.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Banner,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('accessibility.bannerVerbosityInvalid', 'Banner accessibility verbosity must be boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('accessibility.bannerVerbosityTitle', 'Banner accessibility help'),
		description: localize('accessibility.bannerVerbosityDescription', 'Announce how to open accessibility help when a window banner receives focus.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Notifications,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Notifications accessibility verbosity must be boolean');
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('accessibility.notificationsVerbosityTitle', 'Notifications accessibility help'),
		description: localize('accessibility.notificationsVerbosityDescription', 'Announce how to open notification accessibility help when the Notification Center receives focus.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.ScmMerge,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('SCM merge accessibility verbosity must be boolean');
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize({ bundle: 'ash', key: 'mergeEditor.verbosityTitle' }, 'Merge editor accessibility help'),
		description: localize({ bundle: 'ash', key: 'mergeEditor.verbosityDescription' }, 'Announce how to open merge editor accessibility help when the editor receives focus.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Find,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') { throw new TypeError('Search accessibility verbosity must be boolean'); }
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('search.verbosityTitle', 'Search accessibility help'),
		description: localize('search.verbosityDescription', 'Announce how to open accessibility help when search receives focus.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Explorer,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Explorer accessibility verbosity must be boolean');
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('accessibility.explorerVerbosityTitle', 'Explorer accessibility help'),
		description: localize('accessibility.explorerVerbosityDescription', 'Announce how to open accessibility help when the file tree receives focus.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.GettingStarted,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Welcome accessibility verbosity must be boolean');
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('accessibility.gettingStartedVerbosityTitle', 'Welcome accessibility help'),
		description: localize('accessibility.gettingStartedVerbosityDescription', 'Announce how to open accessibility help when the Welcome page receives focus.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.OpenEditors,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Open Editors accessibility verbosity must be boolean');
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('accessibility.openEditorsVerbosityTitle', 'Open Editors accessibility help'),
		description: localize('accessibility.openEditorsVerbosityDescription', 'Announce how to open accessibility help when the Open Editors list receives focus.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.InspectEditorTokens,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('inspectEditorTokens.invalidVerbosity', 'Token inspection accessibility verbosity must be boolean'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('inspectEditorTokens.verbosityTitle', 'Token inspection accessibility help'); },
		get description() { return localize('inspectEditorTokens.verbosityDescription', 'Announce how to open accessibility help in token inspection.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Testing, defaultValue: true,
	parse(value: unknown): boolean { if (typeof value !== 'boolean') { throw new TypeError('Testing verbosity must be boolean'); } return value; },
	setting: { valueType: 'boolean', title: localize('testing.verbosityTitle', 'Testing accessibility help'), description: localize('testing.verbosityDescription', 'Announce how to open accessibility help when the test tree receives focus.') },
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration<string>({
	key: SPEECH_LANGUAGE_CONFIG,
	scope: ConfigurationScope.RESOURCE,
	defaultValue: 'auto',
	schema: { type: 'string', enum: ['auto', ...Object.keys(SPEECH_LANGUAGES)] },
	parse(value: unknown): string {
		if (typeof value === 'string' && (value === 'auto' || Object.hasOwn(SPEECH_LANGUAGES, value))) return value;
		throw new TypeError(localize('speech.language.invalid', 'Select auto or a supported speech language.'));
	},
	setting: {
		valueType: 'select',
		get options() { return [{ value: 'auto', label: localize('speech.language.auto', 'Display language') }, ...Object.entries(SPEECH_LANGUAGES).map(([value, language]) => ({ value, label: language.name }))]; },
		get title() { return localize('speech.language.title', 'Speech language'); },
		get description() { return localize('speech.language.description', 'Language used by Speech extensions for recognition and synthesis. Auto follows the display language when supported.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.DebugConsole, defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('debug.repl.verbosityInvalid', 'Debug Console accessibility verbosity must be a boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('debug.repl.verbosityTitle', 'Debug Console accessibility help'); },
		get description() { return localize('debug.repl.verbosityDescription', 'Announce how to open accessibility help when the Debug Console receives focus.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Debug, defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('debug.sidebarVerbosityInvalid', 'Run and Debug accessibility verbosity must be a boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('debug.sidebarVerbosityTitle', 'Run and Debug accessibility help'); },
		get description() { return localize('debug.sidebarVerbosityDescription', 'Announce how to open accessibility help when Run and Debug receives focus.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.TreeView,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Tree view accessibility verbosity must be boolean');
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('treeView.verbosityTitle', 'Extension tree accessibility help'),
		description: localize('treeView.verbosityDescription', 'Announce how to open accessibility help when an extension tree receives focus.'),
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.ChatDebug,
	defaultValue: true,
	parse: value => { if (typeof value !== 'boolean') { throw new TypeError(localize('chatDebug.invalidVerbosity', 'Agent Debug Logs accessibility verbosity must be boolean.')); } return value; },
	setting: { valueType: 'boolean', title: localize('chatDebug.verbosity', 'Agent Debug Logs accessibility help'), description: localize('chatDebug.verbosityDescription', 'Announce keyboard help when Agent Debug Logs receives focus.') },
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.ChatDebugSettings,
	defaultValue: true,
	parse: value => { if (typeof value !== 'boolean') { throw new TypeError(localize({ bundle: 'ash.settings', key: 'chatDebug.invalidVerbosity' }, 'Agent Debug Logs settings accessibility verbosity must be boolean.')); } return value; },
	setting: {
		valueType: 'boolean',
		get title() { return localize({ bundle: 'ash.settings', key: 'chatDebug.verbosity' }, 'Agent Debug Logs settings accessibility help'); },
		get description() { return localize({ bundle: 'ash.settings', key: 'chatDebug.verbosityDescription' }, 'Announce how to open accessibility help in Agent Debug Logs settings.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.AppWindowScreenshotSetup,
	defaultValue: true,
	schema: { type: 'boolean' },
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') { throw new TypeError(localize('appWindowScreenshotSetup.verbosityInvalid', 'Screenshot setup accessibility verbosity must be a boolean.')); }
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('appWindowScreenshotSetup.verbosityTitle', 'Screenshot setup accessibility help'); },
		get description() { return localize('appWindowScreenshotSetup.verbosityDescription', 'Announce how to open accessibility help in app window screenshot setup.'); },
	},
});
