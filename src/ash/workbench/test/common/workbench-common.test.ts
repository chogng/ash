import { TestUriIdentityServices } from '../../../platform/uriIdentity/test/common/uriIdentityTestServices.js';
import assert from 'node:assert/strict';
import { test, suiteTeardown } from 'mocha';
import { JSDOM } from 'jsdom';
import { Emitter } from '../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { URI } from '../../../base/common/uri.js';
import {
	ConfigurationScope,
	Extensions as ConfigurationExtensions,
	type IConfigurationRegistry,
} from '../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { createServiceIdentifier } from '../../../platform/instantiation/common/instantiation.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { SyncDescriptor } from '../../../platform/instantiation/common/descriptors.js';
import {
	darkColorTheme,
	lightColorTheme,
} from '../../../platform/theme/common/colorTheme.js';
import { Registry } from '../../../platform/registry/common/platform.js';
import {
	WorkbenchState,
} from '../../../platform/workspace/common/workspace.js';
import { TestWorkspaceService } from '../../services/configuration/test/common/testServices.js';
import { BrowserWorkingCopyService } from '../../../workbench/services/workingCopy/browser/browserWorkingCopyService.js';
import {
	getVisibleViewContextKey,
} from '../../../workbench/common/contextkeys.js';
import { createTestWorkbenchContextKeysHandler } from './testWorkbenchContextKeys.js';
import {
	registerWorkbenchContribution2,
	WorkbenchContributionRegistry,
	WorkbenchContributionsRegistry,
	WorkbenchPhase,
} from '../../../workbench/common/contributions.js';
import { WorkbenchConfiguration, EditorNewTabButtonConfiguration, EditorTabSizingConfiguration, EditorTabSizingFixedMinWidthConfiguration, EditorTabSizingFixedMaxWidthConfiguration } from '../../common/configuration.js';

const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
import { DialogsModel } from '../../../workbench/common/dialogs.js';
import {
	getWorkbenchColorTheme,
	SystemColorThemePreference,
	WorkbenchThemeRegistry,
} from '../../../workbench/common/theme.js';
import {
	type IView,
	ViewContainerLocation,
	WorkbenchViewContainerId,
	WorkbenchViewRegistry,
} from '../../../workbench/common/views.js';
import {
	DialogResult,
	DialogSeverity,
} from '../../../platform/dialogs/common/dialogs.js';

const uriIdentityServices = new TestUriIdentityServices();
suiteTeardown(() => uriIdentityServices.dispose());

test('workbench context keys describe the current workspace', () => {
	using contextKeys = new ContextKeyService();
	using workspace = new TestWorkspaceService({
		id: 'workspace',
		uri: URI.file('C:\\project'),
	});
	using workingCopies = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	const initialChanges: string[][] = [];
	using listener = contextKeys.onDidChangeContext(event => initialChanges.push([...event.keys].sort()));
	using bindings = createTestWorkbenchContextKeysHandler(contextKeys, { workspaceContextService: workspace, workingCopyService: workingCopies });

	assert.deepEqual(initialChanges, [[
		'activeEditorGroupEmpty',
		'activeEditorGroupIndex',
		'activeEditorGroupLast',
		'auxiliaryBarMaximized',
		'auxiliaryBarVisible',
		'browserLocalFolderSupport',
		'chatPartVisible',
		'dirtyWorkingCopies',
		'editorAreaHiddenByChat',
		'editorAreaVisible',
		'editorIsOpen',
		'isDevelopment',
		'isLinux',
		'isMac',
		'isNative',
		'isWeb',
		'isWindows',
		'multipleEditorGroups',
		'openFolderWorkspaceSupport',
		'panelMaximized',
		'panelPosition',
		'panelVisible',
		'sideBarVisible',
		'workbenchState',
		'workspaceFolderCount',
	]]);
	assert.equal(contextKeys.getValue('workbenchState'), 'folder');
	assert.equal(contextKeys.getValue('workspaceFolderCount'), 1);
	assert.equal(contextKeys.getValue('chatPartVisible'), false);
	assert.equal(contextKeys.getValue('editorAreaHiddenByChat'), false);
	assert.equal(contextKeys.getValue('dirtyWorkingCopies'), false);
	assert.equal(contextKeys.getValue('isNative'), true);
	assert.equal(contextKeys.getValue('isWeb'), false);
	assert.equal(
		getVisibleViewContextKey('ash.explorer'),
		'view.ash.explorer.visible',
	);
	workspace.updateWorkspace({
		id: 'workspace',
		configuration: URI.file('C:\\project\\ash.code-workspace'),
		folders: [
			{ id: 'first', uri: URI.file('C:\\project'), name: 'project', index: 0 },
			{ id: 'second', uri: URI.file('C:\\library'), name: 'library', index: 1 },
		],
	});
	assert.equal(contextKeys.getValue('workbenchState'), 'workspace');
	assert.equal(contextKeys.getValue('workspaceFolderCount'), 2);

	workspace.updateWorkspace({ id: 'empty' });
	assert.equal(contextKeys.getValue('workbenchState'), 'empty');
	assert.equal(contextKeys.getValue('workspaceFolderCount'), 0);

	using copy = new TestWorkingCopy(URI.file('C:\\project\\main.ts'));
	using registration = workingCopies.register(copy);
	copy.setDirty(true);
	assert.equal(contextKeys.getValue('dirtyWorkingCopies'), true);
});

