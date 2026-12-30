import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { IEditorPartsService } from '../../../../browser/parts/editor/editorParts.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { TextModel } from '../../../../../editor/common/model/textModel.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { TerminalLocation } from '../../../../../platform/terminal/common/terminal.js';
import { CommandService } from '../../../../services/commands/common/commandService.js';
import { ITerminalEditorService, ITerminalGroupService, ITerminalService, type ITerminalInstance, type IXtermTerminal, type TerminalInstanceState } from '../../browser/terminal.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { registerTerminalActions } from '../../browser/terminalActions.js';
import { TerminalCommandId } from '../../common/terminal.js';
import { URI } from '../../../../../base/common/uri.js';
import { Event } from '../../../../../base/common/event.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService, READ_DIR_PERMISSIONS } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { TestWorkspaceService } from '../../../../services/configuration/test/common/testServices.js';
import { TestWorkspaceTrustManagementService } from '../../../../test/common/workbenchTestServices.js';

registerTerminalActions();

class InputTerminal {
	state: TerminalInstanceState = 'running';
	isReadOnly = false;
	target = TerminalLocation.Panel;
	xterm: IXtermTerminal | undefined;
	readonly input: unknown[][] = [];
	readonly paths: unknown[][] = [];
	readonly instance = this as unknown as ITerminalInstance;
	async sendText(...args: unknown[]): Promise<void> { this.input.push(args); }
	async sendPath(...args: unknown[]): Promise<void> { this.paths.push(args); }
}

suite('Terminal retained screen commands', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	for (const [command, expected] of [
		[TerminalCommandId.ScrollUpLine, ['lines', -1]],
		[TerminalCommandId.ScrollDownLine, ['lines', 1]],
		[TerminalCommandId.ScrollUpPage, ['pages', -1]],
		[TerminalCommandId.ScrollDownPage, ['pages', 1]],
		[TerminalCommandId.ScrollToTop, ['top']],
		[TerminalCommandId.ScrollToBottom, ['bottom']],
		[TerminalCommandId.SelectAll, ['selectAll']],
		[TerminalCommandId.ClearSelection, ['clearSelection']],
	] as const) {
		test(`${command} acts on the active retained screen without process input`, async () => {
			using fixture = new SelectionFixture();
			const calls: unknown[][] = [];
			const raw = {
				buffer: { active: { type: 'normal' } },
				scrollLines: (count: number) => calls.push(['lines', count]),
				scrollPages: (count: number) => calls.push(['pages', count]),
				scrollToTop: () => calls.push(['top']),
				scrollToBottom: () => calls.push(['bottom']),
				selectAll: () => calls.push(['selectAll']),
				hasSelection: () => true,
				clearSelection: () => calls.push(['clearSelection']),
			};
			const original = new InputTerminal();
			original.xterm = { raw, isDisposed: false } as unknown as IXtermTerminal;
			fixture.add(original);
			await fixture.commands.executeCommand(command);
			assert.deepEqual(calls, [expected]);
			calls.length = 0;
			// Output remains navigable after exit and for read-only embedder terminals.
			original.state = 'exited';
			original.isReadOnly = true;
			await fixture.commands.executeCommand(command);
			assert.deepEqual(calls, [expected]);
			calls.length = 0;
			fixture.add(new InputTerminal());
			await fixture.commands.executeCommand(command);
			assert.deepEqual(calls, []);
			fixture.active = original.instance;
			Reflect.set(original.xterm, 'isDisposed', true);
			await fixture.commands.executeCommand(command);
			assert.deepEqual(calls, []);
			assert.deepEqual(original.input, []);
			assert.deepEqual(fixture.effects, []);
		});
	}
});

class SelectionFixture extends Disposable {
	readonly model = this._register(new TextModel('  echo first  \r\necho second', { resource: URI.file('/workspace/run.sh') }));
	selection = new Selection(1, 3, 2, 12);
	editor: ICodeEditor | null = {
		getModel: () => this.model,
		getSelection: () => this.selection,
	} as unknown as ICodeEditor;
	readonly instances: ITerminalInstance[] = [];
	active: ITerminalInstance | undefined;
	readonly effects: unknown[] = [];
	open = async (): Promise<void> => { };
	create = async (): Promise<ITerminalInstance | undefined> => {
		this.effects.push('create');
		return this.add(new InputTerminal());
	};
	private readonly services = this._register(new InstantiationService());
	readonly commands = this._register(new CommandService(this.services));

