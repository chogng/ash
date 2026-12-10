import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
export const SESSIONS_LAYOUT_SCOPE_SETTING = 'sessions.experimental.layoutScope';
export type SessionEditorWorkingSetScope = 'session-shared' | 'chat-shared' | 'chat';

const registry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);

registry.registerConfiguration<SessionEditorWorkingSetScope>({
	key: SESSIONS_LAYOUT_SCOPE_SETTING,
	defaultValue: 'session-shared',
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'string', enum: ['session-shared', 'chat-shared', 'chat'] },
	parse(value: unknown): SessionEditorWorkingSetScope {
		if (value === 'session-shared' || value === 'chat-shared' || value === 'chat') { return value; }
		throw new TypeError(`Unknown Sessions layout scope: ${String(value)}`);
	},
	setting: {
		included: false,
		valueType: 'select',
		get title() { return localize('sessions.layoutScope.title', 'Layout scope'); },
		get description() { return localize('sessions.layoutScope.description', 'Keep documents per session, per chat with shared visibility, or per chat with its own visibility.'); },
		get options() {
			return [
				{ value: 'session-shared', label: localize('sessions.layoutScope.session', 'Session') },
				{ value: 'chat-shared', label: localize('sessions.layoutScope.sharedChat', 'Chat, shared visibility') },
				{ value: 'chat', label: localize('sessions.layoutScope.chat', 'Chat') },
			] as const;
		}
	},
});