test('workbench contributions start once at their declared phases', async () => {
	const serviceId = createServiceIdentifier<{ readonly _serviceBrand: undefined; readonly value: string; }>('testService');
	const services = new InstantiationService();
	services.registerInstance(serviceId, { _serviceBrand: undefined, value: 'ready' });
	using registry = new WorkbenchContributionRegistry();
	const calls: string[] = [];
	using startupRegistration = registry.register(
		'test.startup',
		WorkbenchPhase.BlockStartup,
		(accessor) => {
			calls.push(`startup:${accessor.get(serviceId).value}`);
			return toDisposable(() => calls.push('dispose:startup'));
		},
	);
	using restoredRegistration = registry.register(
		'test.restored',
		WorkbenchPhase.AfterRestored,
		() => {
			calls.push('restored');
			return Object.assign(toDisposable(() => calls.push('dispose:restored')), {
				onWorkspaceRestored: () => { calls.push('workspace:restored'); },
			});
		},
	);

	{
		using host = registry.createHost(services);
		host.advance(WorkbenchPhase.BlockStartup);
		host.advance(WorkbenchPhase.BlockRestore);
		await host.advance(WorkbenchPhase.AfterRestored);
		await host.advance(WorkbenchPhase.AfterRestored);
		await host.workspaceRestored();
		assert.deepEqual(calls, ['startup:ready', 'restored', 'workspace:restored']);
	}
	assert.deepEqual(calls, [
		'startup:ready',
		'restored',
		'workspace:restored',
		'dispose:restored',
		'dispose:startup',
	]);
});

test('idle batches yield, finish restored contributions first and cancel on window disposal', async () => {
	const callbacks = new Map<number, IdleRequestCallback>();
	const timeouts: number[] = [];
	const previousRequest = Object.getOwnPropertyDescriptor(globalThis, 'requestIdleCallback');
	const previousCancel = Object.getOwnPropertyDescriptor(globalThis, 'cancelIdleCallback');
	const run = (remaining: number, didTimeout = false) => {
		assert.equal(callbacks.size, 1);
		const [id, callback] = callbacks.entries().next().value!;
		callbacks.delete(id);
		callback({ didTimeout, timeRemaining: () => remaining });
	};
	try {
		Object.defineProperty(globalThis, 'requestIdleCallback', {
			configurable: true, value: (callback: IdleRequestCallback, options: IdleRequestOptions) => {
				const id = timeouts.push(options.timeout!);
				callbacks.set(id, callback);
				return id;
			}
		});
		Object.defineProperty(globalThis, 'cancelIdleCallback', { configurable: true, value: (id: number) => callbacks.delete(id) });
		using services = new InstantiationService();
		using registrations = new DisposableStore();
		using registry = new WorkbenchContributionRegistry();
		const calls: string[] = [];
		for (const [id, phase] of [
			['late', WorkbenchPhase.Eventually],
			['first', WorkbenchPhase.AfterRestored],
			['second', WorkbenchPhase.AfterRestored],
			['third', WorkbenchPhase.AfterRestored],
		] as const) {
			registrations.add(registry.register(id, phase, () => {
				calls.push(id);
				return new DisposableStore();
			}));
		}
		using host = registry.createHost(services);
		const restored = host.advance(WorkbenchPhase.AfterRestored);
		const eventually = host.advance(WorkbenchPhase.Eventually);
		assert.deepEqual(calls, []);
		run(0);
		assert.deepEqual(calls, ['first']);
		run(10);
		await restored;
		assert.deepEqual(calls, ['first', 'second', 'third']);
		assert.deepEqual(timeouts, [500, 500, 3000]);
		run(10);
		await eventually;
		assert.deepEqual(calls, ['first', 'second', 'third', 'late']);
		using closing = registry.createHost(services);
		const pending = closing.advance(WorkbenchPhase.Eventually);
		closing.dispose();
		await pending;
		assert.equal(callbacks.size, 0);
		assert.equal(calls.length, 4);
	} finally {
		if (previousRequest) Object.defineProperty(globalThis, 'requestIdleCallback', previousRequest);
		else Reflect.deleteProperty(globalThis, 'requestIdleCallback');
		if (previousCancel) Object.defineProperty(globalThis, 'cancelIdleCallback', previousCancel);
		else Reflect.deleteProperty(globalThis, 'cancelIdleCallback');
	}
});

