import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { test } from 'mocha';
import { Emitter } from '../../../../../base/common/event.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { BrowserCloudHostService } from '../../../../../platform/cloud/browser/browserCloudHostService.js';
import type { AccountRequest, PersonalSession } from '../../../../../platform/cloud/common/cloudHost.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { type IInputOptions, IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { CommandService } from '../../../../../workbench/services/commands/common/commandService.js';
import { TestConfigurationService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import type { IHostService } from '../../../../../workbench/services/host/browser/host.js';
import { ICloudService } from '../../../../services/cloud/browser/cloud.js';
import '../../browser/cloud.contribution.js';
import { cloudCommands } from '../../browser/cloud.js';
import { bindCloudAccount } from '../../browser/cloudAccountMenu.js';
import { CloudService } from '../../browser/cloudService.js';

test('desktop account menu signs into Cloud, respects cancellation and follows session revocation', async () => {
	using services = new InstantiationService();
	using commands = new CommandService(services);
	using context = new ContextKeyService();
	using configuration = new TestConfigurationService();
	using focus = new Emitter<boolean>();
	const menus = new MenuService(commands, context);
	const actions = () => menus.getMenuActions(Menus.AccountMenu).flatMap(([, items]) => items)
		.filter(item => item.id === cloudCommands.signIn || item.id === cloudCommands.signOut);
	const origin = 'https://cloud.example.test';
	const email = 'member@example.test';
	const password = 'test account password';
	const requests: AccountRequest[] = [];
	let session: PersonalSession | undefined;
	let approved = false;
	let revoked = false;
	const host = Object.assign(new BrowserCloudHostService(), {
		accountDirectory: async () => origin,
		personal: async (refresh: boolean) => {
			if (refresh && revoked) session = undefined;
			return session;
		},
		account: async (request: AccountRequest) => {
			requests.push(request);
			if (request.kind === 'login') session = { email, accountId: 'a'.repeat(32), origin, token: 'b'.repeat(64) };
			if (request.kind === 'logout') session = undefined;
			return { status: 200 };
		},
	});
	using cloud = new CloudService(configuration, host);
	services.registerInstance(ICloudService, cloud);
	services.registerInstance(IQuickInputService, { input: async (input: IInputOptions) => input.password ? password : email } as IQuickInputService);
	services.registerInstance(IDialogService, { confirm: async () => ({ confirmed: approved }) } as unknown as IDialogService);
	const notices: string[] = [];
	services.registerInstance(INotificationService, { info: (text: string) => { notices.push(text); }, error: assert.fail } as unknown as INotificationService);
	assert.deepEqual(actions(), []);
	using binding = bindCloudAccount(cloud, context, { onDidChangeFocus: focus.event } as IHostService);
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(actions().map(a => a.id), [cloudCommands.signIn]);
	await actions()[0].run();
	assert.equal(cloud.origin, origin);
	assert.equal(cloud.email, email);
	assert.deepEqual(requests.at(-1), { kind: 'login', email, password, directory: origin });
	assert.deepEqual(actions().map(a => a.id), [cloudCommands.signOut]);
	await actions()[0].run();
	assert.equal(cloud.email, email);
	approved = true;
	await actions()[0].run();
	assert.equal(cloud.email, undefined);
	assert.equal(requests.at(-1)?.kind, 'logout');
	assert.equal(notices.length, 2);
	assert.deepEqual(actions().map(a => a.id), [cloudCommands.signIn]);
	await actions()[0].run();
	const network = mock.method(globalThis, 'fetch', async (url: URL) => url.pathname === '/health'
		? new Response(null, { headers: { 'X-Ash-Cloud-Protocol': '1', 'X-Ash-Share-Protocol': '1' } })
		: new Response(null, { status: 401 }));
	try {
		revoked = true;
		assert.equal(await cloud.getManagement(), undefined);
		assert.deepEqual(actions().map(a => a.id), [cloudCommands.signIn]);
	} finally { network.mock.restore(); }
});
