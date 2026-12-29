import { derived } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { ChatPreferredNameSettingId } from '../../../../platform/chat/common/chatSettings.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions, type IBooleanConfigurationSettingSchema, type IConfigurationPropertySchema, type IConfigurationRegistry, type ITextConfigurationSettingSchema } from '../../../../platform/configuration/common/configurationRegistry.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { Registry } from '../../../../platform/registry/common/platform.js';

export const ProfileConfiguration = {
	fullName: 'sessions.profile.fullName',
	preferredName: ChatPreferredNameSettingId,
	greetByName: 'sessions.profile.greetByName',
} as const;

function profileSetting(setting: ITextConfigurationSettingSchema | IBooleanConfigurationSettingSchema): IConfigurationPropertySchema {
	return {
		...(setting.valueType === 'boolean' ? { type: 'boolean', default: true } : { type: 'string', default: '' }),
		get description() { return setting.description; },
		ashSetting: setting,
	};
}

Registry.as<IConfigurationRegistry>(Extensions.Configuration).updateConfigurations({
	remove: [],
	add: [{
		id: 'sessions.profile',
		scope: ConfigurationScope.APPLICATION,
		properties: {
			[ProfileConfiguration.fullName]: profileSetting({
				included: false, valueType: 'text', placeholder: '',
				get title() { return localize('sessions.profile.fullName', 'Full name'); },
				get description() { return localize('sessions.profile.fullNameDescription', 'Name shown in the sidebar.'); },
			}),
			[ProfileConfiguration.preferredName]: profileSetting({
				included: false, valueType: 'text',
				get title() { return localize('sessions.profile.preferredName', 'Preferred name'); },
				get placeholder() { return localize('sessions.profile.optionalName', 'Optional'); },
				get description() { return localize('sessions.profile.preferredNameDescription', 'The model receives this name with each message. If left blank, only the welcome message uses the full name.'); },
			}),
			[ProfileConfiguration.greetByName]: profileSetting({
				included: false, valueType: 'boolean',
				get title() { return localize('sessions.profile.greetByName', 'Greet by name in this app'); },
				get description() { return localize('sessions.profile.greetByNameDescription', 'Include the preferred name in new chat welcome messages.'); },
			}),
		},
	}],
});

export function profileInitial(name: string): string | undefined {
	return new Intl.Segmenter().segment(name.trim()).containing(0)?.segment.toLocaleUpperCase();
}

export function observeGreetingName(configuration: IConfigurationService) {
	const fullName = observableConfigValue(ProfileConfiguration.fullName, '', configuration);
	const preferredName = observableConfigValue(ProfileConfiguration.preferredName, '', configuration);
	const greetByName = observableConfigValue(ProfileConfiguration.greetByName, true, configuration);
	return derived(reader => {
		if (!greetByName.read(reader)) return undefined;
		return preferredName.read(reader).trim() || fullName.read(reader).trim() || undefined;
	});
}
