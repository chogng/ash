import { derived } from '../../base/common/observable.js';
import type { URI } from '../../base/common/uri.js';
import { type AccessibilityReductionConfiguration, parseAccessibilityReductionConfiguration } from '../../platform/accessibility/common/accessibility.js';
import type { IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { localize } from '../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../platform/configuration/common/configurationRegistry.js';
import { observableConfigValue } from '../../platform/observable/common/platformObservableUtils.js';
import { Registry } from '../../platform/registry/common/platform.js';

export type SessionsBackgroundColor = 'warm' | 'cool';
const detailsPositions = ['top', 'bottom', 'left', 'right', 'floating'] as const;
export type SessionsDetailsPosition = (typeof detailsPositions)[number];
const sessionsChatWidths = ['narrow', 'default', 'wide', 'fill'] as const;
export type SessionsChatWidth = (typeof sessionsChatWidths)[number];

const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
const defaultChatInputLayout = 'stacked';
const defaultChatWidth: SessionsChatWidth = 'default';
const sessionsChatWidthValues: Readonly<Record<SessionsChatWidth, string>> = Object.freeze({
	narrow: '600px',
	default: '768px',
	wide: '960px',
	fill: '100%',
});

export function isSessionsChatWidth(value: unknown): value is SessionsChatWidth {
	return typeof value === 'string' && sessionsChatWidths.includes(value as SessionsChatWidth);
}

export function sessionsChatWidthValue(width: SessionsChatWidth): string {
	return sessionsChatWidthValues[width];
}

export function observeSessionsChatInputExpanded(configuration: IConfigurationService) {
	const layout = observableConfigValue<'compact' | 'stacked'>(SessionsConfiguration.chatInputLayout, defaultChatInputLayout, configuration);
	return derived(reader => layout.read(reader) === 'stacked');
}

export function observeSessionsChatWidth(configuration: IConfigurationService) {
	const raw = observableConfigValue<unknown>(SessionsConfiguration.chatWidth, defaultChatWidth, configuration);
	return derived(reader => {
		const value = raw.read(reader);
		return isSessionsChatWidth(value) ? value : defaultChatWidth;
	});
}

/** Built-in Git owns the setting. Worktree creation also works without the Git extension's configuration registered. */
export function worktreeBranchPrefix(configuration: IConfigurationService, resource?: URI): string {
	const prefix = configuration.getValue('git.branchPrefix', { resource });
	return typeof prefix === 'string' ? prefix : 'ash/';
}

export const SessionsRunCodeReviewCommandId = 'sessions.codeReview.run';

export const sessionsPullRequestInstructions = configurationRegistry.registerConfiguration<string>({
	key: 'sessions.git.pullRequestInstructions',
	defaultValue: '',
	scope: ConfigurationScope.APPLICATION,
	schema: { type: 'string' },
	parse: parseGitInstructions,
});

export function parseGitInstructions(value: unknown): string {
	if (typeof value === 'string' && new TextEncoder().encode(value).byteLength <= 16 * 1024 && !value.includes('\0')) return value;
	throw new TypeError(localize('sessions.git.instructions.invalid', 'Enter up to 16 KB of text without null characters.'));
}

export const SESSIONS_GENERAL_SETTINGS_TAG = 'sessionsGeneral';

/** Appearance preferences owned by the dedicated Sessions window. */
export const SessionsConfiguration = Object.freeze({
	detailsPosition: configurationRegistry.registerConfiguration<SessionsDetailsPosition>({
		key: 'sessions.detailsPosition',
		defaultValue: 'right',
		scope: ConfigurationScope.APPLICATION,
		schema: { type: 'string', enum: [...detailsPositions] },
		parse(value: unknown): SessionsDetailsPosition {
			const position = detailsPositions.find(position => position === value);
			if (position) return position;
			throw new TypeError(`Unknown Sessions details position: ${String(value)}`);
		},
	}),
	chatWidth: configurationRegistry.registerConfiguration<SessionsChatWidth>({
		key: 'sessions.chat.width',
		defaultValue: defaultChatWidth,
		scope: ConfigurationScope.APPLICATION,
		schema: { type: 'string', enum: [...sessionsChatWidths] },
		parse(value: unknown): SessionsChatWidth {
			if (isSessionsChatWidth(value)) return value;
			throw new TypeError(localize('sessions.chat.width.invalid', 'Choose Narrow, Default, Wide, or Fill.'));
		},
		setting: {
			included: false,
			valueType: 'select',
			control: 'segmented',
			get title() { return localize('sessions.chat.width.title', 'Chat width'); },
			get description() { return localize('sessions.chat.width.description', 'Configure the maximum width of the conversation area.'); },
			get options() {
				return [
					{ value: 'narrow', label: localize('sessions.chat.width.narrow', 'Narrow') },
					{ value: 'default', label: localize('sessions.chat.width.default', 'Default') },
					{ value: 'wide', label: localize('sessions.chat.width.wide', 'Wide') },
					{ value: 'fill', label: localize('sessions.chat.width.fill', 'Fill') },
				] as const;
			},
		},
	}),
	chatInputLayout: configurationRegistry.registerConfiguration<'compact' | 'stacked'>({
		key: 'sessions.chat.inputLayout',
		defaultValue: defaultChatInputLayout,
		scope: ConfigurationScope.APPLICATION,
		schema: { type: 'string', enum: ['compact', 'stacked'] },
		parse(value: unknown) {
			if (value === 'compact' || value === 'stacked') return value;
			throw new TypeError(localize('sessions.chat.inputLayout.invalid', 'Choose Single line or Stacked.'));
		},
		setting: {
			included: false,
			valueType: 'select',
			get title() { return localize('sessions.chat.inputLayout.title', 'Chat input layout'); },
			get description() { return localize('sessions.chat.inputLayout.description', 'Applies to Chat and Code. Single line expands as text grows. Stacked reserves two lines for text and keeps controls below it.'); },
			get options() {
				return [
					{ value: 'compact', label: localize('sessions.chat.inputLayout.compact', 'Single line') },
					{ value: 'stacked', label: localize('sessions.chat.inputLayout.stacked', 'Stacked') },
				] as const;
			},
		},
	}),
	reduceMotion: configurationRegistry.registerConfiguration<AccessibilityReductionConfiguration>({
		key: 'sessions.reduceMotion',
		defaultValue: 'auto',
		scope: ConfigurationScope.APPLICATION,
		schema: { type: 'string', enum: ['auto', 'on', 'off'] },
		parse: parseAccessibilityReductionConfiguration,
		setting: {
			included: false,
			valueType: 'select',
			get title() { return localize({ bundle: 'ash.settings', key: 'reduceMotion.title' }, 'Reduce motion'); },
			get description() { return localize({ bundle: 'ash.settings', key: 'reduceMotion.description' }, 'Reduce unnecessary animations.'); },
			get options() {
				return [
					{ value: 'auto', label: localize({ bundle: 'ash.settings', key: 'reduceMotion.auto' }, 'System') },
					{ value: 'on', label: localize({ bundle: 'ash.settings', key: 'section.on' }, 'On') },
					{ value: 'off', label: localize({ bundle: 'ash.settings', key: 'section.off' }, 'Off') },
				] as const;
			},
		},
	}),
	interfaceFontFamily: configurationRegistry.registerConfiguration<'ash-sans' | 'system'>({
		key: 'sessions.interfaceFontFamily',
		defaultValue: 'ash-sans',
		scope: ConfigurationScope.APPLICATION,
		parse(value: unknown) {
			if (value === 'ash-sans' || value === 'system') return value;
			throw new TypeError(localize('sessions.interfaceFontFamily.invalid', 'Choose Ash Sans or System font.'));
		},
		setting: {
			included: false,
			valueType: 'select',
			get title() { return localize('sessions.interfaceFontFamily.title', 'Interface font'); },
			get description() { return localize('sessions.interfaceFontFamily.description', 'Choose the font for Agent Window navigation, menus, tabs, and controls.'); },
			get options() {
				return [
					{ value: 'ash-sans', label: 'Ash Sans' },
					{ value: 'system', label: localize('sessions.interfaceFontFamily.system', 'System font') },
				] as const;
			},
		},
	}),
	pageTitleFontFamily: configurationRegistry.registerConfiguration<'ash-serif' | 'interface'>({
		key: 'sessions.pageTitleFontFamily',
		defaultValue: 'ash-serif',
		scope: ConfigurationScope.APPLICATION,
		schema: { type: 'string', enum: ['ash-serif', 'interface'] },
		parse(value: unknown) {
			if (value === 'ash-serif' || value === 'interface') return value;
			throw new TypeError(localize('sessions.pageTitleFontFamily.invalid', 'Choose Ash Serif or Follow interface font.'));
		},
		setting: {
			included: false,
			valueType: 'select',
			get title() { return localize('sessions.pageTitleFontFamily.title', 'Page title font'); },
			get description() { return localize('sessions.pageTitleFontFamily.description', 'Applies to catalog page titles and the welcome heading in new chats and sessions.'); },
			get options() {
				return [
					{ value: 'ash-serif', label: 'Ash Serif' },
					{ value: 'interface', label: localize('sessions.pageTitleFontFamily.interface', 'Follow interface font') },
				] as const;
			},
		},
	}),
	sidebarMica: configurationRegistry.registerConfiguration<boolean>({
		key: 'sessions.sidebarMica',
		defaultValue: false,
		scope: ConfigurationScope.APPLICATION,
		schema: { type: 'boolean' },
		parse(value: unknown): boolean {
			if (typeof value !== 'boolean') throw new TypeError(localize('sessions.sidebarMica.invalid', 'Choose whether to use Mica in the sidebar.'));
			return value;
		},
		setting: {
			included: false,
			valueType: 'boolean',
			get title() { return localize('sessions.sidebarMica.title', 'Sidebar Mica'); },
			get description() { return localize('sessions.sidebarMica.description', 'Tint the sidebar and its toolbar with the desktop wallpaper on Windows 11 22H2 or later.'); },
		},
	}),
	backgroundColor: configurationRegistry.registerConfiguration<SessionsBackgroundColor>({
		key: 'sessions.backgroundColor',
		defaultValue: 'warm',
		scope: ConfigurationScope.APPLICATION,
		schema: { type: 'string', enum: ['warm', 'cool'] },
		parse(value: unknown): SessionsBackgroundColor {
			if (value === 'warm' || value === 'cool') return value;
			throw new TypeError(localize('sessions.backgroundColor.invalid', 'Choose Warm or Cool.'));
		},
		setting: {
			included: false,
			valueType: 'select',
			get title() { return localize('sessions.backgroundColor.title', 'Background color'); },
			get description() { return localize('sessions.backgroundColor.description', 'Choose a warm or pure white background for the chat and editor area in light themes.'); },
			get options() {
				return [
					{ value: 'warm', label: localize('sessions.backgroundColor.warm', 'Warm') },
					{ value: 'cool', label: localize('sessions.backgroundColor.cool', 'Cool') },
				] as const;
			},
		},
	}),
	storageCleanupSuggestion: configurationRegistry.registerConfiguration<boolean>({
		key: 'chat.agentSessions.sessionStorageCleanupSuggestion.enabled',
		defaultValue: true,
		schema: { type: 'boolean' },
		parse(value: unknown): boolean {
			if (typeof value !== 'boolean') throw new TypeError(localize('sessions.storage.suggestionBoolean', 'Choose whether to show archived worktree cleanup suggestions.'));
			return value;
		},
		setting: {
			included: false,
			valueType: 'boolean',
			get title() { return localize('sessions.storage.suggestionTitle', 'Worktree cleanup suggestions'); },
			get description() { return localize('sessions.storage.suggestionDescription', 'Suggest cleaning up archived session worktrees when they use substantial disk space.'); },
		},
	}),
	showSessionActivityBar: configurationRegistry.registerConfiguration<boolean>({
		key: 'sessions.showSessionActivityBar',
		defaultValue: false,
		schema: { type: 'boolean' },
		parse(value: unknown): boolean {
			if (typeof value !== 'boolean') throw new TypeError(localize('sessions.sessionActivityBar.invalid', 'Choose whether to show the Session Activity Bar.'));
			return value;
		},
		setting: {
			included: false,
			valueType: 'boolean',
			get title() { return localize('sessions.sessionActivityBar.title', 'Session Activity Bar'); },
			get description() { return localize('sessions.sessionActivityBar.description', 'Show Code tool shortcuts beside the session.'); },
		},
	}),
});
