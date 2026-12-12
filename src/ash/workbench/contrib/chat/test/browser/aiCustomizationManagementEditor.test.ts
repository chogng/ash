import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { SettingsSearchQuery } from '../../../preferences/browser/settingsTreeModels.js';
import { Schemas } from '../../../../../base/common/network.js';
import { IWorkbenchHostService } from '../../../../services/host/common/workbenchHostService.js';
import { IEditorService, type EditorOpenOptions, type EditorOpenTarget } from '../../../../services/editor/common/editorService.js';
import type { IResourceEditorInput } from '../../../../common/editor.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { createTestFileService } from '../../../../test/common/testEditorServices.js';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, suite } from 'mocha';
import { mock } from 'node:test';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { formatNlsMessage, resetNlsResolver } from '../../../../../nls.js';
import { browserEnvironment } from '../../../../../editor/test/browser/testEditorDom.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { ILocalizationService } from '../../../../services/localization/common/localizationService.js';
import { WorkbenchLocalizationService } from '../../../../services/localization/browser/workbenchLocalizationService.js';
import { initializeTestLocalization } from '../../../../services/localization/test/common/localizationTestUtils.js';
import { BrowserContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { IAppServerHookApi, IAppServerSkillApi, type HookSource } from '../../../../../platform/agentHost/common/appServerApi.js';
import { createDisconnectedRendererApi } from '../../../../browser/rendererApi.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { darkColorTheme } from '../../../../../platform/theme/common/colorTheme.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IAppServerRemoteAgentService } from '../../../../services/remote/common/appServerRemoteAgentService.js';
import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { TestWorkspaceService } from '../../../../services/configuration/test/common/testServices.js';
import type { ITextFileSaveEvent } from '../../../../services/textfile/common/textFileService.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { BrowserWorkingCopyService } from '../../../../services/workingCopy/browser/browserWorkingCopyService.js';
import { IWorkingCopyService } from '../../../../services/workingCopy/common/workingCopyService.js';
import { TestUriIdentityServices } from '../../../../../platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { IPromptsService } from '../../common/promptSyntax/service/promptsService.js';
import { PromptsService } from '../../common/promptSyntax/service/promptsServiceImpl.js';
import { AICustomizationManagementEditor } from '../../browser/aiCustomization/aiCustomizationManagementEditor.js';
import { HooksManagementWidget, HooksSettings } from '../../browser/aiCustomization/hooksManagementWidget.js';
import { hookTemplates } from '../../browser/aiCustomization/hookTemplates.js';
import { installHookTemplate } from '../../browser/promptSyntax/hookActions.js';

const document = browserEnvironment.window.document;
const source: HookSource = { namespace: 'directory:fixture', configPath: '/fixture/.ash/hooks.toml', pausedEvents: [], hooks: [{ id: 'directory:fixture:hook:test', event: 'preToolUse', enabled: false, program: '/synthetic/check', args: ['two words'], toolNames: [] }] };

