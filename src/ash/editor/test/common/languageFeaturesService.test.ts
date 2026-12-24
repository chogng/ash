import { noneDisposable } from '../../../base/common/lifecycle.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { URI } from '../../../base/common/uri.js';
import { LanguageFeatureRegistry } from '../../common/languageFeatureRegistry.js';
import { TestLanguageConfigurationService } from './modes/testLanguageConfigurationService.js';
import { TextModel } from '../../common/model/textModel.js';
import { LanguageFeaturesService } from '../../common/services/languageFeaturesService.js';
import { LanguageService } from '../../common/services/languageService.js';

ensureNoDisposablesAreLeakedInTestSuite();

test('disposing the language service releases provider registrations and change listeners', () => {
	using service = new LanguageFeaturesService();
	let changes = 0;
	using listener = service.codeActionProvider.onDidChange(() => changes++);
	using registration = service.codeActionProvider.register('*', { provideCodeActions: () => ({ actions: [], ...noneDisposable }) });
	assert.equal(changes, 1);
	service.dispose();
	assert.deepEqual(service.codeActionProvider.allNoModel(), []);
	registration.dispose();
	assert.equal(changes, 1);
	assert.throws(() => service.codeActionProvider.register('*', { provideCodeActions: () => ({ actions: [], ...noneDisposable }) }), /disposed/);
});

test('language identity, configuration, and feature providers have separate owners', () => {
	using languageService = new LanguageService();
	using languageConfigurationService = new TestLanguageConfigurationService();
	using languageFeaturesService = new LanguageFeaturesService();
	using model = new TextModel('', { languageId: 'demo' });

	assert.equal(languageService.resolveLanguageId({ resource: URI.file('C:\\project\\source.ts') }), undefined);
	assert.equal(languageConfigurationService.getLanguageConfiguration('typescript').comments?.lineCommentToken, undefined);
	assert.deepEqual(languageFeaturesService.hoverProvider.ordered(model), []);

	using language = languageService.registerLanguage({ id: 'demo', extensions: ['.demo'] });
	using configuration = languageConfigurationService.register('demo', { comments: { lineComment: '//' } });
	using hover = languageFeaturesService.hoverProvider.register('demo', { provideHover: () => undefined });

	assert.equal(languageService.resolveLanguageId({ resource: URI.file('C:\\project\\source.demo') }), 'demo');
	assert.equal(languageConfigurationService.getLanguageConfiguration('demo').comments?.lineCommentToken, '//');
	assert.equal(languageFeaturesService.hoverProvider.ordered(model).length, 1);
});

test('the language service starts with plain text and follows explicit language registration', () => {
	using service = new LanguageService();
	const resource = URI.file('/project/main.ts');
	const selection = service.createByFilepathOrFirstLine(resource);
	const changes: string[] = [];
	using listener = selection.onDidChange(languageId => changes.push(languageId));
	assert.deepEqual(service.getRegisteredLanguageIds(), ['plaintext']);
	assert.equal(service.guessLanguageIdByFilepathOrFirstLine(URI.file('/project/readme.txt')), 'plaintext');
	assert.equal(selection.languageId, 'plaintext');
	const registration = service.registerLanguage({ id: 'typescript', extensions: ['.ts'] });
	assert.equal(selection.languageId, 'typescript');
	registration.dispose();
	assert.equal(selection.languageId, 'plaintext');
	assert.deepEqual(changes, ['typescript', 'plaintext']);
});

test('language feature registries report effective provider changes', () => {
	using languageConfigurationService = new TestLanguageConfigurationService();
	using languageFeaturesService = new LanguageFeaturesService();
	let changes = 0;
	using listener = languageFeaturesService.colorProvider.onDidChange(() => changes += 1);
	assert.equal(changes, 0);
	const registration = languageFeaturesService.colorProvider.register('css', {
		provideDocumentColors: () => [],
		provideColorPresentations: () => [],
	});
	assert.equal(changes, 1);
	registration.dispose();
	assert.equal(changes, 2);
	registration.dispose();
	assert.equal(changes, 2);
});

