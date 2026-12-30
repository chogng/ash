import { AdapterManager } from '../../../debug/browser/debugAdapterManager.js';
import { browserEnvironment } from '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { TextModel } from '../../../../../editor/common/model/textModel.js';
import { CompletionItemKind, CompletionTriggerKind } from '../../../../../editor/common/languages.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { LanguageService } from '../../../../../editor/common/services/languageService.js';
import { TestLanguageFeaturesService } from '../../../../../editor/test/common/testLanguageFeaturesService.js';
import { LanguageCompletionService } from '../../../../../editor/contrib/suggest/browser/suggest.js';
import { SuggestModel } from '../../../../../editor/contrib/suggest/browser/suggestModel.js';
import { SnippetController2 } from '../../../../../editor/contrib/snippet/browser/snippetController2.js';
import { SuggestController } from '../../../../../editor/contrib/suggest/browser/suggestController.js';
import { EditorContributionInstantiation } from '../../../../../editor/browser/editorExtensions.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { createTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import type { ExtensionCatalog, ExtensionDescriptor, ExtensionResourceRequest } from '../../../../../platform/extensions/common/extensionApi.js';
import { ExtensionResourceLoaderService } from '../../../../../platform/extensionResourceLoader/browser/extensionResourceLoaderService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { StandaloneCodeEditorService } from '../../../../../editor/standalone/browser/standaloneCodeEditorService.js';
import { WorkbenchContributionsRegistry, WorkbenchPhase } from '../../../../common/contributions.js';
import { AppServerExtensionService } from '../../../../services/extensions/browser/appServerExtensionService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensionService.js';
import { createEmptyTestLanguagePacks } from '../../../../services/localization/test/common/localizationTestUtils.js';
import { SnippetsService } from '../../browser/snippetsService.js';
import { ISnippetsService } from '../../browser/snippets.js';
import '../../browser/snippets.contribution.js';

const invoke = { triggerKind: CompletionTriggerKind.Invoke } as const;

test('extension snippets reach completion acceptance, placeholder navigation and one-step undo', async () => {
	using fixture = createFixture({ Log: { prefix: ['log', 'loop'], body: 'console.${1:method}(${2:value})$0' } });
	await fixture.extensions.start();
	using model = new TextModel('first line\n  lo', { languageId: 'typescript' });
	const container = document.body.appendChild(document.createElement('div'));
	using editor = createTestCodeEditor({
		container,
		model,
		contributions: [{ id: SnippetController2.ID, ctor: SnippetController2, instantiation: EditorContributionInstantiation.Eager }],
	});
	editor.onDidDispose(() => container.remove());
	editor.setPosition(new Position(2, 5));
	using completion = new LanguageCompletionService(model, fixture.features.completionProvider);
	using suggest = new SuggestModel(completion.results, editor);
	await completion.request('typescript', editor.getPosition()!, invoke);
	assert.deepEqual(suggest.state?.items.map(item => ({ label: item.label, range: item.range })), [
		{ label: 'log', range: new Range(2, 3, 2, 5) },
		{ label: 'loop', range: new Range(2, 3, 2, 5) },
	]);
	assert.equal(suggest.acceptSelected(), true);
	assert.equal(model.getText(), 'first line\n  console.method(value)');
	assert.deepEqual(editor.getSelection(), new Selection(2, 11, 2, 17));
	const snippet = SnippetController2.get(editor)!;
	snippet.next();
	assert.deepEqual(editor.getSelection(), new Selection(2, 18, 2, 23));
	snippet.prev();
	assert.deepEqual(editor.getSelection(), new Selection(2, 11, 2, 17));
	snippet.next();
	snippet.next();
	assert.deepEqual(editor.getSelection(), new Selection(2, 24, 2, 24));
	snippet.cancel();
	model.undo();
	assert.equal(model.getText(), 'first line\n  lo');
	assert.deepEqual(editor.getSelection(), new Selection(2, 5, 2, 5));
});

