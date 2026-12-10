import '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { resetNlsResolver } from '../../../../../nls.js';
import { MenuId, MenusRegistry } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IQuickInputService, QuickInputType, type IQuickPick, type IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { TestQuickInputService } from '../../../../../platform/quickinput/test/browser/testQuickInputService.js';
import { TestUriIdentityServices } from '../../../../../platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { IEditorPart } from '../../../../browser/parts/editor/editorPart.js';
import { ExtensionFileTemplateRegistry } from '../../../../services/extensions/common/extensionFileTemplate.js';
import { IExtensionService } from '../../../../services/extensions/common/extensionService.js';
import { initializeTestLocalization } from '../../../../services/localization/test/common/localizationTestUtils.js';
import { BrowserTextModelService } from '../../../../services/textmodelResolver/browser/browserTextModelService.js';
import { ITextModelResourceService } from '../../../../services/textmodelResolver/common/textModelResourceService.js';
import type { ITextResourceStore } from '../../../../services/textmodelResolver/common/textResourceStore.js';
import { UntitledTextEditorInput } from '../../../../services/untitled/common/untitledTextEditorInput.js';
import { IUntitledTextEditorService, UntitledTextEditorService } from '../../../../services/untitled/common/untitledTextEditorService.js';
import { BrowserWorkingCopyService } from '../../../../services/workingCopy/browser/browserWorkingCopyService.js';
import { IWorkingCopyService } from '../../../../services/workingCopy/common/workingCopyService.js';
import '../../browser/snippets.contribution.js';

const commandId = 'workbench.action.files.newFileFromTemplate';
const template = {
	id: 'builtin.typescript.class',
	extensionId: 'ash.typescript',
	label: 'TypeScript Class',
	languageId: 'typescript',
	body: 'export class Example {}\n',
	description: 'Create a class',
};

test('New File from Template keeps its command palette and File menu registrations', () => {
	const paletteItems = MenusRegistry.getMenuItems(MenuId.CommandPalette).filter(item => 'command' in item && item.command.id === commandId);
	assert.equal(paletteItems.length, 1);
	const fileItems = MenusRegistry.getMenuItems(MenuId.MenubarFileMenu).filter(item => 'command' in item && item.command.id === commandId);
	assert.deepEqual(fileItems.map(item => ({ group: item.group, order: item.order })), [{ group: '1_file', order: 0 }]);
});

test('New File from Template opens the selected catalog entry as an untitled editor', async () => {
	using resources = new DisposableStore();
	const fixture = createFixture(resources);
	fixture.templates.replace([
		{ id: 'builtin.plain', extensionId: 'ash.text', label: 'Plain text', languageId: 'plaintext', body: 'Unselected' },
		template,
	]);
	const catalog = fixture.templates.currentCatalog;
	fixture.run();
	const picker = getTemplatePicker(fixture.quickInput);
	assert.equal(picker.placeholder, 'Select a file template');
	const items = picker.items.filter((item): item is IQuickPickItem => !('type' in item));
	assert.deepEqual(items.map(({ label, description, detail }) => ({ label, description, detail })), [
		{ label: 'Plain text', description: 'ash.text', detail: undefined },
		{ label: 'TypeScript Class', description: 'ash.typescript', detail: 'Create a class' },
	]);

	picker.activeItems = [items[1]!];
	await fixture.quickInput.accept();
	assert.equal(fixture.quickInput.currentQuickInput, undefined);
	assert.equal(fixture.opened.length, 1);
	const input = fixture.opened[0];
	assert.ok(input instanceof UntitledTextEditorInput);
	assert.equal(input.resource.toString(), 'untitled:/Untitled-1');
	assert.equal(input.label, 'Untitled-1');
	assert.equal(input.initialText, template.body);
	assert.equal(input.languageId, template.languageId);
	assert.equal(fixture.templates.currentCatalog, catalog);
});

test('New File from Template creates no draft for an empty catalog or a cancelled picker', async () => {
	using resources = new DisposableStore();
	const fixture = createFixture(resources);
	fixture.run();
	assert.equal(fixture.quickInput.currentQuickInput, undefined);

	fixture.templates.replace([template]);
	initializeTestLocalization('zh-CN');
	try {
		fixture.run();
		const picker = getTemplatePicker(fixture.quickInput);
		assert.equal(picker.placeholder, '选择文件模板');
		await fixture.quickInput.cancel();
		assert.equal(fixture.quickInput.currentQuickInput, undefined);
	} finally {
		resetNlsResolver();
	}
	assert.deepEqual(fixture.opened, []);
	assert.equal(fixture.untitled.get(URI.parse('untitled:/Untitled-1')), undefined);
});

function getTemplatePicker(quickInput: IQuickInputService): IQuickPick<IQuickPickItem> {
	const picker = quickInput.currentQuickInput;
	assert.equal(picker?.type, QuickInputType.QuickPick);
	return picker as IQuickPick<IQuickPickItem>;
}

function createFixture(resources: DisposableStore) {
	const container = document.body.appendChild(document.createElement('div'));
	resources.add(toDisposable(() => container.remove()));
	const uriIdentity = resources.add(new TestUriIdentityServices());
	const quickInput = resources.add(new TestQuickInputService({ container }));
	const models = resources.add(uriIdentity.createInstance(BrowserTextModelService, {
		onDidChange: Event.None,
		resolve: async request => ({ resource: request.resource, text: request.bootstrapText ?? '', revision: undefined }),
		save: async () => ({ revision: undefined }),
	} satisfies ITextResourceStore, {}));
	const services = resources.add(new InstantiationService());
	services.registerInstance(IWorkingCopyService, resources.add(uriIdentity.createInstance(BrowserWorkingCopyService)));
	services.registerInstance(ITextModelResourceService, models);
	const untitled = resources.add(services.createInstance(UntitledTextEditorService));
	const templates = resources.add(new ExtensionFileTemplateRegistry());
	const opened: UntitledTextEditorInput[] = [];
	services.registerInstance(IExtensionService, { fileTemplates: templates } satisfies Pick<IExtensionService, 'fileTemplates'> as unknown as IExtensionService);
	services.registerInstance(IQuickInputService, quickInput);
	services.registerInstance(IUntitledTextEditorService, untitled);
	services.registerInstance(IEditorPart, {
		openEditor: async (input: UntitledTextEditorInput) => { opened.push(input); },
	} as unknown as IEditorPart);
	const command = CommandsRegistry.getCommand(commandId);
	assert.ok(command);
	return { opened, quickInput, templates, untitled, run: () => services.invokeFunction(command) };
}