	constructor() {
		super();
		this.services.registerInstance(IContextKeyService, this._register(new ContextKeyService()));
		this.services.registerInstance(ICodeEditorService, { getActiveCodeEditor: () => this.editor } as ICodeEditorService);
		const fixture = this;
		this.services.registerInstance(ITerminalService, {
			instances: this.instances,
			get activeInstance() { return fixture.active; },
			createTerminal: () => this.create(),
		} as unknown as ITerminalService);
		this.services.registerInstance(IViewsService, {
			openView: async (id: string, focus: boolean) => {
				this.effects.push(['openView', id, focus]);
				await this.open();
				return { createTerminal: () => this.create() };
			},
		} as unknown as IViewsService);
		this.services.registerInstance(ITerminalGroupService, {
			showPanel: async (focus: boolean) => { this.effects.push(['panel', focus]); },
		} as ITerminalGroupService);
		this.services.registerInstance(ITerminalEditorService, {
			openEditor: async (instance: ITerminalInstance, options: unknown) => { this.effects.push(['editor', instance, options]); },
		} as ITerminalEditorService);
	}

	add(terminal: InputTerminal): ITerminalInstance {
		this.instances.push(terminal.instance);
		this.active = terminal.instance;
		return terminal.instance;
	}

	run(): Promise<unknown> { return this.commands.executeCommand(TerminalCommandId.RunSelectedText); }
	runFile(): Promise<unknown> { return this.commands.executeCommand(TerminalCommandId.RunActiveFile); }
}

test('Run Active File sends the captured resource to the existing instance without saving or replacing its text', async () => {
	using fixture = new SelectionFixture();
	const terminal = new InputTerminal();
	fixture.add(terminal);
	const source = fixture.model.getValue();
	await fixture.runFile();
	assert.deepEqual(terminal.paths, [[fixture.model.uri, true]]);
	assert.deepEqual(terminal.input, []);
	assert.equal(fixture.model.getValue(), source);
	assert.deepEqual(fixture.effects, [['panel', false]]);
});

suite('Terminal run selected text', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('sends the exact multiline selection through the captured terminal without taking focus', async () => {
		using fixture = new SelectionFixture();
		const terminal = new InputTerminal();
		fixture.add(terminal);
		await fixture.run();
		assert.deepEqual(terminal.input, [['echo first  \necho second', true, true]]);
		assert.deepEqual(fixture.effects, [['panel', false]]);
	});

	test('an empty selection runs the trimmed current line', async () => {
		using fixture = new SelectionFixture();
		const terminal = new InputTerminal();
		fixture.add(terminal);
		fixture.selection = new Selection(1, 5, 1, 5);
		await fixture.run();
		assert.deepEqual(terminal.input, [['echo first', true, true]]);
	});

	test('a blank current line and no active code editor do not acquire a terminal', async () => {
		using fixture = new SelectionFixture();
		fixture.model.setValue('   ');
		fixture.selection = new Selection(1, 1, 1, 1);
		await fixture.run();
		fixture.editor = null;
		await fixture.run();
		assert.deepEqual(fixture.effects, []);
	});

	test('creates through the service before revealing the panel', async () => {
		using fixture = new SelectionFixture();
		const terminal = new InputTerminal();
		fixture.create = async () => { fixture.effects.push('create'); return fixture.add(terminal); };
		await fixture.run();
		assert.deepEqual(terminal.input, [['echo first  \necho second', true, true]]);
		assert.deepEqual(fixture.effects, ['create', ['panel', false]]);
	});

	for (const kind of ['exited', 'read-only'] as const) {
		test(`creates an input terminal rather than sending to an ${kind} instance`, async () => {
			using fixture = new SelectionFixture();
			const original = new InputTerminal();
			if (kind === 'exited') original.state = 'exited';
			else original.isReadOnly = true;
			fixture.add(original);
			const created = new InputTerminal();
			fixture.create = async () => fixture.add(created);
			await fixture.run();
			assert.deepEqual(original.input, []);
			assert.deepEqual(created.input, [['echo first  \necho second', true, true]]);
		});
	}

	test('captures selected text before asynchronous terminal creation', async () => {
		using fixture = new SelectionFixture();
		const requested = new DeferredPromise<void>();
		const result = new DeferredPromise<ITerminalInstance>();
		fixture.create = async () => { await requested.complete(); return result.p; };
		const running = fixture.run();
		await requested.p;
		fixture.model.setValue('different editor content');
		fixture.selection = new Selection(1, 1, 1, 25);
		const terminal = new InputTerminal();
		await result.complete(fixture.add(terminal));
		await running;
		assert.deepEqual(terminal.input, [['echo first  \necho second', true, true]]);
	});

	for (const change of ['closed', 'switched'] as const) {
		test(`a ${change} acquisition never redirects input to another terminal`, async () => {
			using fixture = new SelectionFixture();
			const terminal = new InputTerminal();
			const other = new InputTerminal();
			fixture.create = async () => {
				fixture.add(terminal);
				if (change === 'closed') fixture.instances.splice(0, 1);
				fixture.add(other);
				return terminal.instance;
			};
			await fixture.run();
			assert.deepEqual([terminal.input, other.input], [[], []]);
		});
	}

	test('reconnecting instances receive no input and do not launch another shell', async () => {
		using fixture = new SelectionFixture();
		const terminal = new InputTerminal();
		terminal.state = 'reconnecting';
		fixture.add(terminal);
		await fixture.run();
		assert.deepEqual([terminal.input, fixture.effects], [[], []]);
	});

	test('an editor terminal stays in its editor and is revealed with preserveFocus', async () => {
		using fixture = new SelectionFixture();
		const terminal = new InputTerminal();
		terminal.target = TerminalLocation.Editor;
		fixture.add(terminal);
		await fixture.run();
		assert.deepEqual(fixture.effects, [['editor', terminal.instance, { preserveFocus: true }]]);
		assert.equal(terminal.input.length, 1);
	});
});


