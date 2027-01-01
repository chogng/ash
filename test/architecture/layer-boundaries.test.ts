import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { test } from 'mocha';
import ts from 'typescript';
import { findDesktopRoot } from './testPaths.js';

const desktopRoot = findDesktopRoot(import.meta.dirname);
const sourceRoot = resolve(desktopRoot, 'src/ash');
// Tasks keeps its shared domain API with the contribution, not in a second services owner.
const taskContracts = [
	join(sourceRoot, 'workbench/contrib/tasks/common/taskService.ts'),
	join(sourceRoot, 'workbench/contrib/tasks/common/tasks.ts'),
	join(sourceRoot, 'workbench/contrib/tasks/common/problemMatcher.ts'),
];

test('Base and Platform production imports preserve the layer direction', () => {
	const violations: string[] = [];
	const baseRoot = join(sourceRoot, 'base');
	// NLS is a shared root entry point used by every frontend layer.
	const nlsRoot = join(sourceRoot, 'nls.ts');
	assert.equal(existsSync(nlsRoot), true, 'shared NLS root');
	assert.equal(existsSync(join(baseRoot, 'common/nls.ts')), false, 'NLS has one root owner');
	for (const target of localImports(nlsRoot)) {
		if (!target.startsWith(`${baseRoot}${sep}`)) violations.push(`${sourceName(nlsRoot)} -> ${sourceName(target)}`);
	}
	for (const file of productionTypeScriptFiles(join(sourceRoot, 'base'))) {
		for (const target of localImports(file)) {
			if (target.startsWith(sourceRoot) && target !== nlsRoot && !target.startsWith(`${baseRoot}${sep}`)) violations.push(`${sourceName(file)} -> ${sourceName(target)}`);
		}
	}
	const higherLayers = ['editor', 'workbench', 'sessions', 'code'].map(layer => join(sourceRoot, layer) + sep);
	for (const file of productionTypeScriptFiles(join(sourceRoot, 'platform'))) {
		for (const target of localImports(file)) {
			if (higherLayers.some(layer => target.startsWith(layer))) violations.push(`${sourceName(file)} -> ${sourceName(target)}`);
		}
	}
	assert.deepEqual(violations, []);
});

test('Workbench services do not depend on contribution implementations', () => {
	const contributionRoot = join(sourceRoot, 'workbench/contrib');
	// Webview exposes a browser contract because its consumers mount an iframe. Debug and
	// Tasks expose common contracts. Implementation modules remain outside the service layer.
	const contracts = new Set([
		join(contributionRoot, 'debug/common/debug.ts'),
		join(contributionRoot, 'webview/browser/webview.ts'),
		...taskContracts,
	]);
	const violations = productionTypeScriptFiles(join(sourceRoot, 'workbench/services'))
		.flatMap(file => localImports(file)
			.filter(target => target.startsWith(contributionRoot) && !contracts.has(target))
			.map(target => `${sourceName(file)} -> ${sourceName(target)}`));
	assert.deepEqual(violations, []);
});

test('Feature settings use the Preferences data and composition contracts without importing the renderer at runtime', () => {
	const contributions = join(sourceRoot, 'workbench/contrib');
	const preferences = join(contributions, 'preferences/browser');
	const dataContract = join(preferences, 'settingsTreeModels.ts');
	const composition = join(preferences, 'settingsTree.ts');
	const violations: string[] = [];
	for (const file of productionTypeScriptFiles(contributions)) {
		if (file.startsWith(join(contributions, 'preferences') + sep)) continue;
		for (const { target, typeOnly } of localImportEdges(file)) {
			if (typeOnly && target === composition) continue;
			if (target.startsWith(preferences + sep) && target !== dataContract) {
				violations.push(`${sourceName(file)} -> ${sourceName(target)}`);
			}
		}
	}
	assert.deepEqual(violations, []);
	assert.doesNotMatch(readFileSync(dataContract, 'utf8'), /\b(?:HTMLElement|SettingsContentItem|titleDomNode)\b/);
});

