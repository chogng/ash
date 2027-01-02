import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { type IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { ICloudService } from '../../../services/cloud/browser/cloud.js';
import { cloudCommands } from './cloud.js';
import { CloudAccountPrompts } from './cloudAccount.js';

const accountState = new RawContextKey<'none' | 'signedIn' | 'signedOut'>('ashCloud.accountState', 'none');

export function bindCloudAccount(cloud: ICloudService, context: IContextKeyService, host: IHostService) {
	const store = new DisposableStore();
	const state = accountState.bindTo(context);
	const update = () => state.set(cloud.accountId ? 'signedIn' : 'signedOut');
	// Other desktop windows share the same main-process account. Do not hold up local work on startup.
	const restore = () => {
		void cloud.resolveOrigin().catch(() => undefined).then(() => {
			if (!store.isDisposed) update();
		});
	};
	store.add(toDisposable(() => state.reset()));
	store.add(cloud.onDidChangeAccount(update));
	store.add(host.onDidChangeFocus(focused => { if (focused) restore(); }));
	restore();
	return store;
}

export function registerCloudAccountActions(): void {
	for (const signIn of [true, false]) {
		const when = accountState.isEqualTo(signIn ? 'signedOut' : 'signedIn');
		registerAction2(class extends Action2 {
			constructor() {
				super({
					id: signIn ? cloudCommands.signIn : cloudCommands.signOut,
					title: signIn ? localize2('sessions.cloud.menuSignIn', 'Sign in to Ash Cloud') : localize2('sessions.cloud.menuSignOut', 'Sign out of Ash Cloud'),
					icon: signIn ? Lxicon.cloud : Lxicon.signOut,
					precondition: when, f1: true,
					menu: { id: Menus.AccountMenu, group: '1_cloud', when },
				});
			}

			override async run(accessor: ServicesAccessor): Promise<void> {
				const cloud = accessor.get(ICloudService);
				if (!cloud.supportsPersonal) return;
				const notifications = accessor.get(INotificationService);
				const prompts = new CloudAccountPrompts(cloud, accessor.get(IQuickInputService), accessor.get(IDialogService));
				const id = cloud.accountId;
				try {
					if (signIn && !id) {
						await prompts.signIn('login');
						if (cloud.email) notifications.info(localize('sessions.cloud.signedIn', 'Signed in to Ash Cloud as {0}.', cloud.email));
					} else if (!signIn && id) {
						await prompts.signOut(id);
						if (!cloud.accountId) notifications.info(localize('sessions.cloud.signedOutHere', 'Signed out of Ash Cloud on this device.'));
					}
				} catch (error) {
					notifications.error(toErrorMessage(error));
				}
			}
		});
	}
}
