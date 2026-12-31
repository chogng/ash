// Run in the shipped Electron runtime, with dependencies resolved only from the relocated app.
const assert = require('node:assert/strict');
const { existsSync, readFileSync, realpathSync } = require('node:fs');
const { createRequire, isBuiltin } = require('node:module');
const { isAbsolute, join, relative, sep } = require('node:path');

const root = realpathSync(process.argv[2]);
const { lock, excludedOptionalPackages, electron } = JSON.parse(readFileSync(process.argv[3], 'utf8'));
assert.equal(process.versions.electron, electron);
const appRequire = createRequire(join(root, 'package.json'));
const dependencies = [];
const visited = new Set();
const pending = [];

function insideApp(path) {
	const physical = realpathSync(path);
	const difference = relative(root, physical);
	assert(!isAbsolute(difference) && difference !== '..' && !difference.startsWith(`..${sep}`), `Dependency escapes delivered app: ${path}`);
	return physical;
}

function matches(values, actual) {
	return !values || !values.includes(`!${actual}`)
		&& (values.every(value => value.startsWith('!')) || values.includes(actual) || values.includes('any'));
}

function enqueue(from, snapshot, importer = false) {
	for (const kind of ['dependencies', 'optionalDependencies']) {
		for (const [name, dependency] of Object.entries(snapshot[kind] || {})) {
			pending.push({ from, name, version: importer ? dependency.version : dependency, optional: kind === 'optionalDependencies' });
		}
	}
}

enqueue(root, lock.importers['.'], true);
while (pending.length) {
	const { from, name, version, optional } = pending.shift();
	// pnpm records an aliased dependency as actual-name@version, with peer variants in parentheses.
	const key = /^\d/.test(version) ? `${name}@${version}` : version;
	const packageKey = key.split('(')[0];
	const metadata = lock.packages[packageKey];
	assert(metadata, `Missing locked package ${key}`);
	if (optional && from === root && excludedOptionalPackages.includes(name)) {
		assert(!existsSync(join(root, 'node_modules', name)), `Excluded optional dependency shipped: ${name}`);
		continue;
	}
	const compatible = matches(metadata.os, process.platform) && matches(metadata.cpu, process.arch);
	if (optional && !compatible) continue;
	assert(compatible, `Incompatible required package ${key}`);
	const fromRequire = createRequire(join(from, 'package.json'));
	// Reading the manifest through Node's lookup paths also supports packages whose
	// exports hide package.json, and type/data-only packages without a JS entrypoint.
	const location = fromRequire.resolve.paths(`${name}/package.json`).map(path => join(path, name))
		.find(path => existsSync(join(path, 'package.json')));
	assert(location, `Cannot resolve locked dependency ${name} from ${from}`);
	const physical = insideApp(location);
	const manifest = JSON.parse(readFileSync(insideApp(join(physical, 'package.json')), 'utf8'));
	assert.equal(manifest.name, packageKey.slice(0, packageKey.lastIndexOf('@')), `Wrong package for ${name} from ${from}`);
	assert.equal(manifest.version, packageKey.slice(packageKey.lastIndexOf('@') + 1), `Wrong version of ${name} from ${from}`);
	if (!isBuiltin(name) && (manifest.main || manifest.exports || existsSync(join(physical, 'index.js')))) {
		insideApp(fromRequire.resolve(name));
	}
	const identity = `${physical}\0${key}`;
	if (visited.has(identity)) continue;
	visited.add(identity);
	dependencies.push({ name, version: manifest.version, path: physical });
	assert(lock.snapshots[key], `Missing locked snapshot ${key}`);
	enqueue(physical, lock.snapshots[key]);
}

// Exercise JS loading and a Node-API native package as well as resolving manifests.
for (const name of ['playwright-core', 'undici', 'koffi', '@hpke/core']) insideApp(appRequire.resolve(name));
assert.equal(typeof appRequire('playwright-core').chromium.connectOverCDP, 'function');
assert.equal(typeof appRequire('undici').WebSocket, 'function');
const koffi = appRequire('koffi');
assert.equal(typeof koffi.load, 'function');
if (process.platform === 'win32') {
	const kernel = koffi.load('kernel32.dll');
	assert.equal(kernel.func('uint32_t __stdcall GetCurrentProcessId()')(), process.pid);
	for (const tool of ['dashboard', 'htmlReport', 'recorder', 'traceViewer']) {
		assert(existsSync(join(root, 'node_modules/playwright-core/lib/vite', tool, 'index.html')), `Playwright tool missing: ${tool}`);
	}
	for (const path of ['koffi/src/koffi/src/ffi.cc', 'koffi/vendor/node-addon-api/napi.h']) {
		assert(!existsSync(join(root, 'node_modules', path)), `Koffi build input shipped: ${path}`);
	}
}
const bindings = [];
for (const [name, binary, exports] of [
	['native-keymap', 'keymapping.node', ['getKeyMap', 'getCurrentKeyboardLayout', 'onDidChangeKeyboardLayout']],
	...(process.platform === 'win32' ? [['native-is-elevated', 'iselevated.node', ['isElevated']]] : []),
]) {
	// Both JS wrappers swallow binding-load errors, so load the binary directly.
	const binding = appRequire(insideApp(join(root, 'node_modules', name, 'build/Release', binary)));
	for (const member of exports) assert.equal(typeof binding[member], 'function', `${name}.${member}`);
	bindings.push(name);
}
for (const name of ['.pnpm', '.bin', 'electron', 'harfbuzzjs', 'typescript', '@xterm/addon-serialize', 'fontkit', 'katex', 'livekit-client', 'paper', 'paperjs-offset']) {
	assert(!existsSync(join(root, 'node_modules', name)), `Development dependency or private pnpm data shipped: ${name}`);
}
console.log(JSON.stringify({ dependencies, bindings }));