test('onlySnippets expands a full prefix through Tab, navigates placeholders and undoes once', async () => {
	using fixture = createFixture({ Log: { prefix: 'log', body: 'console.${1:method}(${2:value})$0' } });
	await fixture.extensions.start();
	using model = new TextModel('  log', { languageId: 'typescript' });
	using editor = createTabEditor(fixture.services, model);
	editor.setPosition(new Position(1, 6));

	assert.equal(pressTab(editor).defaultPrevented, true);
	assert.equal(model.getText(), '  console.method(value)');
	assert.deepEqual(editor.getSelection(), new Selection(1, 11, 1, 17));
	assert.equal(pressTab(editor).defaultPrevented, true);
	assert.deepEqual(editor.getSelection(), new Selection(1, 18, 1, 23));
	assert.equal(pressTab(editor, { shiftKey: true }).defaultPrevented, true);
	assert.deepEqual(editor.getSelection(), new Selection(1, 11, 1, 17));
	model.undo();
	assert.equal(model.getText(), '  log');
	assert.deepEqual(editor.getSelection(), new Selection(1, 6, 1, 6));
});

test('onlySnippets preserves indentation, Tab focus mode, and the off setting', async () => {
	using fixture = createFixture({ Log: { prefix: 'log', body: 'logger($1)$0' } });
	await fixture.extensions.start();
	for (const { text, tabCompletion, tabFocusMode } of [
		{ text: 'lo', tabCompletion: 'onlySnippets', tabFocusMode: false },
		{ text: 'catalog', tabCompletion: 'onlySnippets', tabFocusMode: false },
		{ text: 'log', tabCompletion: 'off', tabFocusMode: false },
		{ text: 'log', tabCompletion: 'on', tabFocusMode: false },
		{ text: 'log', tabCompletion: 'onlySnippets', tabFocusMode: true },
	] as const) {
		using model = new TextModel(text, { languageId: 'typescript', insertSpaces: false });
		using editor = createTabEditor(fixture.services, model);
		editor.updateOptions({ tabCompletion, tabFocusMode });
		editor.setPosition(new Position(1, text.length + 1));
		assert.equal(pressTab(editor).defaultPrevented, !tabFocusMode);
		assert.equal(model.getText(), tabFocusMode ? text : text + '\t');
	}
});

test('onlySnippets yields to an existing suggestion and can replace an exact selected prefix', async () => {
	using fixture = createFixture({ Log: { prefix: 'log', body: 'selected(${TM_SELECTED_TEXT})$0' } });
	await fixture.extensions.start();
	using model = new TextModel('log', { languageId: 'typescript' });
	using editor = createTabEditor(fixture.services, model);
	editor.setPosition(new Position(1, 4));
	using preferred = fixture.features.completionProvider.register({
		id: 'test.preferred',
		languageIds: ['typescript'],
		provideCompletionItems: () => ({
			suggestions: [{ id: 'generic', label: 'generic', kind: CompletionItemKind.Keyword, insertText: 'generic', range: new Range(1, 1, 1, 4), preselect: true }],
			incomplete: false,
		}),
	});
	using completion = new LanguageCompletionService(model, fixture.features.completionProvider);
	using session = new SuggestModel(completion.results, editor);
	using suggest = fixture.services.createInstance(SuggestController, editor, editor.view.controller, completion, session, {});
	await completion.request('typescript', editor.getPosition()!, invoke);
	assert.equal(suggest.widget.visible, true);
	assert.equal(pressTab(editor).defaultPrevented, true);
	assert.equal(model.getText(), 'generic');

	model.undo();
	editor.setSelection(new Selection(1, 1, 1, 4));
	assert.equal(pressTab(editor).defaultPrevented, true);
	assert.equal(model.getText(), 'selected(log)');
});

test('Tab reads the last committed snippet generation and releases its editor listener with the contribution', async () => {
	using fixture = createFixture({ Log: { prefix: 'log', body: 'old()' } });
	await fixture.extensions.start();
	using model = new TextModel('log', { languageId: 'typescript', insertSpaces: false });
	using editor = createTabEditor(fixture.services, model);
	editor.setPosition(new Position(1, 4));
	fixture.replace({ Log: { prefix: 'log', body: false } });
	await assert.rejects(fixture.extensions.reload(), /body/u);
	pressTab(editor);
	assert.equal(model.getText(), 'old()');

	model.undo();
	fixture.replace({ Log: { prefix: 'log', body: 'updated()' } });
	await fixture.extensions.reload();
	pressTab(editor);
	assert.equal(model.getText(), 'updated()');

	model.undo();
	fixture.contributions.dispose();
	pressTab(editor);
	assert.equal(model.getText(), 'log\t');
});

