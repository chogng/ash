import assert from 'node:assert/strict';
import { test } from 'mocha';
import { URI } from '../../../../../base/common/uri.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { LanguageFeaturesService } from '../../../../../editor/common/services/languageFeaturesService.js';
import { ICodebaseSymbolsApi } from '../../../../../platform/codebaseSymbols/common/codebaseSymbolsApi.js';
import { ICodebaseSymbolsService } from '../../../../../platform/codebaseSymbols/common/codebaseSymbolsService.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { WorkbenchContributionsRegistry, WorkbenchPhase } from '../../../../common/contributions.js';
import { TestWorkspaceService } from '../../../configuration/test/common/testServices.js';
import { getWorkspaceSymbols } from '../../../../contrib/search/common/search.js';
import '../../browser/codebaseSymbols.contribution.js';

const readyStatus = Object.freeze({
	state: 'ready' as const,
	rootId: 'root-1',
	generation: 3,
	sourceGeneration: 7,
	indexedSourceCount: 2,
	indexedSymbolCount: 4,
	symbolLimitHit: false,
});

test('codebase-symbols service validates limits and removes transport nulls', async () => {
	let request: { readonly query: string; readonly maxResults: number; } | undefined;
	const api: ICodebaseSymbolsApi = {
		status: async () => readyStatus,
		search: async params => {
			request = params;
			return {
				status: readyStatus,
				hits: [{
					name: 'SessionStore',
					kind: 'struct',
					containerName: null,
					path: 'src/session.rs',
					language: 'rust',
					sourceRevision: 'sha256:current',
					declarationRange: { start: { lineIndex: 1, columnIndex: 0 }, end: { lineIndex: 3, columnIndex: 1 } },
					selectionRange: { start: { lineIndex: 1, columnIndex: 7 }, end: { lineIndex: 1, columnIndex: 19 } },
					score: 42,
					matchedIndices: [0, 7],
				}],
				discardedStaleHitCount: 1,
			};
		},
		synchronize: async () => ({ generation: 0, dirtyDocumentCount: 0 }),
		close: async () => ({ generation: 0, dirtyDocumentCount: 0 }),
	};
	const descriptors = getSingletonServiceDescriptors().filter(([id]) => id === ICodebaseSymbolsService);
	assert.equal(descriptors.length, 1);
	using features = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({
		id: 'symbols',
		folders: [{ id: 'symbols', index: 0, uri: URI.file('/symbols'), name: 'symbols' }],
	});
	using services = new InstantiationService(new ServiceCollection(
		descriptors[0]!,
		[ILanguageFeaturesService, features],
		[IWorkspaceContextService, workspace],
	));
	const failures: unknown[] = [];
	using missingApi = WorkbenchContributionsRegistry.createHost(services, error => failures.push(error), ['workbench.contrib.codebaseSymbols']);
	missingApi.advance(WorkbenchPhase.BlockRestore);
	assert.match(String(failures[0]), /codebaseSymbolsApi/);
	assert.equal(features.workspaceSymbolProvider.allNoModel().length, 0);

	services.registerInstance(ICodebaseSymbolsApi, api);
	const service = services.get(ICodebaseSymbolsService);
	const result = await service.search('ss', 25);

	assert.deepEqual(request, { query: 'ss', maxResults: 25 });
	assert.equal(result.status.generation, 3);
	assert.equal(result.discardedStaleMatchCount, 1);
	assert.deepEqual(result.matches[0], {
		name: 'SessionStore',
		kind: 'struct',
		path: 'src/session.rs',
		language: 'rust',
		sourceRevision: 'sha256:current',
		declarationRange: { start: { lineIndex: 1, columnIndex: 0 }, end: { lineIndex: 3, columnIndex: 1 } },
		selectionRange: { start: { lineIndex: 1, columnIndex: 7 }, end: { lineIndex: 1, columnIndex: 19 } },
		score: 42,
		matchedIndices: [0, 7],
	});
	await assert.rejects(service.search('x', 0), RangeError);
	await assert.rejects(service.search('x'.repeat(8_193), 1), RangeError);

	using contributions = WorkbenchContributionsRegistry.createHost(services, error => { throw error; }, ['workbench.contrib.codebaseSymbols']);
	contributions.advance(WorkbenchPhase.BlockRestore);
	contributions.advance(WorkbenchPhase.AfterRestored);
	const providers = features.workspaceSymbolProvider.allNoModel();
	assert.equal(providers.length, 1);
	const symbols = await getWorkspaceSymbols(providers, 'ss');
	assert.deepEqual(symbols.map(symbol => symbol.location.uri.path), ['/symbols/src/session.rs']);
	contributions.dispose();
	assert.equal(features.workspaceSymbolProvider.allNoModel().length, 0);
});
