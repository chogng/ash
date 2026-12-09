import type { URI } from '../../base/common/uri.js';
import { isConfigured, type IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { localize } from '../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../platform/registry/common/platform.js';
import { ActivityBarPosition, type SideBarLocation } from '../../workbench/common/configuration.js';

export type SessionsLayoutStyle = 'modern' | 'flat';
export type SessionsBackgroundColor = 'warm' | 'cool';
const detailsPositions = ['top', 'bottom', 'left', 'right', 'floating'] as const;
export type SessionsDetailsPosition = (typeof detailsPositions)[number];

const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);

/** Built-in Git owns the configurable prefix. Code retains its default for automatic worktree branches. */
export function worktreeBranchPrefix(configuration: IConfigurationService, resource: URI): string {
	const key = 'git.branchPrefix';
	if (!configurationRegistry.getConfiguration(key)) return 'ash/';
	const prefix = configuration.inspect<string>(key, { resource });
	return prefix.policyValue ?? (isConfigured(prefix) ? prefix.value : 'ash/');
}

export const SessionsRunCodeReviewCommandId = 'sessions.codeReview.run';

export const sessionsCodeReviewDelivery = configurationRegistry.registerConfiguration<'inline' | 'separate'>({
	key: 'sessions.codeReview.delivery',
	defaultValue: 'separate',
	scope: ConfigurationScope.APPLICATION,
	schema: { type: 'string', enum: ['inline', 'separate'] },
	parse(value) {
		if (value === 'inline' || value === 'separate') return value;
		throw new TypeError(localize('sessions.git.reviewDelivery.invalid', 'Choose Current conversation or Separate conversation.'));
	},
	setting: {
		included: false,
		valueType: 'select',
		get title() { return localize('sessions.git.reviewDelivery', 'Review results'); },
		get description() { return localize('sessions.git.reviewDelivery.description', 'Start /review in the current conversation or in a separate review conversation.'); },
		get options() {
			return [
				{ value: 'inline', label: localize('sessions.git.reviewDelivery.inline', 'Current conversation') },
				{ value: 'separate', label: localize('sessions.git.reviewDelivery.separate', 'Separate conversation') },
			] as const;
		},
	},
});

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

export type SessionsActivityBarLocation = Exclude<ActivityBarPosition, ActivityBarPosition.HIDDEN> | SideBarLocation | 'auto' | 'windowEdge';

export function isWindowEdgeActivityBar(location: SessionsActivityBarLocation): boolean {
	return location === 'auto' || location === 'windowEdge';
}

/** Side from which a vertical rail opens its anchored menus and hovers. */
export function getSessionsActivityBarSide(location: SessionsActivityBarLocation): SideBarLocation | undefined {
	return isWindowEdgeActivityBar(location) || location === 'left' ? 'left' : location === 'right' ? 'right' : undefined;
}

export function getSessionsActivityBarLocationOptions(): readonly { value: SessionsActivityBarLocation; label: string; }[] {
	return [
		{ value: 'auto', get label() { return localize('sessions.activityBar.location.auto', 'Automatic'); } },
		{ value: 'windowEdge', get label() { return localize('sessions.activityBar.location.windowEdge', 'Inside Left'); } },
		{ value: ActivityBarPosition.DEFAULT, get label() { return localize('sessions.activityBar.location.sidebar', 'Sidebar'); } },
		{ value: 'left', get label() { return localize('workbench.sideBar.location.left', 'Left'); } },
		{ value: 'right', get label() { return localize('workbench.sideBar.location.right', 'Right'); } },
		{ value: ActivityBarPosition.TOP, get label() { return localize('workbench.activityBarPositionTop', 'Top'); } },
		{ value: ActivityBarPosition.BOTTOM, get label() { return localize('workbench.activityBarPositionBottom', 'Bottom'); } },
	];
}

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
	chatInputLayout: configurationRegistry.registerConfiguration<'compact' | 'stacked'>({
		key: 'sessions.chat.inputLayout',
		defaultValue: 'compact',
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
			get description() { return localize('sessions.chat.inputLayout.description', 'Single line expands as text grows. Stacked keeps the controls below the text.'); },
			get options() {
				return [
					{ value: 'compact', label: localize('sessions.chat.inputLayout.compact', 'Single line') },
					{ value: 'stacked', label: localize('sessions.chat.inputLayout.stacked', 'Stacked') },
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
			get description() { return localize('sessions.backgroundColor.description', 'Choose a warm or pure white background for the conversation and editor area in light themes.'); },
			get options() {
				return [
					{ value: 'warm', label: localize('sessions.backgroundColor.warm', 'Warm') },
					{ value: 'cool', label: localize('sessions.backgroundColor.cool', 'Cool') },
				] as const;
			},
		},
	}),
	activityBarLocation: configurationRegistry.registerConfiguration<SessionsActivityBarLocation>({
		key: 'sessions.activityBar.location',
		defaultValue: 'auto',
		parse(value: unknown): SessionsActivityBarLocation {
			if (value === ActivityBarPosition.DEFAULT) return ActivityBarPosition.DEFAULT;
			if (value === ActivityBarPosition.TOP) return ActivityBarPosition.TOP;
			if (value === ActivityBarPosition.BOTTOM) return ActivityBarPosition.BOTTOM;
			if (value === 'left' || value === 'right' || value === 'auto' || value === 'windowEdge') return value;
			// Restore navigation for profiles that saved the former Hidden option.
			if (value === ActivityBarPosition.HIDDEN) return 'auto';
			throw new TypeError(`Unknown Sessions Activity Bar location: ${String(value)}`);
		},
		setting: {
			included: false,
			valueType: 'select',
			get title() { return localize('sessions.activityBar.location.title', 'Activity Bar position'); },
			get description() { return localize('sessions.activityBar.location.description', 'Automatic places the Activity Bar outside the desktop window without taking focus. Inside Left is used when external placement is unavailable.'); },
			get options() { return getSessionsActivityBarLocationOptions(); },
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
			get description() { return localize('sessions.sessionActivityBar.description', 'Show Code tool shortcuts beside the conversation.'); },
		},
	}),
	layoutStyle: configurationRegistry.registerConfiguration<SessionsLayoutStyle>({
		key: 'sessions.layoutStyle',
		defaultValue: 'flat',
		parse(value: unknown): SessionsLayoutStyle {
			if (value === 'modern' || value === 'flat') return value;
			throw new TypeError(`Unknown Sessions layout style: ${String(value)}`);
		},
		setting: {
			included: false,
			valueType: 'select',
			get title() { return localize('sessions.layoutStyle.title', 'Layout style'); },
			get description() { return localize('sessions.layoutStyle.description', 'Flat places panes edge to edge. Modern uses inset tool cards and rounded lower corners.'); },
			get options() {
				return [
					{ value: 'modern', label: localize('sessions.layoutStyle.modern', 'Modern') },
					{ value: 'flat', label: localize('sessions.layoutStyle.flat', 'Flat') },
				] as const;
			}
		},
	}),
});