function createTabEditor(services: InstantiationService, model: TextModel) {
	const container = document.body.appendChild(document.createElement('div'));
	const editor = createTestCodeEditor({
		container,
		model,
		tabCompletion: 'onlySnippets',
		instantiationService: services,
		contributions: [{ id: SnippetController2.ID, ctor: SnippetController2, instantiation: EditorContributionInstantiation.Eager }],
	});
	editor.onDidDispose(() => container.remove());
	editor.view.layout({ width: 400, height: 100 });
	editor.focus();
	return editor;
}

function pressTab(editor: ReturnType<typeof createTabEditor>, options: KeyboardEventInit = {}): KeyboardEvent {
	const event = new browserEnvironment.window.KeyboardEvent('keydown', {
		key: 'Tab', bubbles: true, cancelable: true, ...options,
	}) as unknown as KeyboardEvent;
	editor.view.controller.element.dispatchEvent(event);
	return event;
}

test('punctuated snippets rank the exact case first in either registration order', async () => {
	for (const prefixes of [['\\A', '\\a'], ['\\a', '\\A']]) {
		using fixture = createFixture({ Symbol: { prefix: prefixes, body: 'symbol' } });
		await fixture.extensions.start();
		for (const prefix of prefixes) {
			using model = new TextModel('  ' + prefix, { languageId: 'typescript' });
			using completion = new LanguageCompletionService(model, fixture.features.completionProvider);
			await completion.request('typescript', new Position(1, 5), invoke);
			const items = completion.results.result?.value.suggestions;
			assert.equal(items?.length, 2);
			assert.equal(items[0].label, prefix);
			assert.deepEqual(items[0].range, new Range(1, 3, 1, 5));
		}
	}
});

test('refresh replaces snippets once, preserves a failed generation, and removes unloaded definitions', async () => {
	using fixture = createFixture({ Log: { prefix: 'log', body: 'old($1)$0' } });
	await fixture.extensions.start();
	const snapshots: Array<{ generation: number; bodies: string[]; }> = [];
	using listener = fixture.features.completionProvider.onDidChangeProviderCatalog(() => snapshots.push({
		generation: fixture.extensions.currentCatalog.generation,
		bodies: fixture.snippets.getSnippetsSync('typescript').map(snippet => snippet.body),
	}));
	fixture.replace({ Log: { prefix: 'log', body: 'new($1)$0' } });
	await fixture.extensions.reload();
	const committed = fixture.extensions.currentCatalog;
	fixture.replace({ Log: { prefix: 'log', body: 5 } });
	await assert.rejects(fixture.extensions.reload(), /body/);
	assert.equal(fixture.extensions.currentCatalog, committed);
	assert.deepEqual(fixture.snippets.getSnippetsSync('typescript').map(snippet => snippet.body), ['new($1)$0']);
	fixture.remove();
	await fixture.extensions.reload();
	assert.deepEqual(fixture.snippets.getSnippetsSync('typescript'), []);
	assert.deepEqual(snapshots, [
		{ generation: 2, bodies: ['new($1)$0'] },
		{ generation: 4, bodies: [] },
	]);
	assert.deepEqual(fixture.reads, [1, 2, 3]);
});

test('a later contribution commit failure retains both snippets and file-template defaults', async () => {
	let invalid = false;
	using fixture = createFixture({ Class: { prefix: 'class', body: 'old($1)$0', isFileTemplate: true } }, false, () => ({
		'snippets.transactionCount': { type: 'integer', default: invalid ? 'invalid' : 1 },
	}));
	await fixture.extensions.start();
	const committed = fixture.extensions.currentCatalog;
	const providerCatalog = fixture.features.completionProvider.providerCatalog;
	invalid = true;
	fixture.replace({ Class: { prefix: 'class', body: 'candidate($1)$0', isFileTemplate: true } });
	await assert.rejects(fixture.extensions.reload(), /snippets.transactionCount/);
	assert.equal(fixture.extensions.currentCatalog, committed);
	assert.equal(fixture.features.completionProvider.providerCatalog, providerCatalog);
	assert.deepEqual(fixture.snippets.getSnippetsSync('typescript').map(snippet => snippet.body), ['old($1)$0']);
	assert.deepEqual(fixture.extensions.fileTemplates.currentCatalog.templates.map(template => template.body), ['old()']);
});

