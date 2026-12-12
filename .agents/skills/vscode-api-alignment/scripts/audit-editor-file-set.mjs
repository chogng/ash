import { existsSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { readProductionFiles, resolveEditorRoots } from './editor-sources.mjs';

const { localRoot, upstreamRoot } = resolveEditorRoots();
const scope = normalizeScope(process.argv[2] ?? '');

// A one-sided scope is a real difference. A scope absent from both trees cannot be audited.
const localDirectory = resolve(localRoot, scope);
const upstreamDirectory = resolve(upstreamRoot, scope);
const hasLocal = existsSync(localDirectory);
const hasUpstream = existsSync(upstreamDirectory);
if (!hasLocal && !hasUpstream) {
	throw new Error(`Editor directory not found in either checkout: ${scope}`);
}
const localFiles = hasLocal ? relativeFiles(localRoot, localDirectory) : [];
const upstreamFiles = hasUpstream ? relativeFiles(upstreamRoot, upstreamDirectory) : [];
const localByFoldedPath = indexByFoldedPath(localFiles);
const upstreamByFoldedPath = indexByFoldedPath(upstreamFiles);
const foldedPaths = [...new Set([...localByFoldedPath.keys(), ...upstreamByFoldedPath.keys()])].sort();
const rows = foldedPaths.map(foldedPath => classify(localByFoldedPath.get(foldedPath), upstreamByFoldedPath.get(foldedPath)));

for (const row of rows) {
	process.stdout.write(`${row.status.padEnd(17)} ${row.local ?? '-'}${row.upstream && row.upstream !== row.local ? ` -> ${row.upstream}` : ''}\n`);
}

const counts = new Map();
for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
process.stdout.write('\n');
for (const status of ['same-path', 'case-mismatch', 'local-only', 'upstream-only']) {
	process.stdout.write(`${status}: ${counts.get(status) ?? 0}\n`);
}
process.stdout.write(`local production files: ${localFiles.length}\n`);
process.stdout.write(`upstream production files: ${upstreamFiles.length}\n`);

function relativeFiles(root, directory) {
	return readProductionFiles(directory).map(file => normalizePath(relative(root, file)));
}

function indexByFoldedPath(files) {
	const result = new Map();
	for (const file of files) {
		const folded = file.toLocaleLowerCase('en-US');
		if (result.has(folded)) throw new Error(`Case-colliding paths: ${result.get(folded)} and ${file}`);
		result.set(folded, file);
	}
	return result;
}

function classify(local, upstream) {
	if (local && upstream) return { status: local === upstream ? 'same-path' : 'case-mismatch', local, upstream };
	if (local) return { status: 'local-only', local };
	return { status: 'upstream-only', upstream, local: undefined };
}

function normalizeScope(value) {
	if (isAbsolute(value) || value.split(/[\\/]/u).includes('..')) {
		throw new Error(`Scope must stay inside editor: ${value}`);
	}
	return normalizePath(value);
}

function normalizePath(value) {
	return value.split(sep).join('/');
}
