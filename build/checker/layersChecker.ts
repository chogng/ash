import { builtinModules } from 'node:module';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { readBuiltinFormatPackage } from '../builtin/extensionManifest.ts';

const repositoryRoot = resolve(import.meta.dirname, '../..');
const environments = new Set(['common', 'browser', 'worker', 'node', 'electron-browser', 'electron-main', 'electron-utility']);
const webEnvironments = new Set(['common', 'browser', 'worker', 'electron-browser']);
const nodeModules = new Set(builtinModules.map(name => name.replace(/^node:/u, '')));
const hostGlobals = new Set(['process', 'Buffer', 'require', 'module', 'exports', '__filename', '__dirname', 'setImmediate', 'clearImmediate', 'global', 'NodeJS', 'Electron']);
// These are separately compiled sandbox scripts; ordinary renderer code uses their bridges.
const preloads = new Set([
	'base/parts/sandbox/electron-browser/preload.cts',
	'platform/browserView/electron-browser/preload-browserView.ts',
]);

interface ILayerViolation {
	readonly fileName: string;
	readonly line: number;
	readonly character: number;
	readonly message: string;
}

function environmentFor(path: string): string {
	if (path.endsWith('WorkerMain.ts') || path.includes('.worker.')) return 'worker';
	const environment = path.split('/').find(part => environments.has(part));
	if (environment) return environment;
	if (path.includes('.desktop.main')) return 'electron-browser';
	return path === 'nls.ts' ? 'common' : 'browser';
}

function importedModule(node: ts.Node): ts.StringLiteralLike | undefined {
	if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) return node.moduleSpecifier;
	if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && node.moduleReference.expression && ts.isStringLiteralLike(node.moduleReference.expression)) return node.moduleReference.expression;
	if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) return node.argument.literal;
	if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
		const argument = node.arguments[0];
		if (argument && ts.isStringLiteralLike(argument)) return argument;
	}
	return undefined;
}

function typeOnly(node: ts.Node): boolean {
	return ts.isImportTypeNode(node)
		|| ts.isImportDeclaration(node) && !!node.importClause?.isTypeOnly
		|| ts.isExportDeclaration(node) && node.isTypeOnly;
}

function importsTypes(node: ts.Node): boolean {
	const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : ts.isExportDeclaration(node) ? node.exportClause : undefined;
	return typeOnly(node) || !!bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) && bindings.elements.some(element => element.isTypeOnly);
}