test('the public contribution boundary replays an unchanged snapshot to a replacement snippet owner', async () => {
	using fixture = createFixture({ Log: { prefix: 'log', body: 'log($1)$0' } }, true);
	await fixture.extensions.start();
	const replacement = fixture.replaceOwner();
	assert.deepEqual(replacement.getSnippetsSync('typescript'), []);
	await fixture.extensions.reload();
	assert.deepEqual(replacement.getSnippetsSync('typescript').map(snippet => snippet.body), ['log($1)$0']);
	assert.deepEqual(replacement.getSnippetsSync('javascript').map(snippet => snippet.body), ['log($1)$0']);
	assert.deepEqual(fixture.requests, [
		{ generation: 1, extensionId: 'ash.snippets', path: 'snippets/demo.json' },
		{ generation: 1, extensionId: 'ash.snippets', path: 'snippets/demo.json' },
	]);
	await fixture.extensions.reload();
	assert.equal(fixture.requests.length, 2);
	assert.equal(fixture.features.completionProvider.providerCatalog.providers.length, 1);
});

for (const stage of ['resource'] as const) {
	test(`a snippet owner replaced during ${stage} loading receives only the final committed generation`, async () => {
		using fixture = createFixture({ Log: { prefix: 'log', body: 'old($1)$0' } });
		await fixture.extensions.start();
		fixture.replace({ Log: { prefix: 'log', body: 'latest($1)$0' } });
		const gate = fixture.pauseNext(stage);
		const reload = fixture.extensions.reload();
		await gate.entered;
		try {
			const replacement = fixture.replaceOwner();
			const observations: number[] = [];
			using listener = fixture.extensions.onDidChange(catalog => observations.push(catalog.generation));
			gate.release();
			await reload;
			assert.deepEqual(replacement.getSnippetsSync('typescript').map(snippet => snippet.body), ['latest($1)$0']);
			assert.deepEqual(observations, [2]);
			assert.deepEqual(fixture.reads, [1, 2, 2]);
		} finally {
			gate.release();
			await reload;
		}
	});
}

for (const failure of [new Error('Snippet resource unavailable'), Uint8Array.of(0xc3, 0x28)]) {
	test(`the public resource boundary preserves the last usable snippets after ${failure instanceof Error ? 'read failure' : 'invalid UTF-8'}`, async () => {
		using fixture = createFixture({ Log: { prefix: 'log', body: 'old($1)$0' } });
		await fixture.extensions.start();
		const catalog = fixture.extensions.currentCatalog;
		const providers = fixture.features.completionProvider.providerCatalog;
		fixture.replace({ Log: { prefix: 'log', body: 'next($1)$0' } });
		fixture.nextResource(failure);
		await assert.rejects(fixture.extensions.reload(), failure instanceof Error ? failure : TypeError);
		assert.equal(fixture.extensions.currentCatalog, catalog);
		assert.equal(fixture.features.completionProvider.providerCatalog, providers);
		assert.deepEqual(fixture.snippets.getSnippetsSync('typescript').map(snippet => snippet.body), ['old($1)$0']);
		await fixture.extensions.reload();
		assert.deepEqual(fixture.snippets.getSnippetsSync('typescript').map(snippet => snippet.body), ['next($1)$0']);
	});
}

