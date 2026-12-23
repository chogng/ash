import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { test } from 'mocha';
import ts from 'typescript';
import { findDesktopRoot } from './testPaths.js';

const desktopRoot = findDesktopRoot(import.meta.dirname);
const sourceRoot = resolve(desktopRoot, 'src/ash');

test('Agent Window form textareas are created by InputBox', () => {
	// Native surfaces with their own editing, selection or clipboard lifecycle.
	const exceptions = new Map([
		['sessions/contrib/design/browser/code/designCodeWidget.ts', 1], // read-only generated code
		['sessions/contrib/pdf/browser/editor/pdfEditor.ts', 1], // positioned on a PDF page
		['sessions/contrib/sheets/browser/sheetGrid.ts', 1], // in-cell editor
		['workbench/contrib/chat/browser/widget/chatClipboard.ts', 1], // HTML decoding
		['workbench/contrib/chat/browser/widget/chatListRenderer.ts', 1], // in-place message edit
		['workbench/contrib/chat/browser/widget/input/chatInputEditorRegistry.ts', 1], // composer fallback
	]);
	const violations: string[] = [];
	const roots = ['sessions', ...['chat', 'github', 'issue', 'memories'].map(name => 'workbench/contrib/' + name)];
	for (const file of globSync(roots.map(root => root + '/**/*.ts'), { cwd: sourceRoot, exclude: ['**/test/**'] })) {
		const source = readFileSync(resolve(sourceRoot, file), 'utf8');
		if (!source.includes('textarea')) continue;
		const name = file.replaceAll('\\', '/');
		const tree = ts.createSourceFile(name, source, ts.ScriptTarget.Latest);
		let count = 0;
		function visit(node: ts.Node): void {
			if (ts.isCallExpression(node)) {
				const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
				if (ts.isIdentifier(callee)) {
					const tag = callee.text === 'h' ? node.arguments[1] : callee.text === 'createElement' ? node.arguments[0] : undefined;
					if (tag && ts.isStringLiteralLike(tag) && tag.text === 'textarea') count++;
				}
			}
			ts.forEachChild(node, visit);
		}
		visit(tree);
		if (count > (exceptions.get(name) ?? 0)) violations.push(name);
	}
	assert.deepEqual(violations, []);
});

test('DOM context queries have one canonical owner', () => {
	const expectedSymbols = ['getWindow', 'getDocument', 'getActiveElement', 'getActiveDocument'];
	const ownerFiles = [
		resolve(sourceRoot, 'base/browser/dom.ts'),
		resolve(sourceRoot, 'base/browser/focus.ts'),
		resolve(sourceRoot, 'base/browser/window.ts'),
	];
	const owners = Object.fromEntries(expectedSymbols.map(symbol => [symbol, [] as string[]]));
	for (const file of ownerFiles) {
		const source = readFileSync(file, 'utf8');
		const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
		for (const statement of sourceFile.statements) {
			if (!ts.isFunctionDeclaration(statement) || !statement.name || !statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
			const matches = owners[statement.name.text];
			if (matches) matches.push(relative(desktopRoot, file).replaceAll('\\', '/'));
		}
	}
	assert.deepEqual(owners, Object.fromEntries(expectedSymbols.map(symbol => [symbol, ['src/ash/base/browser/dom.ts']])));
});
