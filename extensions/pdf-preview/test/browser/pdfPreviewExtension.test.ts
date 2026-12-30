import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'mocha';
import { URI } from '../../../../src/ash/base/common/uri.js';
import { ExtensionResourceLoaderService } from '../../../../src/ash/platform/extensionResourceLoader/browser/extensionResourceLoaderService.js';
import type { ExtensionSourceKind } from '../../../../src/ash/platform/extensions/common/extensionApi.js';
import { EditorPanes } from '../../../../src/ash/workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../src/ash/workbench/browser/parts/editor/editorPane.js';
import { AdapterManager } from '../../../../src/ash/workbench/contrib/debug/browser/debugAdapterManager.js';
import { AppServerExtensionService } from '../../../../src/ash/workbench/services/extensions/browser/appServerExtensionService.js';
import { createEmptyTestLanguagePacks } from '../../../../src/ash/workbench/services/localization/test/common/localizationTestUtils.js';
import '../../browser/editor.js';

test('Only the built-in PDF package registers the Agent Window file and attachment editor', async () => {
	const manifestJson = await readFile('extensions/pdf-preview/package.json', 'utf8');
	const manifest = JSON.parse(manifestJson);
	assert.deepEqual(manifest.ashUiTargets, ['agents']);
	const descriptor = {
		id: `${manifest.publisher}.${manifest.name}`, name: manifest.name, publisher: manifest.publisher,
		version: manifest.version, displayName: manifest.displayName, manifestJson,
		manifestSha256: `sha256:${createHash('sha256').update(manifestJson).digest('hex')}`,
		packageSha256: `sha256:${'a'.repeat(64)}`,
	};
	let sourceKind: ExtensionSourceKind = 'user';
	const file = { resource: URI.file('/reports/REPORT.PDF'), readOnly: true };
	const attachment = { resource: URI.parse('attachment:/report'), contentType: 'Application/PDF; version=1.7', readOnly: true, initialBytes: new Uint8Array([37, 80, 68, 70]) };
	const id = 'sessions.editor.pdfPreview';
	const matches = () => EditorPanes.getEditorPanesForInput(file).filter(pane => pane.id === id);
	assert.equal(matches().length, 0);
	using adapters = new AdapterManager();
	using extensions = new AppServerExtensionService({
		api: {
			_serviceBrand: undefined,
			list: async () => ({ generation: 1, diagnostics: [], extensions: [{ ...descriptor, sourceKind }] }),
			resources: new ExtensionResourceLoaderService(request => readFile('extensions/pdf-preview/' + request.path)),
		},
	}, createEmptyTestLanguagePacks(), adapters);
	await extensions.start();
	assert.equal(matches().length, 0);
	sourceKind = 'builtIn';
	await extensions.reload();
	const [pane] = matches();
	assert.equal(pane.builtinExtensionId, 'ash.pdf-preview');
	assert.equal(pane.resourceEditor, true);
	assert.equal(pane.canOpen(file), EditorPaneMatch.Default);
	assert.equal(pane.canOpen(attachment), EditorPaneMatch.Default);
	assert.equal(pane.createInput!(file).readOnly, undefined);
	assert.equal(pane.createInput!(attachment), attachment);
	assert.equal(pane.canOpen({ resource: URI.file('/report.pdf.txt') }), EditorPaneMatch.None);
	const diff = { ...file, original: file, modified: file };
	assert.equal(pane.canOpen(diff), EditorPaneMatch.None);
	assert.equal(extensions.hasExecutableEditorDeclarations, false);
	sourceKind = 'registry';
	await extensions.reload();
	assert.equal(matches().length, 0);
});
