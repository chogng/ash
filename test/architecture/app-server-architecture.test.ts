import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'mocha';
import ts from 'typescript';
import { findDesktopRoot } from './testPaths.js';

const sourceRoot = resolve(findDesktopRoot(import.meta.dirname), 'src/ash');
const generatedRoot = resolve(findDesktopRoot(import.meta.dirname), '.build/protocol/typescript');
const productMetadata = new Map<string, readonly string[]>([
	['ApprovalModes.js', ['APPROVAL_MODE_DEFINITIONS']],
	['ProductSlashCommands.js', ['PRODUCT_SLASH_COMMANDS', 'TASK_SLASH_COMMAND_NAMES']],
]);

test('generated protocol dependencies stay in transport contracts and runtime adapters', () => {
	assert.equal(existsSync(join(generatedRoot, 'index.ts')), true, 'consumers share the Rust-owned protocol snapshot');
	assert.equal(existsSync(resolve(sourceRoot, '../../crates/app-server-protocol/schema')), false, 'generated contracts stay outside the source tree');
	assert.equal(existsSync(resolve(sourceRoot, '../../generated/app-server')), false, 'retired protocol snapshot');
	assert.equal(existsSync(join(sourceRoot, 'platform/agentHost/common/generated')), false, 'retired frontend protocol copy');
	const violations: string[] = [];
	for (const file of files(sourceRoot)) {
		const name = relative(sourceRoot, file).replaceAll('\\', '/');
		if (name.includes('/test/') || name.includes('/generated/')) continue;
		const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
		const domainContract = /^platform\/agentHost\/common\/(?:agent|agentService|agentTurnChanges|agentExecutionSettingsService|agentHostFileSystemProvider|approvalModes)\.ts$/u.test(name)
			|| /^platform\/(?:models|automations)\/common\//u.test(name)
			|| /^platform\/extensions\/common\/extension(?:Backend|Host)Api\.ts$/u.test(name)
			|| name === 'platform/files/common/fileApi.ts';
		const allowed = !domainContract && (/^platform\/agentHost\//u.test(name)
			|| /^platform\/[^/]+\/common\/[^/]*Api\.ts$/u.test(name)
			|| /^platform\/[^/]+\/(?:browser|electron-browser|electron-main|node)\//u.test(name)
			|| /^(?:workbench|sessions)\/services\/[^/]+\/(?:browser|electron-browser)\//u.test(name)
			|| /^sessions\/contrib\/providers\/agentHost\/browser\//u.test(name)
			// These native carriers terminate protocol connections at the product host boundary.
			|| name === 'workbench/electron-browser/rendererApi.ts'
			|| name === 'sessions/contrib/chatgptweb/electron-main/chatGPTAuthentication.ts');
		function visit(node: ts.Node): void {
			if (ts.isStringLiteralLike(node) && node.text.startsWith('.')) {
				const target = protocolPath(file, node.text);
				if (node.text.includes('generated/app-server') || node.text.includes('app-server/common/generated')
					|| target !== undefined && (target.startsWith('types/') || !allowed && !isProductMetadataImport(node, target))) violations.push(`${name}: ${node.text}`);
			}
			ts.forEachChild(node, visit);
		}
		visit(source);
	}
	assert.deepEqual(violations, [], 'UI, editor, and public domain services must use frontend-owned contracts');
});

test('product metadata exception applies only to named imports from dedicated generated modules', () => {
	const source = ts.createSourceFile('fixture.ts', [
		"import { APPROVAL_MODE_DEFINITIONS } from './ApprovalModes.js';",
		"import { PRODUCT_SLASH_COMMANDS, TASK_SLASH_COMMAND_NAMES as names } from './ProductSlashCommands.js';",
		"import { PRODUCT_SLASH_COMMANDS } from './index.js';",
		"import { PRODUCT_SLASH_COMMANDS, WireData } from './ProductSlashCommands.js';",
		"import defaults, { PRODUCT_SLASH_COMMANDS } from './ProductSlashCommands.js';",
		"export { PRODUCT_SLASH_COMMANDS } from './ProductSlashCommands.js';",
		"const metadata = import('./ProductSlashCommands.js');",
	].join('\n'), ts.ScriptTarget.Latest, true);
	const results: boolean[] = [];
	function visit(node: ts.Node): void {
		if (ts.isStringLiteralLike(node)) results.push(isProductMetadataImport(node, node.text.slice(2)));
		ts.forEachChild(node, visit);
	}
	visit(source);
	assert.deepEqual(results, [true, true, false, false, false, false, false]);
});

