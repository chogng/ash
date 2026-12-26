import type { Rolldown } from 'vite';

// Limit eager compilation to the chunks containing the synchronous editing path.
// Match source modules so content hashes and chunk ordering can change freely.
const inputModules = new Set([
	'editor/common/cursor/cursor.ts',
	'editor/common/model/textModel.ts',
	'editor/common/model/tokens/treeSitter/treeSitterSyntaxTokenBackend.ts',
	'workbench/services/treeSitter/browser/statementViewport.ts',
]);

function isInputModule(id: string): boolean {
	const path = id.replaceAll('\\', '/');
	const index = path.lastIndexOf('/src/ash/');
	return index >= 0 && inputModules.has(path.slice(index + '/src/ash/'.length));
}

export const rendererOutput: Rolldown.OutputOptions = {
	// Contributions register through module side effects; splitting must retain import execution order.
	strictExecutionOrder: true,
	// This V8 directive must survive minification at the start of the script.
	postBanner: chunk => chunk.moduleIds.some(isInputModule) ? '//# allFunctionsCalledOnLoad' : '',
	codeSplitting: {
		groups: [{
			name: id => `localization-messages-${id.replaceAll('\\', '/').split('/').at(-1)!.slice('localizationMessages.'.length, -3)}`,
			test: id => /\/\.build\/desktop\/localization\/localizationMessages\.[^/]+\.ts$/u.test(id.replaceAll('\\', '/')),
		}, {
			name: id => `localization-${id.replaceAll('\\', '/').split('/').at(-1)!.slice('localizationCatalog.'.length, -3)}`,
			// Languages grow independently; keep each catalog separate from Workbench code and other languages.
			test: id => /\/\.build\/desktop\/localization\/localizationCatalog\.[^/]+\.ts$/u.test(id.replaceAll('\\', '/')),
		}, {
			name: id => id.replaceAll('\\', '/').split('/').at(-1)!.slice(0, -3),
			// Generated schema modules have their own byte budget; keep their data independently splittable.
			test: id => /\/\.build\/protocol\/typescript\/AppServerProtocolSchema\d+\.ts$/u.test(id.replaceAll('\\', '/')),
		}, {
			name: 'app-server-protocol',
			// Keep the shared decoder separate from Workbench contributions and validation data.
			test: id => id.replaceAll('\\', '/').endsWith('/.build/protocol/typescript/AppServerProtocolDecoder.ts'),
		}, {
			name: 'shared',
			test: () => true,
			entriesAware: true,
			// Rolldown splits before minification; buildMetricsPlugin checks final emitted bytes.
			maxSize: 800_000,
		}],
	},
};