test('Terminal and Tasks contracts cannot reach contribution implementations through type imports or re-exports', () => {
	const terminalRoot = join(sourceRoot, 'workbench/services/terminal');
	const contributionRoot = join(sourceRoot, 'workbench/contrib');
	const violations: string[] = [];
	for (const entry of [...productionTypeScriptFiles(terminalRoot), ...taskContracts]) {
		const contracts = new Set(taskContracts.includes(entry) ? taskContracts : []);
		const visited = new Set<string>();
		const visit = (file: string): void => {
			if (visited.has(file)) return;
			visited.add(file);
			for (const target of localImports(file)) {
				if (target.startsWith(contributionRoot) && !contracts.has(target) || entry.includes(`${sep}common${sep}`) && target.includes(`${sep}browser${sep}`)) {
					violations.push(`${sourceName(entry)} via ${sourceName(file)} -> ${sourceName(target)}`);
				} else if (target.startsWith(sourceRoot) && existsSync(target)) {
					visit(target);
				}
			}
		};
		visit(entry);
	}
	assert.deepEqual(violations, []);
});

test('Terminal and Tasks domain service identifiers have one owner', () => {
	const owners = new Map([
		['ITaskService', 'workbench/contrib/tasks/common/taskService.ts'],
		['ITerminalService', 'workbench/contrib/terminal/browser/terminal.ts'],
		['ITerminalProfileService', 'workbench/contrib/terminal/common/terminal.ts'],
		['ITerminalProfileResolverService', 'workbench/contrib/terminal/common/terminal.ts'],
	]);
	const declarations = new Map([...owners.keys()].map(name => [name, {
		identifiers: [] as string[], contracts: [] as string[], reexports: [] as string[],
	}]));
	for (const file of productionTypeScriptFiles(sourceRoot)) {
		const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
		source.forEachChild(node => {
			if (ts.isInterfaceDeclaration(node)) declarations.get(node.name.text)?.contracts.push(sourceName(file));
			if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
				for (const exported of node.exportClause.elements) declarations.get(exported.name.text)?.reexports.push(sourceName(file));
			}
			if (ts.isExportDeclaration(node) && !node.exportClause && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
				const target = resolve(dirname(file), node.moduleSpecifier.text.replace(/\.js$/u, '.ts'));
				for (const [name, owner] of owners) {
					if (target === join(sourceRoot, owner)) declarations.get(name)!.reexports.push(sourceName(file));
				}
			}
			if (!ts.isVariableStatement(node)) return;
			for (const declaration of node.declarationList.declarations) {
				if (ts.isIdentifier(declaration.name)) declarations.get(declaration.name.text)?.identifiers.push(sourceName(file));
			}
		});
	}
	for (const [name, owner] of owners) assert.deepEqual(declarations.get(name), { identifiers: [owner], contracts: [owner], reexports: [] }, name);
});

test('Workbench and editor window entry points are independent of the Agent Window', () => {
	const sessionsRoot = join(sourceRoot, 'sessions');
	const violations = [
		...productionTypeScriptFiles(join(sourceRoot, 'workbench')),
		join(sourceRoot, 'code/common/codeSessionsProfile.ts'),
		...['browser', 'electron-browser'].map(host => join(sourceRoot, 'code', host, 'workbench/workbench.ts')),
	].flatMap(file => localImports(file).filter(target => target.startsWith(`${sessionsRoot}${sep}`)).map(target => `${sourceName(file)} -> ${sourceName(target)}`));
	assert.deepEqual(violations, []);
});

test('Workbench Sessions provider implementations load only through provider modules or the window entry point', () => {
	const root = join(sourceRoot, 'workbench');
	const providers = join(root, 'contrib/sessions/providers') + sep;
	const main = join(root, 'workbench.common.main.ts');
	assert.ok(localImports(main).includes(join(providers, 'agentHost/browser/editorWindowAgentHost.contribution.ts')));
	const violations = productionTypeScriptFiles(root).filter(file => file !== main && !file.startsWith(providers))
		.flatMap(file => localImports(file).filter(target => target.startsWith(providers))
			.map(target => sourceName(file) + ' -> ' + sourceName(target)));
	assert.deepEqual(violations, []);
});

test('Shared Sessions widgets do not pull window registrations into other hosts', () => {
	const browser = join(sourceRoot, 'workbench/contrib/sessions/browser');
	const isEntryPoint = (file: string) => /\.(?:contribution|registration)\.ts$/u.test(file);
	const violations = productionTypeScriptFiles(browser).filter(file => !isEntryPoint(file))
		.flatMap(file => localImports(file).filter(isEntryPoint)
			.map(target => sourceName(file) + ' -> ' + sourceName(target)));
	assert.deepEqual(violations, []);
});

