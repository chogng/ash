import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';

const registry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);

export const BROWSER_FOLLOWS_SESSION_SETTING = 'sessions.browser.followSession';

registry.registerConfiguration<boolean>({
	key: BROWSER_FOLLOWS_SESSION_SETTING,
	defaultValue: true,
	scope: ConfigurationScope.APPLICATION,
	schema: { type: 'boolean' },
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Browser follow session must be a boolean');
		return value;
	},
	setting: {
		included: false,
		valueType: 'boolean',
		get title() { return localize({ bundle: 'ash', key: 'sessions.browser.followSession' }, 'Browser follows session'); },
		get description() { return localize({ bundle: 'ash', key: 'sessions.browser.followSession.description' }, 'Keep separate browser tabs for each conversation in Chat.'); },
	},
});
/** Browser-only snapshots written before Code browser tabs joined editor working sets. */
export const LEGACY_CODE_BROWSER_STATE_KEY = 'sessions.browser.editorState';
