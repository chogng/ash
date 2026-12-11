import type { DisposableStore } from '../../../base/common/lifecycle.js';
import { CommandsRegistry } from '../../../platform/commands/common/commands.js';
import type { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { ILogService } from '../../../platform/log/common/log.js';
import { IExtensionHostService } from '../../services/extensionHost/common/extensionHostService.js';
import { AppServerExtensionHostService } from '../../services/extensionHost/browser/appServerExtensionHostService.js';

/** Starts the runtime after the window creates its editor and view services. */
export function startExtensionHost(services: InstantiationService, windowLifetime: DisposableStore): Promise<void> {
	const log = services.get(ILogService);
	const service = services.createInstance(AppServerExtensionHostService, CommandsRegistry, 30_000);
	// Release the extension's registrations before disposing the window services they target.
	windowLifetime.add(service);
	services.registerInstance(IExtensionHostService, service);
	const ready = service.start();
	void ready.catch(error => log.error('extensionHost', 'Executable Extension Host activation failed', error));
	return ready;
}