test('Shared Sessions can load without the Changes editor and view', () => {
	const contrib = join(sourceRoot, 'workbench/contrib');
	const violations = productionTypeScriptFiles(join(contrib, 'sessions')).flatMap(file =>
		localImports(file).filter(target => target.startsWith(join(contrib, 'sessionChanges') + sep))
			.map(target => sourceName(file) + ' -> ' + sourceName(target)));
	assert.deepEqual(violations, []);
});

test('Both window hosts use one Workbench Sessions management chain', () => {
	const sessionsServicesRoot = join(sourceRoot, 'sessions/services');
	const contributionRoot = join(sourceRoot, 'workbench/contrib');
	const sessionContribution = join(contributionRoot, 'sessions');
	const publicSessionModules = new Set([
		'browser/customView.ts',
		'browser/sessionsService.ts',
		'common/agentBot.ts',
		'common/agentHostSessionsProvider.ts',
		'common/newChatDraftState.ts',
		'common/sessionsManagement.ts',
		'browser/sessionProviderScope.ts',
	].map(entry => join(sessionContribution, entry)));
	const sessionsViewService = join(sessionContribution, 'browser/sessionsService.ts');
	const sessionNavigation = join(sessionContribution, 'browser/sessionNavigation.ts');
	const closedItemHistory = join(sessionContribution, 'browser/closedItemHistory.ts');
	const appToolsContract = join(sessionsServicesRoot, 'appTools/browser/appTools.ts');
	const taskModels = join(contributionRoot, 'tasks/common/tasks.ts');
	const sessionGroups = join(sessionContribution, 'browser/sessionGroupsService.ts');
	const sessionsListModel = join(sessionContribution, 'browser/sessionsListModelService.ts');
	const registration = join(sessionsServicesRoot, 'sessions/browser/sessionsServices.registration.ts');
	const sessionDrafts = join(sessionContribution, 'browser/sessionDraftsService.ts');
	const registrationModules = new Set([
		sessionGroups, sessionsListModel, sessionDrafts,
		join(sessionContribution, 'common/sessionConfig.ts'),
		join(sessionContribution, 'browser/sessionPorts/sessionPortsService.ts'),
		join(sessionContribution, 'browser/sessionHostService.ts'),
		join(sessionContribution, 'browser/sessionsCoreServices.registration.ts'),
		join(sessionContribution, 'browser/chatView/chatHistoryModel.ts'),
		join(contributionRoot, 'chat/browser/agentSessions/agentSessionsService.ts'),
	]);
	const violations = productionTypeScriptFiles(sessionsServicesRoot).flatMap(file => localImportEdges(file)
		.filter(({ target, typeOnly }) => target.startsWith(contributionRoot)
			&& !publicSessionModules.has(target)
			&& !(file === registration && registrationModules.has(target))
			// App Tools shares data types without loading either contribution.
			&& !(file === appToolsContract && typeOnly && (target === taskModels || target === sessionGroups || target === sessionsListModel)))
		.map(({ target }) => `${sourceName(file)} -> ${sourceName(target)}`));
	const editorRegistration = join(sessionContribution, 'browser/editorWindow/editorWindowSessions.contribution.ts');
	assert.ok(localImports(editorRegistration).includes(sessionDrafts));
	assert.ok(localImports(registration).includes(sessionDrafts));
	assert.ok(localImports(join(sourceRoot, 'workbench/workbench.common.main.ts')).includes(editorRegistration));
	assert.ok(localImports(sessionsViewService).includes(sessionNavigation));
	assert.ok(localImports(sessionsViewService).includes(closedItemHistory));
	assert.equal(existsSync(join(sourceRoot, 'workbench/services/sessions/common/session.ts')), true);
	assert.equal(existsSync(join(sessionsServicesRoot, 'sessions/common/session.ts')), false);
	for (const entry of ['browser/sessionsService.ts', 'common/sessionsManagement.ts', 'browser/sessionsManagementService.ts', 'browser/sessionsProvidersService.ts', 'browser/sessionsRecentWorkspacesService.ts']) {
		assert.equal(existsSync(join(sessionContribution, entry)), true, entry);
		assert.equal(existsSync(join(sessionsServicesRoot, 'sessions', entry)), false, entry);
	}
	assert.equal(existsSync(join(sourceRoot, 'workbench/services/sessions/common/sessionService.ts')), false);
	assert.equal(existsSync(join(sourceRoot, 'workbench/browser/defaultWorkbenchSession.ts')), false);
	assert.equal(existsSync(join(sourceRoot, 'workbench/browser/defaultWorkbenchProfile.ts')), false);
	assert.equal(existsSync(join(sourceRoot, 'workbench/browser/workbenchProfile.ts')), false);
	assert.deepEqual(violations, []);
});