suite('Terminal dropdown commands', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	for (const result of [true, false, undefined]) {
		test(`New Terminal waits for initialized permissions and the trust decision ${result}`, async () => {
			using services = new InstantiationService();
			using contexts = new ContextKeyService();
			services.registerInstance(IContextKeyService, contexts);
			using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/workspace') });
			const initialized = new DeferredPromise<void>();
			const requested = new DeferredPromise<void>();
			const response = new DeferredPromise<boolean | undefined>();
			using trust = Object.assign(new TestWorkspaceTrustManagementService(), {
				workspaceTrustInitialized: initialized.p,
				getUriTrustInfo: async (uri: URI) => ({ uri, trusted: false, permissions: READ_DIR_PERMISSIONS }),
			});
			services.registerInstance(IWorkspaceContextService, workspace);
			services.registerInstance(IWorkspaceTrustManagementService, trust);
			const effects: string[] = [];
			services.registerInstance(IWorkspaceTrustRequestService, {
				_serviceBrand: undefined,
				onDidInitiateWorkspaceTrustRequest: Event.None, onDidInitiateWorkspaceTrustRequestOnStartup: Event.None,
				requestWorkspaceTrust: async () => { effects.push('request'); await requested.complete(); return response.p; },
				requestWorkspaceTrustOnStartup() { }, cancelWorkspaceTrustRequest() { }, completeWorkspaceTrustRequest: async () => { },
			});
			const terminal = { xterm: { focus: () => effects.push('focus') } } as unknown as ITerminalInstance;
			let active: ITerminalInstance | undefined;
			services.registerSingleton(ITerminalService, () => {
				effects.push('construct');
				return {
					get activeInstance() { return active; }, createTerminal: async () => { effects.push('create'); return terminal; },
					setActiveInstance: (instance: ITerminalInstance) => { active = instance; },
				} as unknown as ITerminalService;
			});
			services.registerInstance(IQuickInputService, { onShow: Event.None, currentQuickInput: undefined } as unknown as IQuickInputService);
			services.registerInstance(ITerminalGroupService, { showPanel: async () => { effects.push('panel'); } } as unknown as ITerminalGroupService);
			using commands = new CommandService(services);
			const operation = commands.executeCommand(TerminalCommandId.New);
			assert.deepEqual(effects, []);
			await initialized.complete();
			await requested.p;
			assert.deepEqual(effects, ['request']);
			await response.complete(result);
			await operation;
			assert.deepEqual(effects, result ? ['request', 'construct', 'create', 'panel', 'focus'] : ['request']);
		});
	}

	test('settings opens the graphical editor filtered to terminal settings', async () => {
		using services = new InstantiationService();
		using contexts = new ContextKeyService();
		services.registerInstance(IContextKeyService, contexts);
		const requests: unknown[] = [];
		services.registerInstance(IPreferencesService, { openSettings: async options => { requests.push(options); } } as IPreferencesService);
		using commands = new CommandService(services);
		await commands.executeCommand(TerminalCommandId.ConfigureTerminalSettings);
		assert.deepEqual(requests, [{ jsonEditor: false, query: '@id:terminal.integrated.*' }]);
	});

	for (const initialized of [true, false]) {
		test(`New Terminal creates before revealing a ${initialized ? 'populated' : 'hidden'} panel`, async () => {
			using services = new InstantiationService();
			using contexts = new ContextKeyService();
			services.registerInstance(IContextKeyService, contexts);
			const effects: unknown[] = [];
			const terminal = { xterm: { focus: () => { effects.push('focus'); } } } as ITerminalInstance;
			using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/workspace') });
			using trust = new TestWorkspaceTrustManagementService();
			services.registerInstance(IWorkspaceContextService, workspace);
			services.registerInstance(IWorkspaceTrustManagementService, trust);
			services.registerInstance(IWorkspaceTrustRequestService, {
				_serviceBrand: undefined,
				onDidInitiateWorkspaceTrustRequest: Event.None, onDidInitiateWorkspaceTrustRequestOnStartup: Event.None,
				requestWorkspaceTrust: async () => { throw new Error('An authorized terminal does not need a trust request'); },
				requestWorkspaceTrustOnStartup() { }, cancelWorkspaceTrustRequest() { }, completeWorkspaceTrustRequest: async () => { },
			});
			const instances: ITerminalInstance[] = initialized ? [new InputTerminal().instance] : [];
			let active: ITerminalInstance | undefined;
			services.registerInstance(ITerminalService, {
				get activeInstance() { return active; },
				createTerminal: async () => { effects.push('create'); instances.push(terminal); return terminal; },
				setActiveInstance: (instance: ITerminalInstance) => { assert.equal(instance, terminal); active = instance; },
			} as unknown as ITerminalService);
			services.registerInstance(IQuickInputService, { onShow: Event.None, currentQuickInput: undefined } as unknown as IQuickInputService);
			services.registerInstance(ITerminalGroupService, { showPanel: async (focus: boolean) => { effects.push(['panel', focus]); } } as ITerminalGroupService);
			using commands = new CommandService(services);
			await commands.executeCommand(TerminalCommandId.New);
			assert.deepEqual(effects, ['create', ['panel', false], 'focus']);
			assert.equal(instances.length, initialized ? 2 : 1);
		});
	}

	for (const outcome of ['opened', 'canceled', 'failed', 'blocked', 'closed', 'focus-failed'] as const) {
		test(`new terminal window ${outcome} keeps process and window lifetimes together`, async () => {
			using services = new InstantiationService();
			using contexts = new ContextKeyService();
			services.registerInstance(IContextKeyService, contexts);
			const effects: unknown[] = [];
			const instances: ITerminalInstance[] = [];
			const terminal = new InputTerminal().instance;
			services.registerInstance(ITerminalService, {
				instances, closeTerminal: async () => { effects.push('close terminal'); instances.length = 0; },
				createTerminal: async (options: unknown) => {
					effects.push(['create terminal', options]);
					if (outcome === 'canceled' || outcome === 'closed') throw new CancellationError();
					if (outcome === 'failed') throw new Error('editor failed');
					instances.push(terminal);
					return terminal;
				},
			} as unknown as ITerminalService);
			services.registerInstance(IEditorPartsService, {
				createAuxiliaryEditorPart: async () => {
					effects.push('open window');
					if (outcome === 'blocked') throw new Error('popup blocked');
					return { domNode: { ownerDocument: { defaultView: { focus: () => { effects.push('focus window'); if (outcome === 'focus-failed') throw new Error('focus failed'); } } } }, activeGroup: { id: 12, focus: () => effects.push('focus auxiliary') } };
				},
				closeAuxiliaryEditorPart: async () => { effects.push('close window'); return true; },
			} as unknown as IEditorPartsService);

			using commands = new CommandService(services);
			const operation = commands.executeCommand(TerminalCommandId.NewInNewWindow);
			if (outcome === 'blocked' || outcome === 'failed') await assert.rejects(operation, outcome === 'blocked' ? /popup blocked/ : /editor failed/);
			else if (outcome === 'canceled' || outcome === 'closed') await assert.rejects(operation, isCancellationError);
			else if (outcome === 'focus-failed') await assert.rejects(operation, /focus failed/);
			else await operation;
			assert.deepEqual(effects, outcome === 'blocked' ? ['open window'] : [
				'open window', ['create terminal', { location: { viewColumn: 12 } }],
				...(outcome === 'opened' ? ['focus window', 'focus auxiliary'] : outcome === 'focus-failed' ? ['focus window', 'close terminal', 'close window'] : ['close window']),
			]);
			assert.equal(instances.length, outcome === 'opened' ? 1 : 0);
		});
	}
});
