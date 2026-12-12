import { localize } from '../../../../nls.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { maxDisabledChatTools } from './chatContextService.js';
import type { StartTurnOptions } from './chatService.js';
import { withComputerUseAccess } from './computerUse.js';

const toolName = /^[a-zA-Z0-9_-]{1,128}$/u;

export const disabledChatTools = Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration<readonly string[]>({
	key: 'chat.tools.disabled',
	scope: ConfigurationScope.APPLICATION,
	defaultValue: [],
	schema: {
		type: 'array', uniqueItems: true, maxItems: maxDisabledChatTools,
		items: { type: 'string', pattern: toolName.source },
		description: localize({ bundle: 'ash.settings', key: 'toolCatalog.setting' }, 'Tool IDs excluded from new chat messages in this profile.'),
	},
	parse(value: unknown) {
		if (Array.isArray(value) && value.length <= maxDisabledChatTools && new Set(value).size === value.length
			&& value.every(id => typeof id === 'string' && toolName.test(id))) return value;
		throw new TypeError(localize({ bundle: 'ash.settings', key: 'toolCatalog.invalid' }, 'Enter up to {0} distinct tool IDs.', maxDisabledChatTools));
	},
});

/** The picker and message submission apply the same restrictions to the host's scope. */
export function configuredChatToolScope(configuration: IConfigurationService, scope?: StartTurnOptions['toolScope']): StartTurnOptions['toolScope'] {
	const current = withComputerUseAccess(configuration, scope);
	const excluded = configuration.getValue<readonly string[]>(disabledChatTools);
	if (!excluded?.length) return current;
	return { ...current, disabled: [...new Set([...current?.disabled ?? [], ...excluded])] };
}
