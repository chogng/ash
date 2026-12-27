import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { HelpIcon } from '../../../../base/browser/ui/button/helpIcon.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenu } from '../../../../base/browser/ui/dropdown/dropdown.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Separator } from '../../../../base/common/actions.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createSettingRow, setSettingRowTitle } from '../../../../workbench/browser/settingRow.js';
import type { SettingsCompositionItem, SettingsCompositionModel, SettingsSectionContext } from '../../../../workbench/contrib/preferences/browser/settingsTree.js';
import { ProfileConfiguration } from '../../../../workbench/contrib/sessions/common/profile.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { DefaultSettings } from '../../../../workbench/services/preferences/common/preferencesModels.js';
import { bindProfileAvatar, readProfileAvatar, setProfileAvatar } from '../../accounts/browser/profileAvatar.js';
import { changeAvatarLabel, chooseAvatarLabel, createAvatarUpload, maxAvatarSizeMB, pickAvatar, resetAvatarLabel } from '../../avatar/browser/avatarPicker.js';

export function createProfileSettings(instantiation: IInstantiationService, context: SettingsSectionContext): SettingsCompositionModel {
	const resources = new DisposableStore();
	const token = cancelOnDispose(resources);
	const storage = instantiation.invokeFunction(accessor => accessor.get(IStorageService));
	const configuration = instantiation.invokeFunction(accessor => accessor.get(IConfigurationService));
	const menus = instantiation.invokeFunction(accessor => accessor.get(IContextMenuService));
	const parent = context.overlayContainer ?? context.container;
	const document = parent.ownerDocument;
	const { element, copy } = createSettingRow(document);
	element.classList.add('ash-profile-photo-row');
	const label = h(document, 'span');
	setSettingRowTitle(element, label);
	copy.append(label);
	const portrait = h(document, 'span', { attributes: { 'aria-hidden': 'true' } });
	const button = resources.add(new Button(element, { ...defaultButtonStyles, label: '', presentation: 'quiet' }));
	button.element.append(portrait);
	appendIcon(Lxicon.edit, button.element);
	resources.add(bindProfileAvatar(portrait, configuration, storage));
	const upload = createAvatarUpload(element, resources, image => setProfileAvatar(storage, image), busy => {
		button.enabled = !busy;
		if (!busy) button.focus();
	});
	resources.add(new DropdownMenu(button.element, () => {
		upload.clearError();
		const current = readProfileAvatar(storage);
		return Separator.join([
			{
				id: 'profile.uploadPhoto', label: localize('sessions.profile.uploadPhoto', 'Upload photo'), icon: Lxicon.imageSimple, tooltip: '', enabled: true,
				run: () => {
					button.focus();
					upload.open();
				},
			},
			{
				id: 'profile.chooseAvatar', label: chooseAvatarLabel.value, icon: Lxicon.shape, tooltip: '', enabled: true,
				run: async () => {
					const selected = await pickAvatar(parent, token, current, instantiation.getOptional(IHostService), 'gallery');
					if (token.isCancellationRequested) return;
					if (selected !== undefined) setProfileAvatar(storage, selected);
					button.focus();
				},
			},
		], current ? [{
			id: 'profile.resetAvatar', label: resetAvatarLabel.value, icon: Lxicon.account, tooltip: '', enabled: true,
			run: () => {
				setProfileAvatar(storage, null);
				button.focus();
			},
		}] : []);
	}, {
		showContextMenu: delegate => menus.showContextMenu({
			...delegate, ariaLabel: changeAvatarLabel.value, anchorAlignment: AnchorAlignment.Right, gap: 6,
			menuWidth: 'content', iconPlacement: 'leading-with-trailing-check',
		}),
	}));
	const help = resources.add(new MutableDisposable<HelpIcon>());
	const items = (): SettingsCompositionItem[] => {
		const settings = new DefaultSettings();
		label.textContent = localize('sessions.profile.photo', 'Profile photo');
		const description = localize('sessions.profile.photoDescription', 'PNG, JPEG or WebP images up to {0} MB are supported. The sidebar shows this photo on this device only. The first character of the full name appears by default.', maxAvatarSizeMB);
		help.value = new HelpIcon(copy, localize('sessions.profile.photoHelp', 'About profile photos'), description);
		button.element.setAttribute('aria-describedby', help.value.descriptionId);
		button.element.setAttribute('aria-label', changeAvatarLabel.value);
		button.setTitle(changeAvatarLabel.value);
		return [
			{ kind: 'control', id: 'profile.avatar', title: label.textContent, description, keywords: ['avatar', changeAvatarLabel.value], element },
			...Object.values(ProfileConfiguration).map((key): SettingsCompositionItem => ({
				kind: 'setting', setting: { ...settings.get(key), hideDescription: key !== ProfileConfiguration.preferredName },
			})),
		];
	};
	let rows = items();
	resources.add(onDidChangeLanguage(() => { rows = items(); }));
	return Object.assign(resources, { onDidChange: Event.None, getItems: () => rows });
}