test('timed-out idle batches finish cheap contributions within one slice and still yield after exceeding the slice', async () => {
	const callbacks = new Map<number, IdleRequestCallback>();
	const timeouts: number[] = [];
	const previousRequest = Object.getOwnPropertyDescriptor(globalThis, 'requestIdleCallback');
	const previousCancel = Object.getOwnPropertyDescriptor(globalThis, 'cancelIdleCallback');
	const previousNow = performance.now;
	let now = 100;
	const runTimedOut = () => {
		assert.equal(callbacks.size, 1);
		const [id, callback] = callbacks.entries().next().value!;
		callbacks.delete(id);
		callback({ didTimeout: true, timeRemaining: () => 0 });
	};
	try {
		performance.now = () => now;
		Object.defineProperty(globalThis, 'requestIdleCallback', {
			configurable: true, value: (callback: IdleRequestCallback, options: IdleRequestOptions) => {
				const id = timeouts.push(options.timeout!);
				callbacks.set(id, callback);
				return id;
			}
		});
		Object.defineProperty(globalThis, 'cancelIdleCallback', { configurable: true, value: (id: number) => callbacks.delete(id) });
		using services = new InstantiationService();
		using registrations = new DisposableStore();
		using registry = new WorkbenchContributionRegistry();
		const calls: string[] = [];
		registrations.add(registry.register('first', WorkbenchPhase.AfterRestored, () => {
			calls.push('first');
			now += 1;
			return new DisposableStore();
		}));
		registrations.add(registry.register('second', WorkbenchPhase.AfterRestored, () => {
			calls.push('second');
			now += 10;
			return new DisposableStore();
		}));
		registrations.add(registry.register('third', WorkbenchPhase.AfterRestored, () => {
			calls.push('third');
			now += 1;
			return new DisposableStore();
		}));
		using host = registry.createHost(services);
		const restored = host.advance(WorkbenchPhase.AfterRestored);
		runTimedOut();
		assert.deepEqual(calls, ['first', 'second']);
		assert.deepEqual(timeouts, [500, 500]);
		runTimedOut();
		await restored;
		assert.deepEqual(calls, ['first', 'second', 'third']);
		assert.equal(callbacks.size, 0);
	} finally {
		performance.now = previousNow;
		if (previousRequest) Object.defineProperty(globalThis, 'requestIdleCallback', previousRequest);
		else Reflect.deleteProperty(globalThis, 'requestIdleCallback');
		if (previousCancel) Object.defineProperty(globalThis, 'cancelIdleCallback', previousCancel);
		else Reflect.deleteProperty(globalThis, 'cancelIdleCallback');
	}
});