/** Checks module boundaries and native IPC references, including aliases and inferred receivers. */
export function checkLayers(tsconfigPath: string, sourceRoot: string): readonly ILayerViolation[] {
	const config = ts.getParsedCommandLineOfConfigFile(tsconfigPath, { noEmit: true }, {
		...ts.sys,
		onUnRecoverableConfigFileDiagnostic: diagnostic => { throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')); },
	});
	if (!config || config.errors.length) throw new Error(config?.errors.map(error => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('\n') ?? `Cannot read ${tsconfigPath}`);
	const files = ts.sys.readDirectory(sourceRoot, ['.ts', '.tsx', '.cts', '.mts'], ['**/test/**', '**/fixtures/**'], ['**/*']).sort();
	if (files.length === 0) throw new Error(`No production TypeScript sources in ${sourceRoot}`);
	const extensionsRoot = resolve(sourceRoot, '../../extensions');
	const formatPackages = ts.sys.getDirectories(extensionsRoot).flatMap(name => {
		const root = resolve(extensionsRoot, name);
		const manifest = ts.sys.readFile(resolve(root, 'package.json'));
		const pkg = manifest && readBuiltinFormatPackage(root, JSON.parse(manifest));
		return pkg ? [pkg] : [];
	});
	// Include workers reached by URL and modules with no current consumers.
	const formatFiles = formatPackages.flatMap(pkg => ts.sys.readDirectory(pkg.root, ['.ts', '.tsx'], ['**/test/**', '**/fixtures/**'], ['common/**/*', 'browser/**/*']));
	const sdkRoot = resolve(sourceRoot, '../../sdk/builtin-editor');
	const sdkFiles = ts.sys.readDirectory(sdkRoot, ['.ts'], undefined, ['**/*']);
	const host = ts.createCompilerHost(config.options);
	const key = (path: string): string => host.getCanonicalFileName(resolve(path));
	const importers = new Map<string, Set<string>>();
	const targets = new Map<ts.Node, string>();
	// Capture the compiler's resolution results once. Re-resolving imports through
	// the type checker would force semantic work in unrelated source files.
	const cache = ts.createModuleResolutionCache(repositoryRoot, host.getCanonicalFileName, config.options);
	host.resolveModuleNameLiterals = (literals, containingFile, redirectedReference, options, containingSourceFile) => literals.map(literal => {
		const result = ts.resolveModuleName(literal.text, containingFile, options, host, cache, redirectedReference, ts.getModeForUsageLocation(containingSourceFile, literal, options));
		if (result.resolvedModule) {
			targets.set(literal, result.resolvedModule.resolvedFileName);
			const target = key(result.resolvedModule.resolvedFileName);
			let parents = importers.get(target);
			if (!parents) importers.set(target, parents = new Set());
			parents.add(key(containingFile));
		}
		return result;
	});
	const program = ts.createProgram([...files, ...formatFiles, ...sdkFiles], config.options, host);
	const checker = program.getTypeChecker();
	const contractPath = resolve(sourceRoot, 'platform/ipc/common/mainProcessService.ts');
	const contract = program.getSourceFile(contractPath);
	const moduleSymbol = contract && checker.getSymbolAtLocation(contract);
	const nativeIPC = moduleSymbol && checker.getExportsOfModule(moduleSymbol).find(symbol => symbol.name === 'IMainProcessService');
	if (!nativeIPC) throw new Error(`Missing IMainProcessService contract: ${contractPath}`);
	const nativeNames = new Set([nativeIPC.name]);
	const globals = new Set<string>();
	const aliases: { name: ts.Identifier | ts.StringLiteral; source: ts.SourceFile; }[] = [];
	// Only import/export aliases can rename the contract symbol. Collect their
	// spellings before visiting consumers, including names used through namespaces.
	for (const source of program.getSourceFiles()) {
		if (!ts.isExternalModule(source)) globals.add(key(source.fileName));
		function collectAliases(node: ts.Node): void {
			if (ts.isModuleDeclaration(node) && (node.flags & ts.NodeFlags.GlobalAugmentation || ts.isStringLiteral(node.name)) || ts.isNamespaceExportDeclaration(node)) globals.add(key(source.fileName));
			if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node) || ts.isImportClause(node) || ts.isImportEqualsDeclaration(node)) {
				if (node.name) aliases.push({ name: node.name, source });
			}
			ts.forEachChild(node, collectAliases);
		}
		collectAliases(source);
	}
	// Service handles can only be inferred through the contract's import closure.
	// Ambient/UMD declarations and module augmentations can expose them globally,
	// so those cases retain the complete receiver scan.
	const reachable = new Set(nativeIPC.declarations?.map(declaration => key(declaration.getSourceFile().fileName)));
	for (const source of reachable) for (const parent of importers.get(source) ?? []) reachable.add(parent);
	const ambient = [...reachable].some(source => globals.has(source));
	for (const { name, source } of aliases) {
		if (!ambient && !reachable.has(key(source.fileName))) continue;
		const symbol = checker.getSymbolAtLocation(name);
		if (symbol && (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol) === nativeIPC) nativeNames.add(name.text);
	}
	const nativeTypes = new Map<ts.Type, boolean>();
	const violations: ILayerViolation[] = [];
	const formatRoots = formatPackages.map(pkg => key(pkg.root) + sep);
	const commonRoots = formatPackages.map(pkg => key(resolve(pkg.root, 'common')) + sep);
	const typeEntries = new Set(formatPackages.map(pkg => key(pkg.typeEntry)));
	const browserEntries = new Set(formatPackages.flatMap(pkg => pkg.browserEntries.map(key)));
	const sdkPrefix = key(sdkRoot) + sep;

	function report(node: ts.Node, message: string): void {
		const source = node.getSourceFile();
		const position = source.getLineAndCharacterOfPosition(node.getStart(source));
		violations.push({ fileName: source.fileName, line: position.line + 1, character: position.character + 1, message });
	}

	// Check each public module even when no editor currently imports it.
	for (const entry of browserEntries) {
		const source = program.getSourceFile(entry);
		const runtime = source && checker.getSymbolAtLocation(source);
		if (!runtime) throw new Error('Missing built-in format module: ' + entry);
		for (const symbol of checker.getExportsOfModule(runtime)) {
			const declaration = symbol.declarations?.[0];
			if (!declaration) continue;
			const value = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
			const typeExport = ts.isExportSpecifier(declaration) && (declaration.isTypeOnly || declaration.parent.parent.isTypeOnly);
			if (typeExport || !(value.flags & ts.SymbolFlags.Value)) {
				report(declaration, 'Format entries must export runtime values only. Expose types through common/api.');
			}
		}
	}

	// Resolve worker URLs in both directions, including direct references from editors.
	const moduleReference = (node: ts.Node, source: ts.SourceFile): ts.StringLiteralLike | undefined => {
		if (!ts.isNewExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== 'URL'
			|| node.arguments?.[1]?.getText(source) !== 'import.meta.url') return importedModule(node);
		const url = node.arguments[0];
		if (!ts.isStringLiteralLike(url)) return undefined;
		const target = ts.resolveModuleName(url.text, source.fileName, config.options, host, cache).resolvedModule;
		if (target) targets.set(url, target.resolvedFileName);
		return url;
	};

	// Follow type references, SDK re-exports and lazy imports. Report the edge that
	// crosses into the editor, even if several shared modules lead to that edge.
	const formatDependencies = new Set(formatFiles.map(key));
	for (const file of formatDependencies) {
		const source = program.getSourceFile(file);
		if (!source || program.isSourceFileFromExternalLibrary(source)) continue;
		const common = commonRoots.find(prefix => file.startsWith(prefix));
		if (common) {
			for (const statement of source.statements) {
				if (!ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement) && !typeOnly(statement)) {
					report(statement, 'Common format modules can only declare, import or export types.');
				}
			}
		}
		const visitDependency = (node: ts.Node): void => {
			const specifier = moduleReference(node, source);
			const target = specifier && targets.get(specifier);
			if (target && specifier) {
				const path = relative(sourceRoot, target).replaceAll('\\', '/');
				if (/^(editor|sessions|workbench)\//u.test(path)) {
					report(specifier, 'Built-in formats cannot depend on editor implementations: ' + path + '.');
				} else if (common && !key(target).startsWith(common) && !key(target).startsWith(sdkPrefix)) {
					report(specifier, 'Common format types may only reference other common types and the built-in editor SDK.');
				} else {
					formatDependencies.add(key(target));
				}
			}
			ts.forEachChild(node, visitDependency);
		};
		visitDependency(source);
	}

	function isNativeType(type: ts.Type): boolean {
		const cached = nativeTypes.get(type);
		if (cached !== undefined) return cached;
		// Break recursive interface/type-argument cycles before following their dependencies.
		nativeTypes.set(type, false);
		let result = type.getSymbol() === nativeIPC || type.aliasSymbol === nativeIPC;
		if (!result && type.isUnionOrIntersection()) result = type.types.some(isNativeType);
		if (!result && type.aliasTypeArguments) result = type.aliasTypeArguments.some(isNativeType);
		if (!result && (type.flags & ts.TypeFlags.Object)) {
			const object = type as ts.ObjectType;
			if (object.objectFlags & ts.ObjectFlags.Reference) result = checker.getTypeArguments(object as ts.TypeReference).some(isNativeType);
			if (!result && object.objectFlags & (ts.ObjectFlags.Class | ts.ObjectFlags.Interface)) result = checker.getBaseTypes(object as ts.InterfaceType).some(isNativeType);
		}
		nativeTypes.set(type, result);
		return result;
	}

	for (const source of program.getSourceFiles()) {
		const path = relative(sourceRoot, source.fileName).replaceAll('\\', '/');
		const sdk = key(source.fileName).startsWith(sdkPrefix);
		if (!sdk && (isAbsolute(path) || path === '..' || path.startsWith('../') || path.split('/').some(part => part === 'test' || part === 'fixtures'))) continue;
		const environment = environmentFor(path);
		const restrictNativeIPC = ['common', 'browser', 'worker'].includes(environment) && source !== contract;
		const restrictHostGlobals = webEnvironments.has(environment) && !preloads.has(path);
		const checkReceivers = restrictNativeIPC && (ambient || reachable.has(key(source.fileName)));
		function visit(node: ts.Node): void {
			const specifier = moduleReference(node, source);
			if (specifier) {
				const name = specifier.text;
				const target = targets.get(specifier);
				const targetPath = target && relative(sourceRoot, target).replaceAll('\\', '/');
				const resolved = target && key(target);
				if (resolved && formatRoots.some(prefix => resolved.startsWith(prefix))) {
					if (sdk) {
						report(specifier, 'The built-in editor SDK cannot depend on built-in formats.');
					} else if (typeEntries.has(resolved)) {
						if (!typeOnly(node)) report(specifier, 'Use import type or export type for the common format API.');
					} else if (!browserEntries.has(resolved) || ts.isNewExpression(node)) {
						report(specifier, 'Use common/api for types and browser/<format>/api for runtime code.');
					} else if (environment !== 'browser' && environment !== 'electron-browser' || importsTypes(node)) {
						report(specifier, 'Format entries are for browser runtime code. Import types from common/api.');
					}
				}
				if (webEnvironments.has(environment)) {
					if (name.startsWith('node:') || nodeModules.has(name) || (name === 'electron' || name.startsWith('electron/')) && !preloads.has(path)) {
						report(specifier, `Module '${name}' is unavailable in the ${environment} layer.`);
					}
					if (targetPath && !isAbsolute(targetPath) && !targetPath.startsWith('../') && ['node', 'electron-main', 'electron-utility'].includes(environmentFor(targetPath))) {
						report(specifier, `Host module '${name}' is unavailable in the ${environment} layer.`);
					}
				}
			}
			if (ts.isIdentifier(node) && (restrictNativeIPC && nativeNames.has(node.text) || restrictHostGlobals && hostGlobals.has(node.text))) {
				let symbol = checker.getSymbolAtLocation(node);
				if (symbol?.flags && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
				if (restrictNativeIPC && symbol === nativeIPC) report(node, `IMainProcessService is only available to Electron host adapters, not ${environment} code.`);
				// Dependencies can bring Node globals into an otherwise isolated browser compilation.
				// Resolve their origin so a same-named local variable or property remains legal.
				if (restrictHostGlobals && hostGlobals.has(node.text) && symbol?.declarations?.some(declaration => /\/node_modules\/(?:@types\/node|electron)\//u.test(declaration.getSourceFile().fileName.replaceAll('\\', '/')))) {
					report(node, `Host global '${node.text}' is unavailable in the ${environment} layer.`);
				}
			} else if (checkReceivers && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && isNativeType(checker.getTypeAtLocation(node.expression))) {
				report(node, `Inferred IMainProcessService access is unavailable in the ${environment} layer.`);
			}
			ts.forEachChild(node, visit);
		}
		visit(source);
	}
	return violations.sort((left, right) => left.fileName.localeCompare(right.fileName) || left.line - right.line || left.character - right.character);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
	try {
		if (process.argv.length !== 2) throw new Error('Usage: bun build/checker/layersChecker.ts');
		const violations = checkLayers(resolve(repositoryRoot, 'tsconfig.renderer.json'), resolve(repositoryRoot, 'src/ash'));
		for (const violation of violations) console.error(`${relative(repositoryRoot, violation.fileName)}:${violation.line}:${violation.character}: ${violation.message}`);
		console.log(`Layer references: ${violations.length} violations.`);
		process.exitCode = violations.length ? 1 : 0;
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	}
}