test('Frontend common service contracts do not import browser implementations', () => {
	const workbenchRoot = join(sourceRoot, 'workbench');
	const sessionsRoot = join(sourceRoot, 'sessions');
	const platformRoot = join(sourceRoot, 'platform');
	const candidates = [
		...productionTypeScriptFiles(join(sessionsRoot, 'services')),
		...productionTypeScriptFiles(join(workbenchRoot, 'services')),
	].filter(file => /services[/\\][^/\\]+[/\\]common[/\\]/u.test(file));
	candidates.push(join(workbenchRoot, 'contrib/debug/common/debug.ts'));
	candidates.push(...productionTypeScriptFiles(join(workbenchRoot, 'contrib/sessions/common')));
	candidates.push(...taskContracts);
	const violations = candidates.flatMap(file => localImports(file).filter(target => (target.startsWith(sessionsRoot) || target.startsWith(workbenchRoot) || target.startsWith(platformRoot)) && target.includes(`${sep}browser${sep}`)).map(target => `${sourceName(file)} -> ${sourceName(target)}`));
	assert.deepEqual(violations, []);
});

test('Workbench contributions consume frontend services rather than Host aggregates or wire DTOs', () => {
	const violations: string[] = [];
	for (const file of productionTypeScriptFiles(join(sourceRoot, 'workbench/contrib'))) {
		const source = readFileSync(file, 'utf8');
		if (/rendererHost|platform\/renderer\/common\/rendererHost|generated\/app-server\/types/u.test(source)) violations.push(sourceName(file));
	}
	assert.deepEqual(violations, []);
});

test('Frontend common service contracts own their domain types', () => {
	const candidates = [
		...productionTypeScriptFiles(join(sourceRoot, 'workbench/contrib/sessions/common')),
		...productionTypeScriptFiles(join(sourceRoot, 'sessions/services')).filter(file => /services[/\\][^/\\]+[/\\]common[/\\]/u.test(file)),
		...productionTypeScriptFiles(join(sourceRoot, 'workbench/services')).filter(file => /services[/\\][^/\\]+[/\\]common[/\\]/u.test(file)),
		...productionTypeScriptFiles(join(sourceRoot, 'platform')).filter(file => /common[/\\][^/\\]*Service\.ts$/u.test(file)),
		join(sourceRoot, 'workbench/contrib/debug/common/debug.ts'),
		...taskContracts,
	];
	const violations = candidates.filter(file => /generated\/app-server\/types/u.test(readFileSync(file, 'utf8'))).map(sourceName);
	assert.deepEqual(violations, []);
});

test('Configuration service and host transport contracts remain separate', () => {
	const commonRoot = join(sourceRoot, 'platform/configuration/common');
	const service = readFileSync(join(commonRoot, 'configuration.ts'), 'utf8');
	const implementation = readFileSync(join(commonRoot, 'configurationService.ts'), 'utf8');
	const models = readFileSync(join(commonRoot, 'configurationModels.ts'), 'utf8');
	assert.doesNotMatch(service, /JsonValue|CHANNEL|IConfigurationApi|IConfigurationDocument/u);
	assert.match(implementation, /@IFileService/u);
	assert.match(implementation, /new UserSettings/u);
	assert.doesNotMatch(implementation + models, /configurationIpc|configurationResourceService|IConfigurationApi/u);
});

