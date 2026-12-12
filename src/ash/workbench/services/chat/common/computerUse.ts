import { localize } from '../../../../nls.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import type { StartTurnOptions } from './chatService.js';

type ComputerUseAccess = 'control' | 'view' | 'off';

export const computerUseAccess = Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration<ComputerUseAccess>({
	key: 'chat.computerUse.access',
	defaultValue: 'control',
	scope: ConfigurationScope.APPLICATION,
	schema: { type: 'string', enum: ['control', 'view', 'off'] },
	parse(value: unknown): ComputerUseAccess {
		if (value === 'control' || value === 'view' || value === 'off') { return value; }
		throw new TypeError(localize('chat.computerUse.invalidAccess', 'Choose a window access level.'));
	},
	setting: {
		included: false,
		valueType: 'select',
		get title() { return localize('chat.computerUse.access', 'Window access'); },
		get description() { return localize('chat.computerUse.accessDescription', 'Applies to new messages. The agent can only access a window selected for that turn. View only allows reading the window and taking screenshots.'); },
		get options() {
			return [
				{ value: 'control', label: localize('chat.computerUse.control', 'View and control') },
				{ value: 'view', label: localize('chat.computerUse.view', 'View only') },
				{ value: 'off', label: localize('chat.computerUse.off', 'Off') },
			] as const;
		},
	},
});

/** Narrow the tools offered for a new turn. The desktop host still requires a window grant each turn. */
export function withComputerUseAccess(configuration: IConfigurationService, scope?: StartTurnOptions['toolScope']): StartTurnOptions['toolScope'] {
	const access = configuration.getValue<ComputerUseAccess>(computerUseAccess);
	if (access === 'control' || access === undefined) { return scope; }
	const disabled = new Set(scope?.disabled);
	disabled.add('computer_use_act');
	if (access === 'off') {
		disabled.add('computer_use_select_window');
		disabled.add('computer_use_observe');
		disabled.add('computer_use_release');
	}
	return { ...scope, disabled: [...disabled] };
}