test('scope lists, alternate prefixes and punctuation retain their own ranges and stable identities', async () => {
	using fixture = createFixture({
		Log: { prefix: ['log', 'loop'], scope: 'typescript, javascript', body: '$1' },
		Php: { prefix: '<?php', body: 'php($1)' },
		Region: { prefix: '#region', body: 'region($1)' },
		Foreign: { prefix: 'loop', scope: 'python', body: 'foreign' },
	}, true);
	await fixture.extensions.start();
	using model = new TextModel('loo', { languageId: 'typescript' });
	using completion = new LanguageCompletionService(model, fixture.features.completionProvider);
	await completion.request('typescript', new Position(1, 4), invoke);
	assert.deepEqual(completion.results.result?.value.suggestions.map(item => ({ label: item.label, range: item.range })), [{ label: 'loop', range: new Range(1, 1, 1, 4) }]);
	const identity = completion.results.result!.value.suggestions[0].id;
	fixture.replace({ Earlier: { prefix: 'early', body: 'earlier' }, ...fixture.contents });
	await fixture.extensions.reload();
	await completion.request('typescript', new Position(1, 4), invoke);
	assert.equal(completion.results.result!.value.suggestions[0].id, identity);
	for (const [text, label] of [['  <?p', '<?php'], ['  #reg', '#region']] as const) {
		model.setValue(text);
		await completion.request('typescript', new Position(1, text.length + 1), invoke);
		assert.deepEqual(completion.results.result?.value.suggestions.map(item => ({ label: item.label, range: item.range })), [{ label, range: new Range(1, 3, 1, text.length + 1) }]);
	}
	model.setValue('catalog');
	await completion.request('typescript', new Position(1, 8), invoke);
	assert.deepEqual(completion.results.result?.value.suggestions, []);
	assert.equal(fixture.snippets.getSnippetsSync('javascript').filter(snippet => snippet.name === 'Log').length, 2);
});

test('file-template defaults remain available without duplicating templates for each prefix', async () => {
	using fixture = createFixture({ Class: { prefix: ['class', 'cls'], body: ['class ${1:Name} {', '\t$0', '}'], isFileTemplate: true } });
	await fixture.extensions.start();
	assert.deepEqual(fixture.extensions.fileTemplates.currentCatalog.templates.map(template => ({ label: template.label, body: template.body, languageId: template.languageId })), [{ label: 'Class', body: 'class Name {\n\t\n}', languageId: 'typescript' }]);
	assert.equal(fixture.snippets.getSnippetsSync('typescript').length, 2);
});

test('startup commits snippet resources before the completion contribution is created', async () => {
	using fixture = createFixture({ Class: { prefix: 'class', body: 'class ${1:Name} {}', isFileTemplate: true } }, false, undefined, false);
	assert.equal(fixture.features.completionProvider.providerCatalog.providers.length, 0);
	await fixture.extensions.start();
	const catalog = fixture.extensions.currentCatalog;
	assert.deepEqual(fixture.extensions.fileTemplates.currentCatalog.templates.map(template => [template.label, template.body]), [['Class', 'class Name {}']]);
	assert.equal(fixture.reads.length, 1);
	fixture.contributions.advance(WorkbenchPhase.BlockStartup);
	assert.equal(fixture.features.completionProvider.providerCatalog.providers.length, 1);
	assert.equal(fixture.extensions.currentCatalog, catalog);
	assert.equal(fixture.reads.length, 1);
});

test('extension disposal clears the snippet owner and contribution disposal removes its provider', async () => {
	using fixture = createFixture({ Log: { prefix: 'log', body: '$1' } });
	await fixture.extensions.start();
	fixture.extensions.dispose();
	assert.deepEqual(fixture.snippets.getSnippetsSync('typescript'), []);
	fixture.contributions.dispose();
	assert.deepEqual(fixture.features.completionProvider.providerCatalog.providers, []);
});

test('production creation rejects missing required services and duplicate snippet owners', () => {
	using services = new InstantiationService(snippetServiceCollection());
	assert.throws(() => services.get(ISnippetsService), /Unknown service: extensionService/u);
	using fixture = createFixture({});
	assert.throws(() => fixture.services.createInstance(SnippetsService), /already registered/);
});

function snippetServiceCollection(): ServiceCollection {
	return new ServiceCollection(...getSingletonServiceDescriptors().filter(([id]) => id === ISnippetsService));
}

