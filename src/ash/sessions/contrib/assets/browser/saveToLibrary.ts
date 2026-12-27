import { localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ISavedAssets } from './savedAssets.js';

export async function saveToLibrary(services: ServicesAccessor, save: (library: ISavedAssets) => Promise<void>): Promise<void> {
	const notifications = services.get(INotificationService);
	try {
		await save(services.get(ISavedAssets));
		notifications.info(localize('sessions.assets.saved', 'Saved to Your library · Assets'));
	} catch (error) {
		notifications.error(String(error));
	}
}