function setup(resources: DisposableStore, read: () => Promise<readonly HookSource[]>, localization: ILocalizationService = { whenReady: Promise.resolve(), translate: (_bundle, _key, fallback, parameters) => formatNlsMessage(fallback, parameters) }) {
	const services = resources.add(new InstantiationService());
	const keys = resources.add(new ContextKeyService());
	const files = resources.add(createTestFileService(resources.add(new InMemoryFileSystemProvider())));
	services.registerInstance(IFileService, files);
	const views = resources.add(new BrowserContextViewService(document.body));
	const theme = resources.add(new TestThemeService(darkColorTheme));
	const workspace = resources.add(new TestWorkspaceService({ id: 'fixture', folders: [{ id: 'folder', name: 'fixture', index: 0, uri: URI.file('/fixture') }] }));
	const saved = resources.add(new Emitter<ITextFileSaveEvent>());
	const hooks = { onDidChangeHooks: Event.None, list: read };
	const remote = { connection: { kind: 'local' as const, generation: 1 }, connectionState: 'connected' as const, onDidChangeConnection: Event.None, onDidChangeConnectionState: Event.None, reconnect: async () => ({ kind: 'alreadyConnected' as const }), rollbackRuntime: async () => ({ kind: 'cancelled' as const }) };
	services.registerInstance(IAppServerHookApi, hooks);
	services.registerInstance(IAppServerSkillApi, createDisconnectedRendererApi().skills);
	services.registerInstance(IWorkbenchHostService, { downloadText: () => { throw new Error('Unexpected download'); } });
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IWorkspaceContextService, workspace);
	services.registerInstance(IAppServerRemoteAgentService, remote);
	services.registerInstance(IChatSessionNavigationService, { getActiveConversation: () => undefined } as IChatSessionNavigationService);
	services.registerInstance(ILocalizationService, localization);
	services.registerInstance(IContextViewService, views);
	services.registerInstance(IQuickInputService, {} as IQuickInputService);
	services.registerInstance(IContextKeyService, keys);
	services.registerInstance(IAccessibleViewService, { ...toDisposable(() => { }), getOpenAriaHint: () => undefined, show: () => false, disableHint: async () => { }, showAccessibleViewHelp: () => { } });
	services.registerInstance(IThemeService, theme);
	services.registerInstance(IStorageService, { onWillSaveState: Event.None } as IStorageService);
	assert.throws(() => services.createInstance(HooksManagementWidget, document.body, {}), /textFileService/u);
	services.registerInstance(ITextFileService, { onDidSave: saved.event, onDidChangeFiles: Event.None, resolve: async () => assert.fail('Management must not resolve text files itself'), save: async () => assert.fail('Management must not persist text files itself') });
	const workingCopyServices = resources.add(new TestUriIdentityServices(files));
	services.registerInstance(IWorkingCopyService, resources.add(workingCopyServices.createInstance(BrowserWorkingCopyService)));
	const pane = resources.add(services.createInstance(AICustomizationManagementEditor));
	const container = document.createElement('main');
	document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	pane.create(container);
	return { pane, container, workspace, saved, files, services };
}

async function waitForRefresh(container: HTMLElement): Promise<void> {
	const surface = container.querySelector('section')!;
	if (surface.getAttribute('aria-busy') === 'false') return;
	await new Promise<void>(resolve => {
		const observer = new browserEnvironment.window.MutationObserver(() => {
			if (surface.getAttribute('aria-busy') !== 'false') return;
			observer.disconnect();
			resolve();
		});
		observer.observe(surface, { attributes: true, attributeFilter: ['aria-busy'] });
	});
}

test('Hook management renders source-owned event descriptions and status through the Chinese window catalog', async () => {
	initializeTestLocalization('zh-CN');
	try {
		using resources = new DisposableStore();
		const localization = resources.add(new WorkbenchLocalizationService());
		const { pane, container } = setup(resources, async () => [source], localization);
		pane.setVisible(true);
		await waitForRefresh(container);
		assert.match(container.querySelector('[role="status"]')?.textContent ?? '', /^\d+ 种事件 · 已配置 1 个 Hook$/u);
		assert.equal(container.querySelector('[data-hook-event="preToolUse"] .ash-hooks-event-description')?.textContent, '工具执行前');
	} finally { resetNlsResolver(); }
});

