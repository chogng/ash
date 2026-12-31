import { IWorkbenchEnvironmentService } from '../../workbench/services/environment/common/environmentService.js';
import { IDefaultLogLevelsService, DefaultLogLevelsService, readDefaultLogLevels } from '../../workbench/services/log/common/defaultLogLevels.js';
import { InstantiationService } from '../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../platform/instantiation/common/serviceCollection.js';
import { SyncDescriptor } from '../../platform/instantiation/common/descriptors.js';
import '../../workbench/services/configuration/common/jsonEditingService.js';
import { FileService } from '../../platform/files/common/fileService.js';
import { UserSettings } from '../../platform/configuration/common/configurationModels.js';
import { URI } from '../../base/common/uri.js';
import { extUriBiasedIgnorePathCase } from '../../base/common/resources.js';
import { Schemas } from '../../base/common/network.js';
import { ExtensionColorThemeService } from '../../workbench/services/extensions/browser/extensionColorThemeService.js';
import type { IStorageService } from '../../platform/storage/common/storage.js';
import type { IDisposable } from '../../base/common/lifecycle.js';
import type { IFileSystemProvider } from '../../platform/files/common/files.js';
import type { LogService } from '../../platform/log/common/logServiceImpl.js';
import type { Workbench, IWorkbenchOptions } from './workbench.js';
import { DesktopWorkbench } from './desktopWorkbench.js';

export type WorkbenchCreator = (
	options: IWorkbenchOptions,
	themes: ExtensionColorThemeService,
	storage: IStorageService & IDisposable,
	logger: LogService,
	userDataFiles: IFileSystemProvider & IDisposable,
) => Workbench;

/** Prepares the window resources and starts the selected presentation. */
export async function createSessionsWorkbench(options: IWorkbenchOptions, create: WorkbenchCreator = DesktopWorkbench.create): Promise<Workbench> {
	const themes = new ExtensionColorThemeService(options.api.extensions, options.api.events);
	const logger = options.createLogService();
	let storage: IStorageService & IDisposable | undefined;
	let userDataFiles: IFileSystemProvider & IDisposable | undefined;
	try {
		const ownerWindow = options.container.ownerDocument.defaultView;
		if (!ownerWindow) { throw new Error('Sessions renderer requires an owner window'); }
		[storage, userDataFiles] = await Promise.all([
			options.createStorageService({ ownerWindow, workspaceId: 'sessions', profileId: options.profile.id }),
			options.createUserDataFileSystemProvider(),
		]);
		{
			using startupFiles = new FileService();
			using registration = startupFiles.registerProvider(Schemas.vscodeUserData, userDataFiles);
			const collection = options.serviceCollection ?? new ServiceCollection();
			using startupServices = new InstantiationService(new ServiceCollection(...collection.entries()));
			const environment = startupServices.get(IWorkbenchEnvironmentService);
			collection.set(IWorkbenchEnvironmentService, environment);
			using settings = options.initialConfiguration ? undefined :
				new UserSettings(URI.from({ scheme: Schemas.vscodeUserData, path: '/user/settings.json' }), {}, extUriBiasedIgnorePathCase, startupFiles, logger);
			const [levels, configuration] = await Promise.all([
				readDefaultLogLevels(startupFiles, environment, logger),
				settings?.loadConfiguration(),
			]);
			logger.setLevel(levels.default);
			collection.set(IDefaultLogLevelsService, new SyncDescriptor(DefaultLogLevelsService, [levels]));
			options = { ...options, serviceCollection: collection, initialConfiguration: options.initialConfiguration ?? configuration?.toJSON() };
		}
		return create(options, themes, storage, logger, userDataFiles);
	} catch (error) {
		userDataFiles?.dispose();
		logger.error('startup', 'Agents startup failed', error);
		logger.dispose();
		storage?.dispose();
		themes.dispose();
		throw error;
	}
}
