import { readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

export const sourceExtension = /\.(?:css|js|ts|tsx)$/u;

export function resolveEditorRoots({
	repositoryRoot = resolve(import.meta.dirname, '../../../..'),
	localRoot = resolve(repositoryRoot, 'src/ash/editor'),
	upstreamRoot = resolve(repositoryRoot, '../vscode/src/vs/editor'),
} = {}) {
	for (const root of [localRoot, upstreamRoot]) {
		if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
			throw new Error(`Editor source directory not found: ${root}`);
		}
	}
	return { repositoryRoot, localRoot, upstreamRoot };
}

export function readProductionFiles(directory) {
	const files = [];
	function visit(folder) {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const path = resolve(folder, entry.name);
			if (entry.isDirectory() && entry.name !== 'test') {
				visit(path);
			} else if (entry.isFile() && sourceExtension.test(entry.name)) {
				files.push(path);
			}
		}
	}
	visit(directory);
	return files.sort();
}
