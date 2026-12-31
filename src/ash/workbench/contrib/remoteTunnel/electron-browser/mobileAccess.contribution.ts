import './media/mobileAccess.css';
import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { mobileAccessChannel, mobileAccessCommand, mobileInvitation, parseMobileRelay, type MobileAccessStatus } from '../../../../platform/remoteTunnel/common/mobileAccess.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../browser/parts/dialogs/dialog.js';
import { AppServerAvailableContext, IsSessionsWindowContext } from '../../../common/contextkeys.js';
import { IChatSessionNavigationService } from '../../../services/chat/common/chatSessionNavigationService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { Menus } from '../../sessions/browser/menus.js';
import { ISessionsService } from '../../sessions/browser/sessionsService.js';
import { getAgentWindowMode } from '../../sessions/common/sessionContextKeys.js';

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: mobileAccessCommand,
			title: localize2({ bundle: 'ash.workbench', key: 'mobileAccess.connect' }, 'Connect Phone…'),
			icon: Lxicon.deviceMobile, f1: true, precondition: AppServerAvailableContext.isEqualTo(true),
			menu: [
				{ id: Menus.AccountMenu, group: 'navigation', order: 2 },
				{ id: Menus.SessionTitleBarMore, group: 'navigation', order: 8 },
			],
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const quickInput = accessor.get(IQuickInputService);
		const progress = accessor.get(IProgressService);
		const storage = accessor.get(IStorageService);
		const channel = accessor.get(IMainProcessService).getChannel(mobileAccessChannel);
		const context = accessor.get(IContextKeyService);
		const mode = context.getValue(IsSessionsWindowContext.key) ? getAgentWindowMode(context) : 'code';
		const navigation = accessor.getOptional(IChatSessionNavigationService);
		const sessions = accessor.getOptional(ISessionsService);
		const chat = mode === 'chat' ? sessions?.chatSelection.get() : undefined;
		const target = mode === 'code' ? navigation?.getActiveConversation() : chat?.kind === 'thread' ? chat : undefined;
		const notifications = accessor.get(INotificationService);
		const container = accessor.get(ILayoutService).activeContainer;
		const host = accessor.get(IHostService);
		const clipboard = accessor.get(IClipboardService);
		let status = await channel.call<MobileAccessStatus>('status');
		if (status.state === 'otherWindow') {
			notifications.info(localize({ bundle: 'ash.workbench', key: 'mobileAccess.otherWindow' }, 'Manage phone access in the Ash window that started it.'));
			return;
		}
		if (status.state === 'starting') return;
		if (status.state === 'inactive') {
			const choice = status.configured ? { kind: 'configured' } : await quickInput.pick([
				...(status.cloud ? [{
					kind: 'cloud', label: localize({ bundle: 'ash.workbench', key: 'mobileAccess.cloud' }, 'Ash Cloud'),
					description: localize({ bundle: 'ash.workbench', key: 'mobileAccess.cloudDetail' }, 'Scan to connect with end-to-end encryption'),
				}] : []),
				{ kind: 'tunnel', label: localize({ bundle: 'ash.workbench', key: 'mobileAccess.tunnel' }, 'Remote tunnel'), description: localize({ bundle: 'ash.workbench', key: 'mobileAccess.tunnelDetail' }, 'Connect over the internet using a trusted SSH relay and HTTPS proxy') },
				{ kind: 'local', label: localize({ bundle: 'ash.workbench', key: 'mobileAccess.forwarded' }, 'USB or SSH'), description: localize({ bundle: 'ash.workbench', key: 'mobileAccess.forwardedDetail' }, 'Forward a local port to the phone') },
				{ kind: 'https', label: localize({ bundle: 'ash.workbench', key: 'mobileAccess.https' }, 'HTTPS on a trusted network'), description: localize({ bundle: 'ash.workbench', key: 'mobileAccess.httpsDetail' }, 'Use a certificate trusted by the phone') },
			], { title: localize({ bundle: 'ash.workbench', key: 'mobileAccess.connect' }, 'Connect Phone…') });
			if (!choice) return;
			const tunnel = choice.kind === 'tunnel';
			let relay: string | undefined;
			let origin: string | undefined;
			if (tunnel) {
				relay = (await quickInput.input({
					title: localize({ bundle: 'ash.workbench', key: 'mobileAccess.relay' }, 'SSH relay alias and proxy target port (default 5175)'),
					placeHolder: 'ash-relay:5175',
					value: storage.get('mobileAccess.relay', StorageScope.PROFILE),
					validateInput: async value => parseMobileRelay(value.trim()) ? undefined : localize({ bundle: 'ash.workbench', key: 'mobileAccess.relayInvalid' }, 'Enter an OpenSSH alias, optionally followed by a port from 1024 to 65535.'),
				}))?.trim();
				if (!relay) return;
			}
			if (tunnel || choice.kind === 'https') {
				origin = await quickInput.input({
					title: tunnel ? localize({ bundle: 'ash.workbench', key: 'mobileAccess.publicAddress' }, 'Public HTTPS address of the relay proxy')
						: localize({ bundle: 'ash.workbench', key: 'mobileAccess.address' }, 'Desktop HTTPS address reachable from the phone'),
					value: tunnel ? storage.get('mobileAccess.origin', StorageScope.PROFILE) : undefined,
					placeHolder: tunnel ? 'https://ash.example.com' : 'https://ash.example.test:5175',
					validateInput: async value => {
						try {
							const url = new URL(value);
							if (url.protocol === 'https:' && url.origin === value && url.port !== '0' && url.hostname !== '0.0.0.0' && url.hostname !== '[::]') return undefined;
						} catch { /* Show the same guidance for malformed addresses. */ }
						return localize({ bundle: 'ash.workbench', key: 'mobileAccess.invalid' }, 'Enter an HTTPS origin, for example https://ash.example.test:5175');
					},
				});
				if (!origin) return;
			}
			const command = choice.kind === 'cloud' ? 'startCloud' : relay ? 'startTunnel' : origin ? 'startHttps' : 'start';
			status = await progress.withProgress({
				location: ProgressLocation.Notification, cancellable: true, delay: 750,
				title: localize({ bundle: 'ash.workbench', key: 'mobileAccess.starting' }, 'Setting up phone access…'),
			}, () => channel.call<MobileAccessStatus>(command, relay ? { relay, origin } : origin), () => { void channel.call('stop').catch(error => notifications.error(error)); });
			if (relay && origin && status.state === 'pairing') {
				storage.store('mobileAccess.relay', relay, StorageScope.PROFILE, StorageTarget.MACHINE);
				storage.store('mobileAccess.origin', origin, StorageScope.PROFILE, StorageTarget.MACHINE);
			}
		}
		if (status.state !== 'pairing' && status.state !== 'paired' && status.state !== 'reconnecting') return;

		using resources = new DisposableStore();
		const document = container.ownerDocument;
		const content = h(document, 'div', { className: 'ash-mobile-access' });
		const feedback = h(document, 'p');
		feedback.setAttribute('role', 'status');
		const qr = h(document, 'img');
		qr.width = qr.height = 256;
		qr.alt = localize({ bundle: 'ash.workbench', key: 'mobileAccess.qr' }, 'Scan this QR code to connect to Ash');
		content.append(qr, feedback);
		let url: string | undefined;
		const copy = resources.add(new Button(content, {
			...defaultButtonStyles, label: localize({ bundle: 'ash.workbench', key: 'mobileAccess.copy' }, 'Copy Link'), icon: Lxicon.copy,
			onClick: () => {
				if (url) void clipboard.writeText(url).then(() => {
					if (url) feedback.textContent = localize({ bundle: 'ash.workbench', key: 'mobileAccess.copied' }, 'Pairing link copied. Keep it private.');
				}, error => notifications.error(error));
			},
		}));
		let revision = 0;
		const showStatus = async () => {
			const request = ++revision;
			const latest = await channel.call<MobileAccessStatus>('status');
			if (resources.isDisposed || request !== revision) return;
			if (latest.state === 'pairing') {
				const { renderSVG } = await import('uqr');
				const address = target ? await navigation?.prepareConversationLink?.(target.sessionId, target.threadId).catch(() => undefined) : undefined;
				if (resources.isDisposed || request !== revision) return;
				qr.hidden = copy.hidden = false;
				url = mobileInvitation(latest.link, mode, address);
				qr.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(renderSVG(url, { border: 4 }));
				feedback.textContent = new URL(url).protocol === 'https:'
					? localize({ bundle: 'ash.workbench', key: 'mobileAccess.scan' }, 'Scan within five minutes on a trusted phone. The link works once.')
					: localize({ bundle: 'ash.workbench', key: 'mobileAccess.forward' }, 'Forward port {0} to the phone over USB or SSH, then scan within five minutes.', new URL(url).port);
				if (target && address?.connectionAuthority !== 'local') {
					feedback.textContent += ' ' + localize({ bundle: 'ash.workbench', key: 'mobileAccess.catalog' }, 'The phone will open the local session list.');
				}
				return;
			}
			url = undefined;
			qr.removeAttribute('src');
			qr.hidden = copy.hidden = true;
			feedback.textContent = latest.state === 'paired' && latest.encrypted
				? localize({ bundle: 'ash.workbench', key: 'mobileAccess.encrypted' }, 'Phone paired. Session content is end-to-end encrypted. Reopen Connect Phone to stop access.')
				: latest.state === 'paired'
					? localize({ bundle: 'ash.workbench', key: 'mobileAccess.paired' }, 'Phone paired. Both devices can use the same sessions. Reopen Connect Phone to stop access.')
					: latest.state === 'reconnecting' ? localize({ bundle: 'ash.workbench', key: 'mobileAccess.reconnecting' }, 'Reconnecting the phone tunnel…')
						: localize({ bundle: 'ash.workbench', key: 'mobileAccess.ended' }, 'Phone access has ended.');
		};
		resources.add(channel.listen<void>('onDidChange')(() => { void showStatus().catch(error => notifications.error(error)); }));
		await showStatus();
		const dialog = resources.add(new Dialog(container, localize({ bundle: 'ash.workbench', key: 'mobileAccess.title' }, 'Phone Access'), [
			localize({ bundle: 'ash.workbench', key: 'mobileAccess.done' }, 'Done'), localize({ bundle: 'ash.workbench', key: 'mobileAccess.stop' }, 'Stop Access'),
		], createWorkbenchDialogOptions({
			layout: 'form', type: 'none', cancelId: 0,
			renderBody: body => body.append(content),
		}, host)));
		const result = await dialog.show();
		if (result.button === 1) await channel.call('stop');
	}
});