function createFixture(initial: Record<string, unknown>, duplicateResource = false, configurationProperties?: () => Record<string, unknown>, startCompletionProvider = true) {
	const resources = new DisposableStore();
	const languages = resources.add(new LanguageService());
	const features = resources.add(new TestLanguageFeaturesService());
	const services = resources.add(new InstantiationService(snippetServiceCollection()));
	let generation = 1;
	let contents = initial;
	let present = true;
	const reads: number[] = [];
	const requests: ExtensionResourceRequest[] = [];
	let nextResource: Uint8Array | Error | undefined;
	const gates = new Map<'resource', { entered: DeferredPromise<void>; release: DeferredPromise<void>; }>();
	const extensions = resources.add(new AppServerExtensionService({
		api: {
			_serviceBrand: undefined,
			list: async (): Promise<ExtensionCatalog> => ({ generation, extensions: present ? [descriptor()] : [], diagnostics: [] }),
			resources: new ExtensionResourceLoaderService(async request => {
				reads.push(request.generation);
				requests.push(request);
				const value = nextResource ?? new TextEncoder().encode(JSON.stringify(contents));
				nextResource = undefined;
				await pause('resource');
				if (value instanceof Error) throw value;
				return value;
			}),
		},

		languageService: languages,
		languageConfigurationService: features.languageConfigurationService,
	}, createEmptyTestLanguagePacks(), resources.add(new AdapterManager())));
	services.registerInstance(IExtensionService, extensions);
	services.registerInstance(ILanguageFeaturesService, features);
	services.registerInstance(ICodeEditorService, resources.add(new StandaloneCodeEditorService()));
	services.registerInstance(ILanguageService, languages);
	const snippets = services.get(ISnippetsService);
	const contributions = resources.add(WorkbenchContributionsRegistry.createHost(services, error => { throw error; }, ['workbench.contrib.snippets']));
	if (startCompletionProvider) contributions.advance(WorkbenchPhase.BlockStartup);
	return {
		extensions, features, services, snippets, contributions, reads, requests,
		nextResource(value: Uint8Array | Error): void { nextResource = value; },
		pauseNext(stage: 'resource'): { entered: Promise<void>; release(): void; } {
			const gate = { entered: new DeferredPromise<void>(), release: new DeferredPromise<void>() };
			gates.set(stage, gate);
			return { entered: gate.entered.p, release: () => { void gate.release.complete(); } };
		},
		replaceOwner(): ISnippetsService {
			(snippets as SnippetsService).dispose();
			contributions.dispose();
			const scope = resources.add(services.createChild(snippetServiceCollection()));
			const replacement = scope.get(ISnippetsService);
			const host = resources.add(WorkbenchContributionsRegistry.createHost(scope, error => { throw error; }, ['workbench.contrib.snippets']));
			host.advance(WorkbenchPhase.BlockStartup);
			return replacement;
		},
		get contents() { return contents; },
		replace(next: Record<string, unknown>): void { contents = next; generation++; },
		remove(): void { present = false; generation++; },
		[Symbol.dispose](): void { resources.dispose(); },
	};

	async function pause(stage: 'resource'): Promise<void> {
		const gate = gates.get(stage);
		if (!gate) return;
		gates.delete(stage);
		await gate.entered.complete();
		await gate.release.p;
	}

	function descriptor(): ExtensionDescriptor {
		const manifestJson = JSON.stringify({
			name: 'snippets', publisher: 'ash', version: `1.0.${generation}`, contributes: {
				languages: [{ id: 'typescript' }, { id: 'javascript' }],
				configuration: { properties: configurationProperties?.() ?? {} },
				snippets: duplicateResource ? [{ language: ['typescript', 'javascript'], path: 'snippets/demo.json' }, { language: 'typescript', path: 'snippets/demo.json' }] : [{ language: 'typescript', path: 'snippets/demo.json' }],
			}
		});
		const digest = 'sha256:' + createHash('sha256').update(manifestJson).digest('hex');
		return { id: 'ash.snippets', name: 'snippets', publisher: 'ash', version: `1.0.${generation}`, displayName: 'Snippets', sourceKind: 'builtIn', manifestJson, manifestSha256: digest, packageSha256: digest };
	}
}