test('a constructor contribution resolves window services at its phase and releases its own instance', async () => {
	interface IWindowService { readonly _serviceBrand: undefined; readonly name: string; }
	const IWindowService = createServiceIdentifier<IWindowService>('test.contributionWindow');
	const id = 'test.constructorContribution';
	const calls: string[] = [];

	class WindowContribution extends Disposable {
		constructor(@IWindowService window: IWindowService) {
			super();
			calls.push(`start:${window.name}`);
			this._register(toDisposable(() => calls.push(`dispose:${window.name}`)));
		}
	}

	registerWorkbenchContribution2(id, WindowContribution, WorkbenchPhase.BlockRestore);
	using main = new InstantiationService();
	main.registerInstance(IWindowService, { _serviceBrand: undefined, name: 'main' });
	using auxiliary = main.createChild();
	auxiliary.registerInstance(IWindowService, { _serviceBrand: undefined, name: 'auxiliary' });
	using mainHost = WorkbenchContributionsRegistry.createHost(main, error => { throw error; }, [id]);
	using auxiliaryHost = WorkbenchContributionsRegistry.createHost(auxiliary, error => { throw error; }, [id]);

	mainHost.advance(WorkbenchPhase.BlockStartup);
	auxiliaryHost.advance(WorkbenchPhase.BlockStartup);
	assert.deepEqual(calls, []);
	mainHost.advance(WorkbenchPhase.BlockRestore);
	auxiliaryHost.advance(WorkbenchPhase.BlockRestore);
	await auxiliaryHost.advance(WorkbenchPhase.AfterRestored);
	assert.deepEqual(calls, ['start:main', 'start:auxiliary']);
	auxiliaryHost.dispose();
	assert.deepEqual(calls, ['start:main', 'start:auxiliary', 'dispose:auxiliary']);
	mainHost.dispose();
	assert.deepEqual(calls, ['start:main', 'start:auxiliary', 'dispose:auxiliary', 'dispose:main']);

	using missing = new InstantiationService();
	const failures: string[] = [];
	using missingHost = WorkbenchContributionsRegistry.createHost(missing, (error, contributionId) => {
		assert.equal(contributionId, id);
		assert.ok(error instanceof Error);
		failures.push(error.message);
	}, [id]);
	missingHost.advance(WorkbenchPhase.BlockRestore);
	await missingHost.advance(WorkbenchPhase.AfterRestored);
	assert.deepEqual(failures, ['Unknown service: test.contributionWindow']);
});

test('a product window starts only its selected contributions and rejects missing declarations', async () => {
	using services = new InstantiationService();
	using registry = new WorkbenchContributionRegistry();
	const calls: string[] = [];
	using editorRegistration = registry.register('test.editor', WorkbenchPhase.AfterRestored, () => {
		throw new Error('Editor contribution reached the Sessions window');
	});
	using sessionsRegistration = registry.register('test.sessions', WorkbenchPhase.AfterRestored, () => {
		calls.push('start');
		return toDisposable(() => calls.push('dispose'));
	});
	{
		using host = registry.createHost(services, error => { throw error; }, ['test.sessions', 'test.sessions']);
		await host.advance(WorkbenchPhase.Eventually);
		assert.deepEqual(calls, ['start']);
	}
	assert.deepEqual(calls, ['start', 'dispose']);
	assert.throws(() => registry.createHost(services, undefined, ['test.missing']), /Unknown workbench contribution/);
});

test('startup timing wraps each blocking constructor once and leaves later phases unmeasured', async () => {
	using services = new InstantiationService();
	using registry = new WorkbenchContributionRegistry();
	const calls: string[] = [];
	const failure = new Error('broken factory');
	using early = registry.register('test.early', WorkbenchPhase.BlockStartup, () => {
		calls.push('early');
		throw failure;
	});
	using restore = registry.register('test.restore', WorkbenchPhase.BlockRestore, () => {
		calls.push('restore');
		return new DisposableStore();
	});
	using later = registry.register('test.later', WorkbenchPhase.AfterRestored, () => {
		calls.push('later');
		return new DisposableStore();
	});
	using host = registry.createHost(services, error => {
		assert.equal(error, failure);
		calls.push('failed');
	}, undefined, (id, phase, construct) => {
		calls.push(`${id}/${phase}`);
		return construct();
	});
	await host.advance(WorkbenchPhase.AfterRestored);
	await host.advance(WorkbenchPhase.Eventually);
	assert.deepEqual(calls, ['test.early/1', 'early', 'failed', 'test.restore/2', 'restore', 'later']);
});

