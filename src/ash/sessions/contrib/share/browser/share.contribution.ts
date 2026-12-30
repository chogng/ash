import { localize } from '../../../../nls.js';
import { ashCloudPrivateChat, ashCloudServer } from '../../../../platform/ashCloud/common/ashCloud.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { runShare, shareCommand } from './shareActions.js';
import { configuredOrigin, IShareService, ShareService } from './shareService.js';
import { AshCloudService, IAshCloudService } from './ashCloudService.js';
import './ashCloudSettings.js';

const registry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);
registry.registerConfiguration({
	key: ashCloudServer,
	defaultValue: '',
	scope: ConfigurationScope.APPLICATION_MACHINE,
	parse: (value: unknown) => value === '' ? '' : configuredOrigin(value),
	setting: {
		valueType: 'text',
		placeholder: 'https://…',
		title: localize('sessions.cloud.server', 'Ash Cloud server'),
		description: localize('sessions.cloud.serverDetail', 'Use one HTTPS address for Share, Sites and Files. Leave empty to disable publishing.'),
	},
});
registry.registerConfiguration({
	key: ashCloudPrivateChat,
	defaultValue: false,
	scope: ConfigurationScope.APPLICATION_MACHINE,
	parse(value: unknown) {
		if (typeof value !== 'boolean') throw new TypeError('Expected a boolean');
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('sessions.cloud.private', 'Open shared chats only in Ash'),
		description: localize('sessions.cloud.privateDetail', 'Use the private Ash Cloud listener for chat links. Recipients need Ash and network access.'),
	},
});

registerSingleton(IAshCloudService, AshCloudService, InstantiationType.Delayed);
registerSingleton(IShareService, ShareService, InstantiationType.Delayed);
CommandsRegistry.register(shareCommand.id, runShare);
