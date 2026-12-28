import type { Plugin, Rolldown } from 'vite';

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

export const rendererOutput = {
	// Contributions register through module side effects; splitting must retain import execution order.
	strictExecutionOrder: true,
	// This V8 directive must survive minification at the start of the script.
	postBanner: chunk => chunk.moduleIds.some(isInputModule) ? '//# allFunctionsCalledOnLoad' : '',
	codeSplitting: {
		groups: [{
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
} satisfies Rolldown.OutputOptions;

// These dynamic imports separate localization, backend connection and registration.
// A lazy feature importing one startup module should not force another file read
// on the critical path. Keep the distinct startup paths of every HTML entry.
const startupRoots = [
	'/workbench/electron-browser/desktop.main.ts',
	'/code/electron-browser/workbench/workbench.contributions.ts',
	'/workbench/browser/workbench.ts',
	'/workbench/browser/webRendererApi.ts',
	'/workbench/workbench.web.main.ts',
	'/sessions/electron-browser/sessions.main.ts',
	'/sessions/sessions.desktop.main.ts',
	'/sessions/sessions.web.main.internal.ts',
];

export function desktopStartupChunks(): Plugin {
	const names = new Map<string, string>();
	return {
		name: 'ash-desktop-startup-chunks',
		apply: 'build',
		buildEnd() {
			names.clear();
			const roots = [...this.getModuleIds()].filter(id => {
				const path = id.replaceAll('\\', '/');
				return this.getModuleInfo(id)?.isEntry || startupRoots.some(root => path.endsWith(root));
			}).sort();
			for (const [index, root] of roots.entries()) {
				const visited = new Set<string>([root]);
				for (const id of visited) {
					names.set(id, (names.get(id) ?? 'startup') + '-' + index);
					for (const dependency of this.getModuleInfo(id)?.importedIds ?? []) visited.add(dependency);
				}
			}
		},
		outputOptions(options) {
			// Protocol chunks keep precedence. Recursive grouping would move shared
			// dependencies across the entry boundaries computed above.
			const groups = rendererOutput.codeSplitting.groups;
			return {
				...options, codeSplitting: {
					includeDependenciesRecursively: false,
					groups: [...groups.slice(0, -1), {
						name: id => names.get(id) ?? null,
						test: id => names.has(id),
						maxSize: 700_000,
					}, groups.at(-1)!],
				}
			};
		},
	};
}