test('workbench configuration resolves registered color themes', () => {
	assert.equal(
		configurationRegistry.owns(WorkbenchConfiguration.colorTheme),
		true,
	);
	const colorTheme = configurationRegistry.getConfiguration(WorkbenchConfiguration.colorTheme);
	assert.ok(colorTheme);
	assert.equal(
		colorTheme.defaultValue,
		SystemColorThemePreference,
	);
	assert.equal(
		colorTheme.parse(SystemColorThemePreference),
		SystemColorThemePreference,
	);
	assert.equal(
		colorTheme.parse(lightColorTheme.id),
		lightColorTheme.id,
	);
	assert.equal(colorTheme.parse('extension.theme'), 'extension.theme', 'Themes installed after startup retain their persisted identity');
	assert.equal(
		getWorkbenchColorTheme(lightColorTheme.id).id,
		lightColorTheme.id,
	);
});

test('modern UI defaults and layout density replace the old style selector', () => {
	assert.equal(configurationRegistry.owns('workbench.layoutStyle'), false);
	assert.equal(configurationRegistry.getConfiguration(WorkbenchConfiguration.modernUI)?.defaultValue, true);
	assert.equal(configurationRegistry.getConfiguration(WorkbenchConfiguration.modernUIUppercaseViewHeaders)?.defaultValue, false);
	const density = configurationRegistry.getConfiguration(WorkbenchConfiguration.modernUIDensity)!;
	assert.equal(density.defaultValue, 'default');
	assert.equal(density.parse('compact'), 'compact');
	assert.throws(() => density.parse('small'));
});

test('layout migration preserves explicit Modern UI choices and JSONC comments', async () => {
	const { parseJsonDocument } = await import('../../../base/common/json.js');
	const { migrateSettings } = await import('../../services/configuration/browser/configuration.js');
	const migrate = (source: string) => migrateSettings(source, error => { throw error; });
	for (const style of ['modern', 'flat']) {
		for (const explicit of [undefined, true, false]) {
			const source = `{
 // keep
 "other": 1, "workbench.layoutStyle": "${style}",${explicit === undefined ? '' : `"workbench.experimental.modernUI": ${explicit}`}
}`;
			const migrated = await migrate(source);
			assert.ok(migrated.includes('// keep'));
			const document = parseJsonDocument(migrated, { allowComments: true, allowTrailingComma: true });
			assert.deepEqual(document.errors, []);
			assert.deepEqual({ ...document.value as object }, {
				other: 1, 'workbench.experimental.modernUI': explicit ?? (style === 'modern'),
			});
			assert.equal(await migrate(migrated), migrated);
		}
	}
});

test('editor tab style offers connected and pill with connected as the default', () => {
	const style = configurationRegistry.getConfiguration(WorkbenchConfiguration.modernUIEditorTabStyle)!;
	assert.deepEqual({ key: style.key, defaultValue: style.defaultValue, scope: style.scope, schema: style.schema }, {
		key: 'workbench.experimental.modernUIEditorTabStyle', defaultValue: 'connected', scope: ConfigurationScope.WINDOW,
		schema: { type: 'string', enum: ['connected', 'pill'] },
	});
	assert.deepEqual(['connected', 'pill'].map(value => style.serialize(style.parse(value))), ['connected', 'pill']);
	assert.throws(() => style.parse('overlay'), /Invalid editor tab style/u);
});

test('the new tab button is opt-in and the IDE setting cannot override the Agent Window menu', () => {
	const button = configurationRegistry.getConfiguration(EditorNewTabButtonConfiguration)!;
	assert.deepEqual([button.key, button.defaultValue, button.scope], ['workbench.editor.newTabButton', false, ConfigurationScope.WINDOW]);
	assert.deepEqual(button.agentsWindow, { default: false, readOnly: true });
	assert.equal(button.parse(true), true);
	assert.throws(() => button.parse('true'), TypeError);
});