test('language feature registries preserve canonical selector ordering and candidate invalidation', () => {
	using model = new TextModel('value', { languageId: 'typescript', resource: URI.parse('file:///workspace/value.ts') });
	using registry = new LanguageFeatureRegistry<string>();
	const counts: number[] = [];
	using listener = registry.onDidChange(count => counts.push(count));

	using wildcard = registry.register('*', 'wildcard');
	using first = registry.register('typescript', 'first');
	using second = registry.register('typescript', 'second');
	using builtin = registry.register({ language: 'typescript', isBuiltin: true }, 'builtin');
	assert.deepEqual(registry.ordered(model), ['second', 'first', 'builtin', 'wildcard']);
	assert.deepEqual(registry.orderedGroups(model), [['second', 'first', 'builtin'], ['wildcard']]);
	assert.equal(registry.has(model), true);
	assert.deepEqual([...registry.registeredLanguageIds], ['typescript', '*']);

	second.dispose();
	assert.deepEqual(registry.ordered(model), ['first', 'builtin', 'wildcard']);
	assert.deepEqual(counts, [1, 2, 3, 4, 3]);
});

test('exclusive language feature selectors replace ordinary matches except during recursive lookup', () => {
	using model = new TextModel('value', { languageId: 'typescript' });
	using registry = new LanguageFeatureRegistry<string>();
	using wildcard = registry.register('*', 'wildcard');
	using language = registry.register('typescript', 'language');
	using exclusive = registry.register({ language: 'typescript', exclusive: true }, 'exclusive');

	assert.deepEqual(registry.ordered(model), ['exclusive']);
	assert.deepEqual(registry.ordered(model, true), ['language', 'wildcard']);
});

test('extension provider replacement updates diagnostics and navigation atomically', () => {
	using service = new LanguageFeaturesService();
	using model = new TextModel('# Heading', { languageId: 'markdown' });
	const diagnostics = { id: 'markdown', languageIds: ['markdown'], provideDiagnostics: () => ({ diagnostics: [] }) };
	const definitions = { selector: 'markdown', provider: { provideDefinition: () => [] } };
	using registration = service.registerProviderBatch({ syntax: [diagnostics], definitions: [definitions] });
	const observations: number[] = [];
	using listener = service.syntaxProvider.onDidChange(() => observations.push(service.definitionProvider.all(model).length));
	registration.replace({ syntax: [{ ...diagnostics }], documentSymbols: [{ selector: 'markdown', provider: { provideDocumentSymbols: () => [] } }] });
	assert.deepEqual(observations, [0]);
	assert.equal(service.documentSymbolProvider.all(model).length, 1);
	assert.throws(() => registration.replace({ syntax: [{ ...diagnostics, id: 'bad id' }] }), /Syntax provider ID/);
	assert.equal(service.syntaxProvider.getDiagnosticProviders('markdown').length, 1);
	assert.equal(service.documentSymbolProvider.all(model).length, 1);
	registration.dispose();
	assert.deepEqual([service.syntaxProvider.getDiagnosticProviders('markdown').length, service.documentSymbolProvider.all(model).length], [0, 0]);
});

test('navigation-only batch updates retain syntax providers without invalidating open models', () => {
	using service = new LanguageFeaturesService();
	const diagnostics = { id: 'markdown', languageIds: ['markdown'], provideDiagnostics: () => ({ diagnostics: [] }) };
	using registration = service.registerProviderBatch({ syntax: [diagnostics] });
	const selected = service.syntaxProvider.getDiagnosticProviders('markdown')[0];
	let changes = 0;
	using listener = service.syntaxProvider.onDidChange(() => changes++);
	registration.replace({ syntax: [diagnostics], documentSymbols: [{ selector: 'markdown', provider: { provideDocumentSymbols: () => [] } }] });
	assert.equal(changes, 0);
	assert.equal(service.syntaxProvider.getDiagnosticProviders('markdown')[0], selected);
	registration.replace({ syntax: [{ ...diagnostics }] });
	assert.equal(changes, 1);
	assert.notEqual(service.syntaxProvider.getDiagnosticProviders('markdown')[0], selected);
});
