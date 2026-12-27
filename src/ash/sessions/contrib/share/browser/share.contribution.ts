import { localize } from '../../../../nls.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { runShare, shareCommand } from './shareActions.js';
import { configuredOrigin, defaultShareOrigin, IShareService, ShareService, shareServiceUrl } from './shareService.js';

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: shareServiceUrl,
	defaultValue: defaultShareOrigin,
	scope: ConfigurationScope.APPLICATION_MACHINE,
	parse: configuredOrigin,
	setting: {
		valueType: 'text',
		placeholder: defaultShareOrigin,
		title: localize('sessions.share.serviceTitle', 'Ash share service'),
		description: localize('sessions.share.serviceDescription', 'The service that hosts public links shared from Ash.'),
	},
});

registerSingleton(IShareService, ShareService, InstantiationType.Delayed);
CommandsRegistry.register(shareCommand.id, runShare);