test('the experimental new tab button migrates once and respects explicit choices', async () => {
	const { migrateSettings } = await import('../../services/configuration/browser/configuration.js');
	const migrate = (settings: string) => migrateSettings(settings, error => { throw error; });
	const legacy = 'workbench.editor.experimental.newTabButton';
	for (const explicit of [undefined, true, false]) {
		const migrated = await migrate(JSON.stringify({ [legacy]: true, [EditorNewTabButtonConfiguration]: explicit }));
		assert.deepEqual(JSON.parse(migrated), { [EditorNewTabButtonConfiguration]: explicit ?? true });
		assert.equal(await migrate(migrated), migrated);
	}
	const invalid = JSON.stringify({ [legacy]: 'true' });
	assert.equal(await migrate(invalid), invalid);
});

test('editor tab widths validate sizing modes and fixed bounds before applying persisted values', () => {
	const sizing = configurationRegistry.getConfiguration(EditorTabSizingConfiguration)!;
	assert.deepEqual([sizing.key, sizing.defaultValue, sizing.scope], ['workbench.editor.tabSizing', 'fit', ConfigurationScope.WINDOW]);
	assert.deepEqual(['fit', 'shrink', 'fixed'].map(value => sizing.serialize(sizing.parse(value))), ['fit', 'shrink', 'fixed']);
	assert.throws(() => sizing.parse('auto'), /Invalid editor tab sizing/u);
	for (const [key, defaultValue] of [[EditorTabSizingFixedMinWidthConfiguration, 50], [EditorTabSizingFixedMaxWidthConfiguration, 160]] as const) {
		const width = configurationRegistry.getConfiguration(key)!;
		assert.deepEqual([width.defaultValue, width.scope, width.schema], [defaultValue, ConfigurationScope.WINDOW, { type: 'number', minimum: 38 }]);
		assert.deepEqual([38, 90.5, 240].map(value => width.serialize(width.parse(value))), [38, 90.5, 240]);
		for (const value of [37, NaN, Infinity, '90']) {
			assert.throws(() => width.parse(value), /finite number of at least 38 pixels/u);
		}
	}
});

test('workbench theme registries reject duplicate themes', () => {
	const registry = new WorkbenchThemeRegistry([darkColorTheme]);
	assert.equal(registry.getColorTheme(darkColorTheme.id), darkColorTheme);
	assert.throws(
		() => registry.registerColorTheme(darkColorTheme),
		/already registered/,
	);
	using registration = registry.registerColorTheme(lightColorTheme);
	assert.deepEqual(
		registry.getColorThemes().map((theme) => theme.id),
		[darkColorTheme.id, lightColorTheme.id],
	);
});

test('dialogs model publishes and settles renderer items', async () => {
	using model = new DialogsModel();
	const events: string[] = [];
	using willShow = model.onWillShowDialog(
		(item) => events.push(`show:${item.request.kind}`),
	);
	using didClose = model.onDidCloseDialog(
		(event) => events.push(
			event.kind === 'result'
				? `close:${event.result.button}`
				: 'close:error',
		),
	);
	const handle = model.show({
		kind: 'message',
		severity: DialogSeverity.Info,
		message: 'Saved',
	});

	assert.equal(model.dialogs.length, 1);
	handle.item.close({ button: DialogResult.Primary });
	assert.deepEqual(await handle.result, { button: DialogResult.Primary });
	assert.equal(model.dialogs.length, 0);
	assert.deepEqual(events, ['show:message', 'close:primary']);
});