test('Layer boundary scanning distinguishes erased type references from runtime imports', () => {
	const cases: [string, boolean][] = [
		['import type { Task } from "./tasks.js";', true],
		['import { type Task } from "./tasks.js";', true],
		['export type { Task } from "./tasks.js";', true],
		['export { type Task } from "./tasks.js";', true],
		['type Task = import("./tasks.js").Task;', true],
		['type Tasks = typeof import("./tasks.js");', true],
		['import { runTask } from "./tasks.js";', false],
		['import { runTask, type Task } from "./tasks.js";', false],
		['import Tasks, { type Task } from "./tasks.js";', false],
		['import "./tasks.js";', false],
		['export { runTask } from "./tasks.js";', false],
		['export * from "./tasks.js";', false],
		['void import("./tasks.js");', false],
	];
	assert.deepEqual(localImportEdges(join(sourceRoot, 'entry.ts'), 'void import("./tasks.js");', true), []);
	for (const [source, typeOnly] of cases) {
		assert.deepEqual(localImportEdges(join(sourceRoot, 'entry.ts'), source), [
			{ target: join(sourceRoot, 'tasks.ts'), typeOnly },
		], source);
	}
});

function productionTypeScriptFiles(directory: string): string[] {
	return collectFiles(directory).filter(file => file.endsWith('.ts') && !file.includes(`${sep}test${sep}`));
}

function collectFiles(directory: string): string[] {
	const result: string[] = [];
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) result.push(...collectFiles(path));
		else result.push(path);
	}
	return result;
}

function localImports(file: string): string[] {
	return localImportEdges(file).map(({ target }) => target);
}

function localImportEdges(file: string, source = readFileSync(file, 'utf8'), staticOnly = false): { target: string; typeOnly: boolean; }[] {
	const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
	const targets: { target: string; typeOnly: boolean; }[] = [];
	const visit = (node: ts.Node): void => {
		const module = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
			: ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal
				: !staticOnly && ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
		if (module && ts.isStringLiteral(module) && module.text.startsWith('.')) {
			let typeOnly = ts.isImportTypeNode(node);
			if (ts.isImportDeclaration(node) && node.importClause) {
				const clause = node.importClause;
				typeOnly = clause.isTypeOnly || !clause.name && !!clause.namedBindings
					&& ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.length > 0
					&& clause.namedBindings.elements.every(element => element.isTypeOnly);
			} else if (ts.isExportDeclaration(node)) {
				typeOnly = node.isTypeOnly || !!node.exportClause && ts.isNamedExports(node.exportClause)
					&& node.exportClause.elements.length > 0 && node.exportClause.elements.every(element => element.isTypeOnly);
			}
			targets.push({ target: resolve(dirname(file), module.text.replace(/\.js$/u, '.ts')), typeOnly });
		}
		ts.forEachChild(node, visit);
	};
	visit(sourceFile);
	return targets;
}

function sourceName(file: string): string {
	return relative(sourceRoot, file).replaceAll('\\', '/');
}


test('Chat can restore artifacts and select design systems without loading the canvas engine', () => {
	const root = join(sourceRoot, 'sessions/contrib');
	const implementations = ['canvas', 'canvasEditor', 'designSystem/browser'].map(name => join(root, name) + sep);
	const seen = new Set<string>();
	const stack: string[] = [];
	const visit = (file: string): void => {
		if (seen.has(file)) return;
		seen.add(file);
		stack.push(file);
		if (implementations.some(path => file.startsWith(path))) assert.fail(stack.map(sourceName).join(' -> '));
		for (const { target, typeOnly } of localImportEdges(file, undefined, true)) {
			if (!typeOnly && target.endsWith('.ts') && existsSync(target)) visit(target);
		}
		stack.pop();
	};
	for (const entry of ['ashChatModel', 'designSystemComposer']) visit(join(root, 'chat/browser', entry + '.ts'));
});

test('The Artifacts and canvas layers have no static runtime import cycles', () => {
	const roots = ['artifact', 'canvas', 'canvasEditor', 'designSystem', 'design', 'motion', 'slides', 'whiteboard', 'docs', 'sheets', 'data'].map(name => join(sourceRoot, 'sessions/contrib', name));
	const files = new Set(roots.flatMap(root => {
		const sources = productionTypeScriptFiles(root);
		assert.ok(sources.length, sourceName(root));
		return sources;
	}));
	const visited = new Set<string>();
	const stack: string[] = [];
	const visit = (file: string): void => {
		const index = stack.indexOf(file);
		if (index !== -1) assert.fail([...stack.slice(index), file].map(sourceName).join(' -> '));
		if (visited.has(file)) return;
		visited.add(file);
		stack.push(file);
		for (const { target, typeOnly } of localImportEdges(file, undefined, true)) {
			if (!typeOnly && files.has(target)) visit(target);
		}
		stack.pop();
	};
	for (const file of files) visit(file);
});

