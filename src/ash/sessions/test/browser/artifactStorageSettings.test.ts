import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import '../../contrib/preferences/electron-browser/deviceStorageSettings.contribution.js';
import { setARIAContainer } from '../../../base/browser/ui/aria/aria.js';
import { Event } from '../../../base/common/event.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { constObservable } from '../../../base/common/observable.js';
import { URI } from '../../../base/common/uri.js';
import { formatNlsMessage, setNlsResolver, resetNlsResolver } from '../../../nls.js';
import { artifactFilesChannel, artifactFilesLocation } from '../../../platform/artifactCatalog/common/artifactFiles.js';
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../platform/configuration/common/inMemoryConfigurationService.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { IMainProcessService } from '../../../platform/ipc/common/mainProcessService.js';
import type { INativeHostApi } from '../../../platform/native/common/nativeHost.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { desktopStorageChannelName, IProfileStorageService } from '../../../platform/storage/common/profileStorageService.js';
import { INativeHostService } from '../../../workbench/common/services.js';
import { getSettingsSections } from '../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { IWorkbenchEnvironmentService } from '../../../workbench/services/environment/common/environmentService.js';
import { productLanguagePackCatalogs } from '../../../workbench/services/localization/common/localizationCatalogs.js';
import { IWorkingCopyService } from '../../../workbench/services/workingCopy/common/workingCopyService.js';

test('Storage shows the active Artifact directory and switches it from the localized setting', async () => {
	const browser = new JSDOM('<body></body>');
	using window = toDisposable(() => browser.window.close());
	using aria = setARIAContainer(browser.window.document.body);
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	using locale = toDisposable(resetNlsResolver);
	using services = new InstantiationService();
	const destination = URI.file('/other/Artifacts').fsPath;
	let revealed: string | undefined;
	let selected = false;
	using configuration = new class extends InMemoryConfigurationService {
		override async reloadConfiguration(): Promise<void> { await this.updateValue(artifactFilesLocation, destination); }
	}();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IProfileStorageService, { overview: constObservable(undefined) } as unknown as IProfileStorageService);
	services.registerInstance(ICommandService, {} as ICommandService);
	services.registerInstance(INativeHostService, { revealFile: async (path: string) => { revealed = path; } } as unknown as INativeHostApi);
	services.registerInstance(IWorkbenchEnvironmentService, { userRoamingDataHome: URI.file('/profile') } as IWorkbenchEnvironmentService);
	services.registerInstance(IWorkingCopyService, { isDirty: () => false } as unknown as IWorkingCopyService);
	services.registerInstance(INotificationService, { error: assert.fail } as unknown as INotificationService);
	services.registerInstance(IMainProcessService, {
		_serviceBrand: undefined, registerChannel: () => assert.fail(),
		getChannel: name => {
			if (name === desktopStorageChannelName) return {
				listen: () => Event.None, call: async <T>(method: string) => {
					assert.equal(method, 'chooseChatFolder');
					return (selected ? '/chats' : undefined) as T;
				},
			};
			assert.equal(name, artifactFilesChannel);
			return {
				listen: () => Event.None, call: async <T>(method: string) => {
					assert.equal(method, 'relocate');
					return (selected ? destination : undefined) as T;
				}
			};
		},
	});
	const section = getSettingsSections('sessions').find(section => section.id === 'device-storage');
	assert.ok(section && 'model' in section);
	using model = services.createInstance(section.model);
	const field = (id: string) => {
		const item = model.fields.find(item => item.id === id);
		assert.ok(item?.kind === 'action');
		return item;
	};
	assert.equal(field('artifact-files').nodeId, artifactFilesLocation);
	assert.equal(field('artifact-files').label, 'Artifact 存储位置');
	await field('artifact-files').run();
	assert.equal(field('artifactLocation').description, URI.file('/profile/Artifacts').fsPath);
	selected = true;
	await field('chat-folder').run();
	assert.equal(field('chat-folder').label, '默认工作目录');
	const description = chinese.bundles['ash.sessions']?.['sessions.storage.chatFolderDescription'];
	assert.ok(description);
	assert.equal(field('chat-folder').description, description);
	assert.equal(field('chat-folder').valueLabel, '/chats');
	selected = false;
	await field('chat-folder').run();
	assert.equal(field('chat-folder').valueLabel, '/chats');
	selected = true;
	await field('artifact-files').run();
	await field('artifactLocation').run();
	assert.equal(revealed, destination);
});
