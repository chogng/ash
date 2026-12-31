import type { URI } from '../../../../base/common/uri.js';
import { type AccessibilityReductionConfiguration, parseAccessibilityReductionConfiguration } from '../../../../platform/accessibility/common/accessibility.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { Registry } from '../../../../platform/registry/common/platform.js';

export type SessionsBackgroundColor = 'warm' | 'cool';
const detailsPositions = ['top', 'bottom', 'left', 'right', 'floating'] as const;
export type SessionsDetailsPosition = (typeof detailsPositions)[number];
const layoutScopes = ['session-shared', 'chat-shared', 'chat'] as const;
export type SessionsLayoutScope = (typeof layoutScopes)[number];

const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
type SessionsChatInputLayout = 'auto' | 'compact' | 'stacked';
const defaultChatInputLayout = 'auto';

export function observeSessionsChatInputLayout(configuration: IConfigurationService) {
	return observableConfigValue<SessionsChatInputLayout>(SessionsConfiguration.chatInputLayout, defaultChatInputLayout, configuration);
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
	conversationScene: configurationRegistry.registerConfiguration<string>({
		key: 'sessions.conversationScene',
		defaultValue: '',
		scope: ConfigurationScope.APPLICATION,
		schema: { type: 'string', maxLength: 12304 },
		parse(value: unknown) {
			if (typeof value === 'string' && value.length <= 12304) return value;
			throw new TypeError(localize('sessions.scene.invalid', 'Choose a chat background from the available scenes.'));
		},
	}),
	layoutScope: configurationRegistry.registerConfiguration<SessionsLayoutScope>({
		key: 'sessions.layoutScope',
		defaultValue: 'chat',
		scope: ConfigurationScope.WINDOW,
		tags: ['experimental'],
		schema: { type: 'string', enum: [...layoutScopes] },
		parse(value: unknown) {
			const scope = layoutScopes.find(scope => scope === value);
			if (scope) return scope;
			throw new TypeError(localize('sessions.layoutScope.invalid', 'Choose a Code layout scope.'));
		},
		setting: {
			included: false,
			valueType: 'select',
			get title() { return localize('sessions.layoutScope.title', 'Code layout scope'); },
			get description() { return localize('sessions.layoutScope.description', 'Choose how Code remembers editor tabs and side panel visibility. Workspace sessions can share panel visibility. Reload the window to apply changes.'); },
			get options() {
				return [
					{ value: 'chat', label: localize('sessions.layoutScope.chat', 'Tabs and panel per thread') },
					{ value: 'chat-shared', label: localize('sessions.layoutScope.chatShared', 'Tabs per thread, shared panel') },
					{ value: 'session-shared', label: localize('sessions.layoutScope.sessionShared', 'Tabs per session, shared panel') },
				] as const;
			},
		},
	}),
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
	chatInputLayout: configurationRegistry.registerConfiguration<SessionsChatInputLayout>({
		key: 'sessions.chat.inputLayout',
		defaultValue: defaultChatInputLayout,
		scope: ConfigurationScope.APPLICATION,
		schema: { type: 'string', enum: ['auto', 'compact', 'stacked'] },
		parse(value: unknown) {
			if (value === 'auto' || value === 'compact' || value === 'stacked') return value;
			throw new TypeError(localize('sessions.chat.inputLayout.invalid', 'Choose Automatic, Single line or Stacked.'));
		},
		setting: {
			included: false,
			valueType: 'select',
			get title() { return localize('sessions.chat.inputLayout.title', 'Chat input layout'); },
			get description() { return localize('sessions.chat.inputLayout.description', 'In Chat and Code, Automatic starts with two lines. For replies, it moves controls below the text if the placeholder or reply cannot fit beside them. Single line expands as text grows. Stacked always keeps the controls below the text.'); },
			get options() {
				return [
					{ value: 'auto', label: localize('sessions.chat.inputLayout.auto', 'Automatic') },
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
			get title() { return localize({ bundle: 'ash.settings', key: 'reduceMotion.title' }, 'Motion'); },
			description: '',
			get options() {
				return [
					{ value: 'auto', label: localize({ bundle: 'ash.settings', key: 'reduceMotion.auto' }, 'System') },
					{ value: 'on', label: localize({ bundle: 'ash.settings', key: 'reduceMotion.reduced' }, 'Reduced') },
					{ value: 'off', label: localize({ bundle: 'ash.settings', key: 'reduceMotion.full' }, 'Full') },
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
			if (typeof value !== 'boolean') throw new TypeError(localize('sessions.sidebarMica.invalid', 'Choose whether to use a translucent sidebar.'));
			return value;
		},
		setting: {
			included: false,
			valueType: 'boolean',
			get title() { return localize('sessions.sidebarMica.title', 'Translucent sidebar'); },
			get description() { return localize('sessions.sidebarMica.description', 'Let the background show through the sidebar.'); },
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
	runWorktreeCreatedTasks: configurationRegistry.registerConfiguration<boolean>({
		key: 'chat.agentHost.runWorktreeCreatedTasks',
		scope: ConfigurationScope.APPLICATION,
		defaultValue: true,
		schema: { type: 'boolean' },
		parse(value: unknown): boolean {
			if (typeof value !== 'boolean') throw new TypeError(localize('sessions.worktreeTasks.invalid', 'Choose whether to run tasks in new worktrees.'));
			return value;
		},
		setting: {
			included: false,
			valueType: 'boolean',
			get title() { return localize('sessions.worktreeTasks.title', 'Run tasks in new worktrees'); },
			get description() { return localize('sessions.worktreeTasks.description', 'When automatic tasks are allowed, run tasks marked with inAgents and worktreeCreated once in each new agent host worktree.'); },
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
	sessionActivityBarFixedColumn: configurationRegistry.registerConfiguration<boolean>({
		key: 'sessions.sessionActivityBar.fixedColumn',
		defaultValue: false,
		schema: { type: 'boolean' },
		parse(value: unknown): boolean {
			if (typeof value !== 'boolean') throw new TypeError(localize('sessions.sessionActivityBar.invalidPosition', 'Choose whether to dock the session activity bar.'));
			return value;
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
			get description() { return localize('sessions.sessionActivityBar.description', 'Show shortcuts for Changes, Files, and Browser in Code.'); },
		},
	}),
});