test('Hook management refreshes a saved configuration through the owning text-file event, preserving disclosure and search', async () => {
	using resources = new DisposableStore();
	let reads = 0;
	const { pane, container, saved } = setup(resources, async () => { reads++; return [source]; });
	pane.setVisible(true);
	await waitForRefresh(container);
	const row = container.querySelector<HTMLDetailsElement>(`[data-hook-id="${source.hooks[0].id}"]`)!;
	assert.ok(row);
	row.open = true;
	const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
	search.value = 'synthetic';
	search.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		saved.fire({ resource: URI.file('/fixture/unrelated.toml'), content: '', revision: '1' });
		mock.timers.tick(100);
		assert.equal(reads, 1);
		saved.fire({ resource: URI.file(source.configPath), content: '', revision: '2' });
		mock.timers.tick(100);
		await waitForRefresh(container);
		assert.equal(reads, 2);
		assert.equal(container.querySelector(`[data-hook-id="${source.hooks[0].id}"]`), row);
		assert.equal(row.open, true);
		assert.equal(search.value, 'synthetic');
		assert.equal(container.querySelector('section')!.getAttribute('aria-busy'), 'false');
		pane.setVisible(false);
		saved.fire({ resource: URI.file(source.configPath), content: '', revision: '3' });
		mock.timers.tick(100);
		assert.equal(reads, 2);
	} finally { mock.timers.reset(); }
});

test('Hook management rejects a late response after its workspace changes and reports the current failure', async () => {
	using resources = new DisposableStore();
	const pending = new DeferredPromise<readonly HookSource[]>();
	let reads = 0;
	const { pane, container, workspace } = setup(resources, () => ++reads === 1 ? pending.p : Promise.reject(new Error('current read failed')));
	pane.setVisible(true);
	workspace.updateWorkspace({ id: 'next', folders: [] });
	await waitForRefresh(container);
	await pending.complete([source]);
	await waitForRefresh(container);
	assert.match(container.querySelector('[role="status"]')!.textContent!, /current read failed/u);
	assert.equal(container.querySelectorAll('.ash-hooks-declaration').length, 0);
	assert.equal(container.querySelector('section')!.getAttribute('aria-busy'), 'false');
});

test('Hook templates create disabled declarations, keep comments and reject duplicate or stale additions', async () => {
	using resources = new DisposableStore();
	const { files, services } = setup(resources, async () => []);
	const target: HookSource = { ...source, namespace: 'user', configPath: '/profile/hooks.toml', hooks: [], setEnablement: async () => assert.fail('Unexpected enablement') };
	const file = URI.from({ scheme: Schemas.vscodeUserData, path: '/user/hooks.toml' });
	const templates = hookTemplates();
	assert.equal(new Set(templates.map(item => item.id)).size, 8);
	const install = (index: number, check = () => { }) => services.invokeFunction(installHookTemplate, target, templates[index], check);
	await install(0);
	const initial = (await files.readFile(file)).content;
	assert.ok(initial.includes('matcher.toolNames = ["shell-command"]'));
	await assert.rejects(install(0), /already in use/u);
	await assert.rejects(install(1, () => { throw new Error('scope changed'); }), /scope changed/u);
	assert.equal((await files.readFile(file)).content, initial);
	await files.writeFile({ resource: file, content: '# existing\r\n' + initial.replaceAll('\n', '\r\n') });
	for (let i = 1; i < templates.length; i++) await install(i);
	const saved = (await files.readFile(file)).content;
	assert.ok(saved.startsWith('# existing\r\n'));
	assert.equal(saved.replaceAll('\r\n', '').includes('\n'), false);
	assert.equal(saved.match(/enablement = "disabled"/gu)?.length, templates.length);
	assert.equal(saved.includes('enabledBuiltins'), false);
	for (const template of templates) {
		assert.ok(saved.includes(`id = "user:hook:${template.id}"`));
		assert.ok(template.args.every(arg => !!arg.trim() && !/[\r\n\0]/u.test(arg)));
	}
});