test('Only the canvas engine reads packed board and path storage', () => {
	const root = join(sourceRoot, 'sessions/contrib');
	const privateFiles = new Set(['canvasNativeBoard', 'canvasPathBuffer'].map(name => join(root, 'canvas/common/model', name + '.ts')));
	const violations: string[] = [];
	for (const consumer of ['canvasEditor', 'designSystem', 'design', 'slides', 'whiteboard', 'motion']) {
		for (const file of productionTypeScriptFiles(join(root, consumer))) {
			for (const target of localImports(file)) {
				if (privateFiles.has(target)) violations.push(sourceName(file) + ' -> ' + sourceName(target));
			}
		}
	}
	assert.deepEqual(violations, []);
});

test('Canvas documents and renderers do not depend on their consumers', () => {
	const root = join(sourceRoot, 'sessions/contrib/canvas');
	const artifact = join(sourceRoot, 'sessions/contrib/artifact');
	const rendering = join(root, 'browser/rendering');
	const svg = join(rendering, 'svg') + sep;
	// The live engine and visible-scene queries work without an SVG or Path2D host.
	const fallbackHosts = new Set(['live/canvasBoard.ts', 'still/canvasStillView.ts'].map(file => join(rendering, file)));
	const violations: string[] = [];
	for (const file of productionTypeScriptFiles(root)) {
		for (const target of localImports(file)) {
			if (target.startsWith(join(sourceRoot, 'sessions') + sep) && !target.startsWith(root + sep) && !target.startsWith(artifact + sep)
				|| file.startsWith(rendering + sep) && target.startsWith(join(root, 'browser') + sep) && !target.startsWith(rendering + sep)
				|| file.startsWith(rendering + sep) && target.startsWith(svg) && !file.startsWith(svg) && !fallbackHosts.has(file)) {
				violations.push(sourceName(file) + ' -> ' + sourceName(target));
			}
		}
	}
	assert.deepEqual(violations, []);
});

test('The canvas editor keeps document code independent from the page', () => {
	const canvasRoot = join(sourceRoot, 'sessions/contrib/canvas');
	const editorRoot = join(sourceRoot, 'sessions/contrib/canvasEditor');
	const menu = join(sourceRoot, 'sessions/contrib/artifact/browser/artifactContextMenu.ts');
	const surface = join(sourceRoot, 'sessions/contrib/artifact/browser/artifactSurface.css');
	const common = [canvasRoot, editorRoot, join(sourceRoot, 'sessions/contrib/designSystem')].flatMap(root => productionTypeScriptFiles(join(root, 'common')));
	const violations: string[] = [];
	for (const file of common) {
		for (const target of localImports(file)) {
			if (target.includes(`${sep}browser${sep}`) || target.startsWith(join(sourceRoot, 'workbench')) || target.startsWith(join(sourceRoot, 'editor'))) {
				violations.push(`${sourceName(file)} -> ${sourceName(target)}`);
			}
		}
	}
	const widget = join(editorRoot, 'browser/widget/canvasEditorWidget.ts');
	for (const target of localImports(widget)) {
		if (target.startsWith(join(sourceRoot, 'sessions')) && !target.startsWith(`${editorRoot}${sep}`) && !target.startsWith(canvasRoot + sep) && target !== menu && target !== surface) {
			violations.push(`${sourceName(widget)} -> ${sourceName(target)}`);
		}
	}

	// Like NotebookEditorWidget, the widget consumes the registry. Neither loads a workspace or the registration entry.
	const browser = join(editorRoot, 'browser');
	const registry = join(browser, 'canvasEditorBrowser.ts');
	const sharedBrowserFiles = [
		...productionTypeScriptFiles(join(browser, 'widget')),
		...productionTypeScriptFiles(join(browser, 'controller')).filter(file => file.endsWith('Controller.ts')),
		registry,
	];
	for (const file of sharedBrowserFiles) {
		for (const { target, typeOnly } of localImportEdges(file)) {
			if (target === join(browser, 'canvasWorkspace.ts') || target.endsWith('.contribution.ts')
				|| (file !== widget && !typeOnly && target === registry)
				|| (file === registry && !typeOnly && target.startsWith(browser + sep) && target !== join(browser, 'canvasEditorActions.ts'))) {
				violations.push(`${sourceName(file)} -> ${sourceName(target)}`);
			}
		}
	}
	assert.deepEqual(violations, []);
});

