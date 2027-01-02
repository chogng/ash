import assert from 'node:assert/strict';
import { test } from 'mocha';
import { URI } from '../../../../../base/common/uri.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { WorkbenchContributionsRegistry, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { ShareService } from '../../../../../workbench/contrib/share/browser/shareService.js';
import { type IShareableItem, IShareService } from '../../../../../workbench/contrib/share/common/share.js';
import { TestConfigurationService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { BrowserCloudHostService } from '../../../../../platform/cloud/browser/browserCloudHostService.js';
import { ICloudService } from '../../../../services/cloud/browser/cloud.js';
import { CloudService } from '../../../cloud/browser/cloudService.js';
import { IShareLinkService, type IShareSource, shareCommand } from '../../browser/share.js';
import { ShareLinkService } from '../../browser/shareLinkService.js';
import '../../browser/share.contribution.js';

test('Sessions Share offers the built-in provider alongside other providers without exposing the preview', async () => {
	using context = new ContextKeyService();
	using configuration = new TestConfigurationService();
	using services = new InstantiationService();
	const copied: string[] = [];
	let choose = false;
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IContextKeyService, context);
	services.registerInstance(ICodeEditorService, { getActiveCodeEditor: () => null } as unknown as ICodeEditorService);
	services.registerInstance(IClipboardService, { writeText: async (value: string) => { copied.push(value); } } as IClipboardService);
	services.registerInstance(IDialogService, { error: async (message: string) => assert.fail(message) } as unknown as IDialogService);
	services.registerInstance(IQuickInputService, {
		pick: async (items: IQuickPickItem[]) => {
			assert.deepEqual(items.map(item => item.label), ['Share snapshot', 'Copy reference']);
			return choose ? items[1] : undefined;
		},
	} as unknown as IQuickInputService);
	services.registerSingleton(ICloudService, () => new CloudService(services.get(IConfigurationService), new BrowserCloudHostService()));
	services.registerSingleton(IShareLinkService, () => services.createInstance(ShareLinkService));
	services.registerSingleton(IShareService, () => services.createInstance(ShareService));
	using host = WorkbenchContributionsRegistry.createHost(services, error => { throw error; }, ['sessions.contrib.share']);
	await host.advance(WorkbenchPhase.BlockRestore);
	const source: IShareSource = {
		resource: URI.file('/example.html'), title: 'Private draft', previewText: 'Local content',
		render: () => assert.fail('Unexpected snapshot'),
	};
	let received: IShareableItem | undefined;
	using alternative = services.get(IShareService).registerShareProvider({
		id: 'reference', label: 'Copy reference', priority: 10, selector: { scheme: 'file' },
		async provideShare(item) { received = item; return 'reference'; },
	});
	const run = () => services.invokeFunction(CommandsRegistry.getCommand(shareCommand.id)!, source);
	await run();
	assert.equal(received, undefined);
	assert.deepEqual(copied, []);
	choose = true;
	await run();
	assert.deepEqual(received, { resourceUri: source.resource });
	assert.deepEqual(copied, ['reference']);
	const links = services.get(IShareLinkService);
	assert.equal(links.getShareSession(received!), undefined);
	assert.equal(links.sharingResources.get().size, 0);
});
