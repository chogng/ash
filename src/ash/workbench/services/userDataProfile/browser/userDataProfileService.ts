import { URI } from '../../../../base/common/uri.js';
import { Schemas } from '../../../../base/common/network.js';
import type { IUserDataProfileService } from '../common/userDataProfile.js';

/** Owns the UI profile identity independently of the connected workspace or backend. */
export class UserDataProfileService implements IUserDataProfileService {
	declare readonly _serviceBrand: undefined;
	public readonly currentProfile = Object.freeze({
		id: 'default',
		isDefault: true,
		name: 'Default',
		location: URI.from({ scheme: Schemas.vscodeUserData, path: '/user' }),
		settingsResource: URI.from({ scheme: Schemas.vscodeUserData, path: '/user/settings.json' }),
		tasksResource: URI.from({ scheme: Schemas.vscodeUserData, path: '/user/tasks.json' }),
		keybindingsResource: URI.from({ scheme: Schemas.vscodeUserData, path: '/user/keybindings.json' }),
	});
}
