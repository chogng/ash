import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, observableFromEvent } from '../../../../base/common/observable.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../../../platform/storage/common/storage.js';
import { ProfileConfiguration } from '../../../../workbench/contrib/sessions/common/profile.js';
import { parseAvatar, renderAvatar } from '../../avatar/browser/avatar.js';

const avatarKey = 'sessions.profile.avatar';

export function readProfileAvatar(storage: IStorageService): string | undefined {
	return parseAvatar(storage.get(avatarKey, StorageScope.PROFILE));
}

export function setProfileAvatar(storage: IStorageService, avatar: string | null): void {
	if (avatar === null) storage.remove(avatarKey, StorageScope.PROFILE);
	else storage.store(avatarKey, avatar, StorageScope.PROFILE, StorageTarget.MACHINE);
}

export function bindProfileAvatar(element: HTMLElement, configuration: IConfigurationService, storage: IStorageService, updateLabel?: (name: string) => void): IDisposable {
	const fullName = observableConfigValue(ProfileConfiguration.fullName, '', configuration);
	const avatar = observableFromEvent(element, listener => storage.onDidChangeValue(event => {
		if (event.scope === StorageScope.PROFILE && event.key === avatarKey) listener(event);
	}), () => readProfileAvatar(storage));
	return autorun(reader => {
		const name = fullName.read(reader).trim();
		const image = avatar.read(reader);
		const initial = !image && name ? new Intl.Segmenter().segment(name).containing(0)?.segment.toLocaleUpperCase() : undefined;
		renderAvatar(element, image, initial || Lxicon.account);
		updateLabel?.(name);
	});
}