test('Hook templates run project scripts, emit a lint decision, and log only the supplied event', async () => {
	const cwd = await mkdtemp(join(tmpdir(), 'ash-hook-templates-'));
	try {
		const templates = hookTemplates();
		const run = (name: string) => {
			const template = templates.find(item => item.event === name)!;
			const input = JSON.stringify({ event: { name, toolName: 'fixture' }, dir: cwd });
			return execFileSync(process.execPath, template.args, { cwd, input, encoding: 'utf8', timeout: 10000 });
		};
		assert.equal(run('preToolUse'), '');
		const record = 'node -e "require(\'node:fs\').appendFileSync(\'called\', process.env.npm_lifecycle_event + \' \')"';
		const scripts = {
			lint: 'node -e "process.exit(1)"',
			format: record, typecheck: record, test: record, 'worktree:prepare': record,
		};
		await writeFile(join(cwd, 'package.json'), JSON.stringify({ name: 'hook-fixture', scripts }));
		assert.equal(JSON.parse(run('preToolUse')).decision, 'deny');
		assert.equal(run('postToolUse'), '');
		assert.equal(run('stop'), '');
		assert.equal(run('worktreeCreate'), '');
		assert.equal(await readFile(join(cwd, 'called'), 'utf8'), 'format typecheck test worktree:prepare ');
		for (const [event, log] of [['postToolUseFailure', 'failures'], ['preCompact', 'progress'], ['sessionEnd', 'sessions']]) {
			assert.equal(run(event), '');
			const line = JSON.parse(await readFile(join(cwd, '.ash', 'hook-logs', `${log}.jsonl`), 'utf8'));
			assert.deepEqual(line.event, { name: event, toolName: 'fixture' });
			assert.equal(line.dir, undefined);
		}
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
});

test('Hook settings project stable declaration nodes for the selected Code project', async () => {
	using resources = new DisposableStore();
	const uppercaseHook = { ...source.hooks[0], id: 'directory:fixture:hook:Test' };
	const { workspace, services } = setup(resources, async () => [{ ...source, hooks: [...source.hooks, uppercaseHook] }]);
	const changed = resources.add(new Emitter<void>());
	const fixture = { id: 'code-fixture', name: 'Fixture project', folders: [URI.file('/fixture')] };
	const other = { id: 'code-other', name: 'Other project', folders: [URI.file('/other')] };
	let projects = [fixture, other];
	const model = resources.add(services.createInstance(HooksSettings, {
		context: { container: document.body, openFormDialog: async () => assert.fail('Unexpected draft') },
		projects: { onDidChange: changed.event, list: async () => projects },
		session: { onDidChange: Event.None, getId: () => 'code-session' },
	}));
	const scope = () => {
		const [section] = model.getItems(new SettingsSearchQuery(''));
		assert.equal(section.kind, 'form');
		const tabs = section.model.fields.find(field => field.kind === 'tabs')!;
		const event = section.children?.flatMap(child => child.kind === 'group' ? child.children : []).find(item => item.kind === 'form' && item.model.itemId === 'sessions.hooks.pretooluse');
		assert.ok(event?.kind === 'form');
		return { tabs, event, busy: section.model.ariaBusy };
	};
	async function refresh(run: () => void): Promise<void> {
		const done = new DeferredPromise<void>();
		using listener = model.onDidChange(() => { if (!scope().busy) void done.complete(); });
		run();
		await done.p;
	}
	await refresh(() => {
		model.setVisible(true);
		assert.equal(scope().event.model.disclosure?.count, undefined);
	});
	assert.equal(scope().event.model.disclosure?.count, 0);
	assert.deepEqual(scope().tabs.options.map(tab => tab.label), ['Global', 'Fixture project', 'Other project']);
	scope().tabs.setValue('project:code-fixture');
	const [first, second] = scope().event.children!;
	assert.equal(first.kind, 'form');
	assert.equal(second.kind, 'form');
	assert.equal(first.model.itemId, 'sessions.hooks.hook.directory%3Afixture%3Ahook%3Atest');
	const exact = new SettingsSearchQuery(`@id:${first.model.itemId}`);
	assert.equal(exact.matches({ ...first.model, id: first.model.itemId }), true);
	assert.equal(exact.matches({ ...second.model, id: second.model.itemId }), false);
	assert.equal(scope().event.model.disclosure?.count, 2);
	assert.equal(scope().event.model.disclosure?.expanded, true);
	scope().event.model.disclosure!.setExpanded(false);
	assert.equal(scope().event.model.disclosure?.expanded, false);
	const [result] = model.getItems(exact);
	assert.ok(result.kind === 'form');
	const match = result.children?.find(item => item.kind === 'form' && item.model.itemId === 'sessions.hooks.pretooluse');
	assert.ok(match?.kind === 'form' && match.model.disclosure?.expanded);
	assert.equal(scope().event.model.disclosure?.expanded, false);
	scope().tabs.setValue('project:code-other');
	assert.equal(scope().event.model.disclosure?.count, undefined);
	await refresh(() => workspace.updateWorkspace({ id: 'different-workspace', folders: [] }));
	assert.equal(scope().tabs.value, 'project:code-other');
	projects = [{ ...fixture, name: 'Renamed project' }];
	await refresh(() => changed.fire());
	assert.deepEqual(scope().tabs.options.map(tab => tab.label), ['Global', 'Renamed project']);
	assert.equal(scope().tabs.value, 'user');
	scope().tabs.setValue('project:code-fixture');
	const readOnly = scope().event.children?.[0];
	assert.ok(readOnly?.kind === 'form');
	const details = readOnly.model.fields.find(field => field.kind === 'details');
	assert.ok(details);
	assert.ok(details.lines.some(line => line.includes('/synthetic/check')));
	assert.ok(details.lines.some(line => line.includes(source.configPath)));
});

test('Hook settings opens existing TOML without a draft before source discovery', async () => {
	using resources = new DisposableStore();
	const { services, files } = setup(resources, async () => [{ namespace: 'user', configPath: '/profile/hooks.toml', pausedEvents: [], hooks: [] }]);
	const resource = URI.from({ scheme: Schemas.vscodeUserData, path: '/user/hooks.toml' });
	const original = '# Existing Hook notes\r\n';
	await files.createDirectory(URI.from({ scheme: Schemas.vscodeUserData, path: '/user' }));
	await files.writeFile({ resource, content: original }, { create: true, overwrite: false });
	services.registerInstance(ITextModelService, {
		createModelReference: async () => assert.fail('Opening an empty event should leave model loading to the editor'),
	} as unknown as ITextModelService);
	const opened = new DeferredPromise<{ input: IResourceEditorInput; options: EditorOpenOptions; target: EditorOpenTarget; }>();
	services.registerInstance(IEditorService, {
		openEditor: (input: IResourceEditorInput, options: EditorOpenOptions, target: EditorOpenTarget) => opened.complete({ input, options, target }),
	} as IEditorService);
	const model = resources.add(services.createInstance(HooksSettings, {
		context: { container: document.body, openFormDialog: async () => assert.fail('Unexpected draft') },
		projects: { onDidChange: Event.None, list: async () => [] },
		session: { onDidChange: Event.None, getId: () => undefined },
	}));
	model.setVisible(true);
	const [section] = model.getItems(new SettingsSearchQuery(''));
	assert.equal(section.kind, 'form');
	const row = section.children?.flatMap(child => child.kind === 'group' ? child.children : []).find(item => item.kind === 'form' && item.model.itemId === 'sessions.hooks.pretooluse');
	assert.ok(row?.kind === 'form');
	const action = row.model.fields.find(field => field.kind === 'action');
	assert.ok(action?.enabled);
	await action.run();
	const { input, options, target } = await opened.p;
	assert.equal(input.resource.toString(), resource.toString());
	assert.equal(target, 'modalGroup');
	assert.equal(input.initialText, undefined);
	assert.equal(options.selection, undefined);
	assert.equal((await files.readFile(resource)).content, original);
});


suite('aiCustomization browser component', () => {
	const browserTests = useBrowserTests();
	for (const locale of ['en', 'zh-CN'] as const) {
		test(`Hook management preserves keyboard focus, disclosure and search across save and reopening (${locale})`, async function () {
			const { page } = browserTests;
			const testInfo = browserTests.info;

			await page.setViewportSize({ width: 960, height: 800 });
			await page.goto(`/aiCustomization.html?locale=${locale}&hc`);
			const pane = page.locator('.ash-ai-customization-management');
			await expect(pane).toHaveAttribute('aria-busy', 'false');
			const search = pane.getByRole('searchbox');
			await search.fill('synthetic');
			const event = pane.locator('[data-hook-event="preToolUse"]');
			await event.locator(':scope > summary').focus();
			await page.keyboard.press('Enter');
			const hook = event.locator('.ash-hooks-declaration');
			const summary = hook.locator(':scope > summary');
			await summary.focus();
			await page.keyboard.press('Space');
			await expect(hook).toHaveJSProperty('open', true);
			await expect(summary).toBeFocused();
			expect(await summary.evaluate(element => getComputedStyle(element).outlineStyle)).not.toBe('none');
			await expect(hook.locator('dd').last()).toHaveText(JSON.stringify(['<img src=x onerror="throw 1">']));
			await expect(hook.locator('img')).toHaveCount(0);
			await page.screenshot({ path: testInfo.outputPath(`hooks-${locale}-before-save.png`) });
			await page.evaluate(() => window.ashHookManagementIntegration.save());
			await expect.poll(() => page.evaluate(() => window.ashHookManagementIntegration.reads)).toBe(2);
			await expect(hook).toContainText(locale === 'en' ? 'Disabled' : '已禁用');
			await expect(summary).toBeFocused();
			await expect(hook).toHaveJSProperty('open', true);
			await expect(search).toHaveValue('synthetic');
			await page.evaluate(() => window.ashHookManagementIntegration.reopen());
			await expect.poll(() => page.evaluate(() => window.ashHookManagementIntegration.reads)).toBe(3);
			await expect(hook).toHaveJSProperty('open', true);
			await expect(search).toHaveValue('synthetic');
			await page.screenshot({ path: testInfo.outputPath(`hooks-${locale}-reopened.png`) });
		});

		test(`Hook management distinguishes editor failure from cancellation and ignores late workspace reads (${locale})`, async function () {
			const { page } = browserTests;
			const testInfo = browserTests.info;

			await page.setViewportSize({ width: 960, height: 800 });
			await page.goto(`/aiCustomization.html?locale=${locale}`);
			const pane = page.locator('.ash-ai-customization-management');
			await expect(pane).toHaveAttribute('aria-busy', 'false');
			await pane.locator('[data-hook-event="preToolUse"] > summary').click();
			const hook = pane.locator('.ash-hooks-declaration');
			await hook.locator(':scope > summary').click();
			const edit = hook.locator('[data-hook-action="edit-hook"]');
			await page.evaluate(() => window.ashHookManagementIntegration.setEditOutcome('cancelled'));
			await edit.click();
			await expect.poll(() => page.evaluate(() => window.ashHookManagementIntegration.opened)).toBe(1);
			const status = pane.getByRole('status');
			await expect(status).not.toContainText('Canceled');
			await expect(status).not.toContainText('Could not configure');
			await page.screenshot({ path: testInfo.outputPath(`hooks-${locale}-cancelled.png`) });
			await page.evaluate(() => window.ashHookManagementIntegration.setEditOutcome('failure'));
			await edit.click();
			await expect(status).toContainText('fixture editor failed');
			await page.screenshot({ path: testInfo.outputPath(`hooks-${locale}-failed.png`) });
			await page.evaluate(() => window.ashHookManagementIntegration.beginDelayedRead());
			await pane.locator('[data-hook-action="refresh"]').click();
			await expect(pane).toHaveAttribute('aria-busy', 'true');
			await page.evaluate(() => window.ashHookManagementIntegration.switchWorkspace());
			await expect(status).toContainText('fixture catalog failed');
			await page.evaluate(() => window.ashHookManagementIntegration.completeDelayedRead());
			await expect(pane).toHaveAttribute('aria-busy', 'false');
			await expect(pane.locator('.ash-hooks-declaration')).toHaveCount(0);
			await expect(status).toContainText('fixture catalog failed');
		});
	}
});