test('File notifications are routed only by file runtime adapters', () => {
	const violations: string[] = [];
	for (const file of files(sourceRoot)) {
		const name = relative(sourceRoot, file).replaceAll('\\', '/');
		if (/^platform\/files\/(?:browser|electron-browser|electron-main|node)\//u.test(name)) continue;
		const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
		function visit(node: ts.Node): void {
			if (ts.isStringLiteral(node) && node.text === 'fs/changed') violations.push(name);
			ts.forEachChild(node, visit);
		}
		visit(source);
	}
	assert.deepEqual(violations, [], 'File consumers must subscribe to their connection-owned file domain');
});

test('Agent connection contracts do not depend on Renderer host composition', () => {
	for (const name of ['agentService.ts', 'agentHostConnectionsService.ts']) {
		const file = join(sourceRoot, 'platform/agentHost/common', name);
		const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
		const dependencies = source.statements.filter(ts.isImportDeclaration).map(declaration => (declaration.moduleSpecifier as ts.StringLiteral).text);
		assert.deepEqual(dependencies.filter(dependency => dependency.includes('/renderer/')), [], name);
	}
});

test('Model invalidations are routed only by model runtime adapters', () => {
	const violations: string[] = [];
	for (const file of files(sourceRoot)) {
		const name = relative(sourceRoot, file).replaceAll('\\', '/');
		if (/^platform\/models\/(?:browser|electron-browser|electron-main|node)\//u.test(name)) continue;
		const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
		function visit(node: ts.Node): void {
			if (ts.isStringLiteral(node) && ['provider/models/updated', 'provider/apiKey/changed'].includes(node.text)) violations.push(name);
			ts.forEachChild(node, visit);
		}
		visit(source);
	}
	assert.deepEqual(violations, [], 'Model consumers must subscribe to their connection-owned model domain');
});

test('Chat execution and change ledger consumers do not parse transport notifications', () => {
	const owners = new Map([
		['queue/changed', /^platform\/agentHost\/browser\//u],
		['thread/goal/updated', /^platform\/agentHost\/browser\//u],
		['thread/goal/cleared', /^platform\/agentHost\/browser\//u],
		['turnChanges/changed', /^platform\/agentHost\/browser\//u],
	]);
	const violations: string[] = [];
	for (const file of files(sourceRoot)) {
		const name = relative(sourceRoot, file).replaceAll('\\', '/');
		const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
		function visit(node: ts.Node): void {
			if (ts.isStringLiteral(node) && owners.has(node.text) && !owners.get(node.text)!.test(name)) violations.push(`${name}: ${node.text}`);
			ts.forEachChild(node, visit);
		}
		visit(source);
	}
	assert.deepEqual(violations, [], 'Chat consumes connection-owned execution and change ledger events');
});

function protocolPath(file: string, specifier: string): string | undefined {
	if (!specifier.startsWith('.')) return undefined;
	const target = relative(generatedRoot, resolve(dirname(file), specifier)).replaceAll('\\', '/');
	return target === '..' || target.startsWith('../') || target.includes(':') ? undefined : target;
}

function isProductMetadataImport(specifier: ts.StringLiteralLike, target: string): boolean {
	const names = productMetadata.get(target);
	const declaration = specifier.parent;
	if (!names || !ts.isImportDeclaration(declaration) || declaration.moduleSpecifier !== specifier) return false;
	const clause = declaration.importClause;
	const bindings = clause?.namedBindings;
	return !!bindings && !clause?.name && ts.isNamedImports(bindings) && bindings.elements.length > 0
		&& bindings.elements.every(element => names.includes((element.propertyName ?? element.name).text));
}

function files(directory: string): string[] {
	return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) return entry.name === 'generated' || entry.name === 'test' ? [] : files(path);
		return entry.isFile() && entry.name.endsWith('.ts') ? [path] : [];
	});
}
