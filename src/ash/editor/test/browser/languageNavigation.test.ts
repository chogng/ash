import { CancellationToken } from '../../../base/common/cancellation.js';
import { registerTestCodeEditorFeatures } from '../../../../../test/fixtures/codeEditorFeatures.js';
import { after as afterCodeFeatures } from 'mocha';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { URI } from '../../../base/common/uri.js';
import { Range } from '../../common/core/range.js';
import { ICodeEditorService } from '../../browser/services/codeEditorService.js';
import { createLanguageFeatureEditor } from './testLanguageFeatureEditor.js';
import type { ReferencesController } from '../../contrib/gotoSymbol/browser/peek/referencesController.js';
await import('../../contrib/gotoSymbol/browser/peek/referencesController.js');

test('definition navigation sends the requested side group and target selection to the editor service', async () => {
	using fixture = createLanguageFeatureEditor();
	const target = { uri: URI.file('/other.ts'), range: new Range(2, 1, 2, 13), targetSelectionRange: new Range(2, 7, 2, 12) };
	using provider = fixture.features.definitionProvider.register('typescript', { provideDefinition: () => [target] });
	const opened: unknown[] = [];
	using handler = fixture.editor.invokeWithinContext(accessor => accessor.get(ICodeEditorService).registerCodeEditorOpenHandler(async (input, source, sideBySide) => {
		opened.push({ input, source, sideBySide });
		return fixture.editor;
	}));
	await fixture.editor.getContribution<ReferencesController>('editor.contrib.referencesController')!.navigate('definition', { openToSide: true });
	assert.deepEqual(opened, [{ input: { resource: target.uri, options: { selection: target.targetSelectionRange } }, source: fixture.editor, sideBySide: true }]);
	assert.deepEqual(fixture.opened, []);
});

test('navigation keeps source identity and deduplicates targets before opening', async () => {
	using fixture = createLanguageFeatureEditor();
	const target = { uri: URI.file('/other.ts'), range: new Range(2, 1, 2, 13), targetSelectionRange: new Range(2, 7, 2, 12) };
	let resource: URI | undefined;
	using first = fixture.features.definitionProvider.register('typescript', {
		provideDefinition: (document, position, token) => { resource = document.uri; return [target]; },
	});
	using duplicate = fixture.features.definitionProvider.register('typescript', { provideDefinition: () => [target] });
	await fixture.editor.getContribution<ReferencesController>('editor.contrib.referencesController')!.navigate('definition');
	assert.equal(resource, fixture.model.uri);
	assert.deepEqual(fixture.opened, [target]);
	assert.equal(Object.isFrozen(fixture.opened[0]), true);
});

test('navigation queries every supported operation and passes the reference context', async () => {
	using fixture = createLanguageFeatureEditor();
	const location = { uri: URI.file('/other.ts'), range: new Range(1, 1, 1, 6) };
	let includeDeclaration: boolean | undefined;
	using declarations = fixture.features.declarationProvider.register('typescript', { provideDeclaration: () => [location] });
	using implementations = fixture.features.implementationProvider.register('typescript', { provideImplementation: () => [location] });
	using types = fixture.features.typeDefinitionProvider.register('typescript', { provideTypeDefinition: () => [location] });
	using references = fixture.features.referenceProvider.register('typescript', {
		provideReferences: (document, position, context, token) => {
			includeDeclaration = context.includeDeclaration;
			return [location];
		}
	});
	const controller = fixture.editor.getContribution<ReferencesController>('editor.contrib.referencesController')!;
	for (const kind of ['declaration', 'implementation', 'typeDefinition', 'references'] as const) {
		await controller.navigate(kind, { includeDeclaration: false });
	}
	assert.equal(includeDeclaration, false);
	assert.deepEqual(fixture.opened, [location, location, location, location]);
});

for (const change of ['content', 'language', 'dispose', 'provider', 'selection'] as const) {
	test(`navigation cancels on ${change} without opening stale targets`, async () => {
		using fixture = createLanguageFeatureEditor();
		let finish!: () => void;
		let token!: CancellationToken;
		using provider = fixture.features.definitionProvider.register('typescript', {
			provideDefinition: (document, position, cancellation) => {
				token = cancellation;
				return new Promise(resolve => { finish = () => resolve([{ uri: URI.file('/other.ts'), range: new Range(1, 1, 1, 6) }]); });
			},
		});
		const pending = fixture.editor.getContribution<ReferencesController>('editor.contrib.referencesController')!.navigate('definition');
		if (change === 'content') fixture.model.setValue('changed');
		if (change === 'language') fixture.model.setLanguage('javascript');
		if (change === 'dispose') fixture.model.dispose();
		if (change === 'provider') provider.dispose();
		if (change === 'selection') fixture.editor.setPosition({ lineNumber: 1, column: 2 });
		assert.equal(token.isCancellationRequested, true);
		finish();
		await pending;
		assert.deepEqual(fixture.opened, []);
		assert.deepEqual(fixture.errors, []);
	});
}

const codeFeatures = registerTestCodeEditorFeatures();
afterCodeFeatures(() => codeFeatures.dispose());