test('Canvas geometry and pointer capture do not depend on editor features or Sessions composition', () => {
	const root = join(sourceRoot, 'sessions/contrib/canvas');
	const geometry = join(root, 'common/canvasGeometry.ts');
	const runtime = join(root, 'common/engine/canvasRuntime.ts');
	const violations: string[] = [];
	const monitor = join(sourceRoot, 'base/browser/globalPointerMoveMonitor.ts');
	assert.ok(localImports(join(sourceRoot, 'sessions/contrib/canvasEditor/browser/controller/canvasEditorInputController.ts')).includes(monitor));
	for (const file of [geometry, runtime, monitor]) {
		for (const target of localImports(file)) {
			if (target.startsWith(join(sourceRoot, 'sessions') + sep) && !(file === geometry && target === runtime)) {
				violations.push(`${sourceName(file)} -> ${sourceName(target)}`);
			}
		}
	}
	assert.deepEqual(violations, []);
});


test('Library hosts independently registered sections and Assets owns the editor picker', () => {
	const contributions = join(sourceRoot, 'sessions/contrib');
	const registry = join(contributions, 'library/browser/library.ts');
	const libraryApi = new Set([registry, join(contributions, 'library/browser/libraryActions.ts'), join(contributions, 'library/browser/libraryWidgets.ts')]);
	const violations: string[] = [];
	for (const name of ['library', 'assets']) {
		const root = join(contributions, name);
		for (const file of productionTypeScriptFiles(root)) {
			for (const target of localImports(file)) {
				if (name === 'assets' && libraryApi.has(target)) continue;
				if (target.startsWith(contributions + sep) && !target.startsWith(root + sep)) {
					violations.push(sourceName(file) + ' -> ' + sourceName(target));
				}
			}
		}
	}
	assert.deepEqual(violations, []);

	assert.ok(localImports(join(contributions, 'library/browser/libraryView.ts')).includes(registry));
	for (const [owner, widget] of [['artifact', 'artifactsWidget'], ['chat', 'chatsWidget'], ['assets', 'assetsWidget']]) {
		const browser = join(contributions, owner, 'browser');
		const imports = localImports(join(browser, owner + '.contribution.ts'));
		assert.ok(imports.includes(registry) && imports.includes(join(browser, widget + '.ts')), owner + ' contributes its own library section widget');
	}
	const libraryWidget = join(contributions, 'assets/browser/assetsWidget.ts');
	const pickerWidget = join(contributions, 'assets/browser/assetPickerWidget.ts');
	const artifactAssets = localImports(join(contributions, 'artifact/browser/artifactAssets.ts'));
	assert.ok(artifactAssets.includes(pickerWidget));
	assert.ok(!artifactAssets.includes(libraryWidget));
	assert.ok(!localImports(pickerWidget).includes(libraryWidget));
});

test('The Artifacts catalog, documents, spreadsheets and dashboards are independent of the canvas', () => {
	const contributions = join(sourceRoot, 'sessions/contrib');
	const canvas = ['canvas', 'canvasEditor'].map(name => join(contributions, name) + sep);
	const violations: string[] = [];
	for (const name of ['artifact', 'docs', 'sheets', 'data']) {
		for (const file of productionTypeScriptFiles(join(contributions, name))) {
			for (const target of localImports(file)) {
				if (canvas.some(root => target.startsWith(root))) violations.push(sourceName(file) + ' -> ' + sourceName(target));
			}
		}
	}
	assert.deepEqual(violations, []);
});