test('view registrations are ordered and disposed atomically', () => {
	using registry = new WorkbenchViewRegistry();
	const changes: string[] = [];
	using registered = registry.onDidRegisterViews(
		(event) => changes.push(
			`add:${event.views.map((view) => view.id).join(',')}`,
		),
	);
	using removed = registry.onDidDeregisterViews(
		(event) => changes.push(
			`remove:${event.views.map((view) => view.id).join(',')}`,
		),
	);
	using container = registry.registerViewContainer({
		id: 'ash.sidebar',
		title: 'Navigation',
		location: ViewContainerLocation.Sidebar,
	});
	using views = registry.registerViews('ash.sidebar', [
		{
			id: 'ash.search',
			title: 'Search',
			order: 20,
			ctorDescriptor: new SyncDescriptor(TestView, ['ash.search']),
		},
		{
			id: 'ash.explorer',
			title: 'Explorer',
			order: 10,
			ctorDescriptor: new SyncDescriptor(TestView, ['ash.explorer']),
		},
	]);

	assert.deepEqual(
		registry.getViews('ash.sidebar').map((view) => view.id),
		['ash.explorer', 'ash.search'],
	);
	assert.equal(
		registry.getViewContainerForView('ash.explorer')?.id,
		'ash.sidebar',
	);
	assert.throws(
		() => registry.registerViews('ash.sidebar', [
			{
				id: 'ash.explorer',
				title: 'Duplicate',
				ctorDescriptor: new SyncDescriptor(TestView, ['ash.explorer']),
			},
		]),
		/already registered/,
	);
	assert.deepEqual(
		registry.getViews('ash.sidebar').map((view) => view.id),
		['ash.explorer', 'ash.search'],
	);

	views.dispose();
	assert.deepEqual(changes, [
		'add:ash.explorer,ash.search',
		'remove:ash.explorer,ash.search',
	]);
});

test('file views register after their host container', async () => {
	using registry = new WorkbenchViewRegistry();
	registry.registerStaticViewContainer({
		id: WorkbenchViewContainerId.Sidebar,
		title: 'Navigation',
		location: ViewContainerLocation.Sidebar,
	});
	const browserEnvironment = new JSDOM('<!doctype html><body></body>');
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: browserEnvironment.window,
	});
	try {
		const {
			registerFilesViews,
		} = await import(
			'../../../workbench/contrib/files/browser/explorerViewlet.js'
		);
		const { EmptyView } = await import(
			'../../../workbench/contrib/files/browser/views/emptyView.js'
		);
		const { VIEW_ID } = await import(
			'../../../workbench/contrib/files/common/files.js'
		);

		registerFilesViews(registry);

		assert.deepEqual(
			registry.getViews(WorkbenchViewContainerId.Sidebar).map(
				(view) => view.id,
			),
			['workbench.explorer.openEditorsView', VIEW_ID, EmptyView.ID],
		);
		using contextKeys = new ContextKeyService();
		const explorer = registry.getView(VIEW_ID);
		const empty = registry.getView(EmptyView.ID);
		assert.ok(explorer);
		assert.ok(empty);

		contextKeys.setContext('workspaceFolderCount', 0);
		assert.equal(contextKeys.contextMatchesRules(explorer.when), false);
		assert.equal(contextKeys.contextMatchesRules(empty.when), true);

		contextKeys.setContext('workspaceFolderCount', 1);
		assert.equal(contextKeys.contextMatchesRules(explorer.when), true);
		assert.equal(contextKeys.contextMatchesRules(empty.when), false);
	} finally {
		browserEnvironment.window.close();
		Reflect.deleteProperty(globalThis, 'window');
	}
});

class TestView implements IView {
	public getProgressIndicator(): undefined { return undefined; }
	private visible = true;
	public get paneTitle(): string { return this.id; }
	public hasFocus(): boolean { return false; }
	public isBodyVisible(): boolean { return this.visible; }
	public setExpanded(): boolean { return false; }

	constructor(readonly id: string) { }

	focus(): void { }

	isVisible(): boolean {
		return this.visible;
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
	}
}

class TestWorkingCopy extends Disposable {
	private readonly dirtyEmitter = this._register(new Emitter<void>());
	private readonly contentEmitter = this._register(new Emitter<void>());
	private readonly externalChangeEmitter = this._register(new Emitter<void>());
	readonly onDidChangeDirty = this.dirtyEmitter.event;
	readonly onDidChangeContent = this.contentEmitter.event;
	readonly onDidChangeExternalChange = this.externalChangeEmitter.event;
	readonly typeId: string = 'textFile';
	readonly backupKind = 'text' as const;
	readonly hasExternalChange = false;
	isDirty = false;

	constructor(readonly resource: URI) {
		super();
	}

	setDirty(isDirty: boolean): void {
		if (this.isDirty === isDirty) return;
		this.isDirty = isDirty;
		this.dirtyEmitter.fire();
	}

	backup(): string { return ''; }
	restoreBackup(): void { }
	async save(): Promise<void> { }
	async saveAs(): Promise<void> { }
	async revert(): Promise<void> { }
}