test('Canvas editing does not import Share', () => {
	const files = ['canvas', 'canvasEditor'].flatMap(name => productionTypeScriptFiles(join(sourceRoot, 'sessions/contrib', name)));
	const violations = files.flatMap(file => localImports(file)
		.map(sourceName)
		.filter(target => /^(sessions\/contrib\/share|platform\/share|workbench\/contrib\/share)\//u.test(target))
		.map(target => sourceName(file) + ' -> ' + target));
	assert.deepEqual(violations, []);
});

test('Workbench Share is available in both windows without loading a provider or a publishing protocol', () => {
	const root = join(sourceRoot, 'workbench/contrib/share');
	for (const entry of ['workbench/workbench.common.main.ts', 'sessions/sessions.common.main.ts']) {
		assert.ok(localImports(join(sourceRoot, entry)).includes(join(root, 'browser/share.contribution.ts')), entry);
	}
	const violations = productionTypeScriptFiles(root).flatMap(file => localImports(file)
		.map(sourceName)
		.filter(target => /^(sessions\/|platform\/(share|cloud)\/|workbench\/contrib\/(?!share\/))/u.test(target))
		.map(target => sourceName(file) + ' -> ' + target));
	assert.deepEqual(violations, []);
});

test('Share and Ash Cloud load independently of each other and their content sources', () => {
	const entry = localImports(join(sourceRoot, 'sessions/sessions.common.main.ts'));
	const violations: string[] = [];
	for (const name of ['share', 'cloud']) {
		const root = join(sourceRoot, 'sessions/contrib', name);
		assert.ok(entry.includes(join(root, 'browser', `${name}.contribution.ts`)), `Missing ${name} entry point`);
		for (const file of productionTypeScriptFiles(root)) {
			for (const target of localImports(file).map(sourceName)) {
				if (target.startsWith('sessions/contrib/') && !target.startsWith(`sessions/contrib/${name}/`)) {
					violations.push(sourceName(file) + ' -> ' + target);
				}
			}
		}
	}
	assert.deepEqual(violations, []);
});

test('Share Worker uses the platform protocol without loading the window', () => {
	const worker = join(desktopRoot, 'services/share/worker.ts');
	const imports = localImports(worker);
	assert.ok(imports.includes(join(sourceRoot, 'platform/share/common/shareProtocol.ts')));
	const shared = ['base', 'platform'].map(layer => join(sourceRoot, layer) + sep);
	const violations = productionTypeScriptFiles(dirname(worker))
		.filter(file => !file.endsWith('.test.ts'))
		.flatMap(file => localImports(file)
			.filter(target => target.startsWith(sourceRoot + sep) && !shared.some(root => target.startsWith(root)))
			.map(target => `${sourceName(file)} -> ${sourceName(target)}`));
	assert.deepEqual(violations, []);
});

test("Artifacts host consumes mode contracts and modes do not import each other's implementations", () => {
	const contributions = join(sourceRoot, 'sessions/contrib');
	const shared = ['share', 'artifact', 'canvas', 'canvasEditor'].map(name => join(contributions, name));
	const modes = ['docs', 'design', 'whiteboard', 'slides', 'sheets', 'data', 'motion'];
	const roots = modes.map(mode => join(contributions, mode));
	const violations: string[] = [];
	for (const file of productionTypeScriptFiles(join(contributions, 'appTools'))) {
		for (const target of localImports(file)) {
			if ([...roots, ...shared].some(root => target.startsWith(root + sep))) violations.push(sourceName(file) + ' -> ' + sourceName(target));
		}
	}
	for (const root of shared) {
		const forbidden = [...roots, ...shared.slice(shared.indexOf(root) + 1)];
		for (const file of productionTypeScriptFiles(root)) {
			for (const target of localImports(file)) {
				if (forbidden.some(other => target.startsWith(other + sep))) violations.push(sourceName(file) + ' -> ' + sourceName(target));
			}
		}
	}
	for (const modeRoot of roots) {
		for (const file of productionTypeScriptFiles(modeRoot)) {
			for (const target of localImports(file)) {
				if (roots.some(other => other !== modeRoot && target.startsWith(other + sep))) violations.push(sourceName(file) + ' -> ' + sourceName(target));
			}
		}
	}
	assert.deepEqual(violations, []);
});

test('Sessions core and services stay independent of contributions and only providers import provider implementations', () => {
	const unexpected: string[] = [];
	for (const file of productionTypeScriptFiles(join(sourceRoot, 'sessions'))) {
		const name = sourceName(file);
		if (/^sessions\/sessions\.(?:common|desktop|web)\.main(?:\.internal)?\.ts$/u.test(name) || name.startsWith('sessions/contrib/providers/')) continue;
		const core = !name.startsWith('sessions/contrib/');
		const service = name.startsWith('sessions/services/');
		for (const target of localImports(file).map(sourceName)) {
			const provider = target.startsWith('sessions/contrib/providers/') || target.startsWith('workbench/contrib/sessions/providers/');
			if (provider || (core && target.startsWith('sessions/contrib/')) || (service && target.startsWith('workbench/browser/'))) {
				unexpected.push(`${name} -> ${target}`);
			}
		}
	}
	assert.deepEqual(unexpected, []);
});
