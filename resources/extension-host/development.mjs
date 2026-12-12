// Only the authorized development Node process loads this worker. Keep the inspector
// and its object IDs private. The IDE receives source locations and DAP values.
import { Session } from 'node:inspector/promises';
import { SourceMap } from 'node:module';
import { readFileSync, statSync, realpathSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

const { root, entry, pipe, port, token } = workerData;
const clock = createConnection({ host: '127.0.0.1', port }, () => clock.write(token + '\n'));
const socket = createConnection(pipe);
const session = new Session();
session.connectToMainThread();
const send = value => {
	const data = JSON.stringify(value);
	if (socket.destroyed || socket.writableLength > 2_097_152) return;
	socket.write((data.length < 1_048_576 ? data : JSON.stringify({ seq: value.seq, error: 'Debug response exceeded the size limit' })) + '\n');
};
let sourceRoot;
let configured = false;
let closing = false;
function disconnect() {
	if (closing) return;
	closing = true;
	session.disconnect(); // Disconnect also releases a stopped isolate.
	clock.end(Buffer.from([0]));
	socket.destroy();
	if (!configured) parentPort.postMessage('disconnected');
}
socket.on('error', disconnect).on('close', disconnect);
clock.on('error', disconnect).on('close', disconnect);

function inside(directory, file) {
	const path = relative(directory, file);
	return !!path && !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}

// A map belongs to the immutable package, never to a newer source save. Use
// Node's source-map decoder for line and column mapping in both directions.
const maps = new Map();
const originals = new Map();
function readMap(file) {
	if (maps.has(file)) return maps.get(file);
	maps.set(file, undefined);
	try {
		const path = realpathSync(file + '.map');
		if (!inside(root, path) || statSync(path).size > 4_194_304) return;
		const data = JSON.parse(readFileSync(path, 'utf8'));
		if (data.version !== 3 || !Array.isArray(data.sources) || typeof data.mappings !== 'string') return;
		const sources = data.sources.map(name => resolve(dirname(path), data.sourceRoot || '', name));
		if (sources.some(name => !inside(root, name))) return;
		const map = new SourceMap({ ...data, sources, sourceRoot: '' });
		maps.set(file, map);
		let line = 0;
		for (const segment of data.mappings.split(';')) {
			if (segment && line < 200_000) {
				// The first emitted segment may have a nonzero indentation.
				const location = map.findEntry(line, Number.MAX_SAFE_INTEGER);
				if (location.generatedLine === line && location.originalSource) {
					const key = location.originalSource + ':' + location.originalLine;
					if (!originals.has(key)) originals.set(key, { file, lineNumber: line });
				}
			}
			line++;
		}
		return map;
	} catch { return; }
}
readMap(entry);
const scripts = new Map();
const points = new Map();
const handles = new Map();
let frames = [];
let nextHandle = 0;
let stepping = false;
function handle(remote) {
	if (!remote?.objectId || handles.size >= 8192) return 0;
	const id = ++nextHandle;
	handles.set(id, remote.objectId);
	return id;
}

function position(frame) {
	const { scriptId, lineNumber, columnNumber } = frame.location;
	const file = scripts.get(scriptId);
	if (!file) return;
	const mapped = readMap(file)?.findEntry(lineNumber, columnNumber);
	const original = mapped?.originalSource && inside(root, mapped.originalSource) ? mapped : undefined;
	const path = resolve(sourceRoot, relative(root, original?.originalSource ?? file));
	return { source: { path, name: path.split(sep).at(-1) }, line: (original?.originalLine ?? lineNumber) + 1, column: (original?.originalColumn ?? columnNumber) + 1 };
}

session.on('Debugger.scriptParsed', ({ params }) => {
	if (!params.url.startsWith('file:')) return;
	try {
		const file = fileURLToPath(params.url);
		if (inside(root, file)) {
			scripts.set(params.scriptId, file);
			readMap(file);
		}
	} catch { /* Ignore non-file script URLs. */ }
});
session.on('Debugger.paused', ({ params }) => {
	frames = params.callFrames.map(frame => ({ frame, location: position(frame) })).filter(item => item.location).slice(0, 100);
	if (!frames.length) {
		void session.post('Debugger.resume').catch(disconnect);
		return;
	}
	clock.write(Buffer.from([1]));
	send({ event: 'stopped', message: stepping ? 'step' : params.hitBreakpoints?.length ? 'breakpoint' : 'pause' });
	stepping = false;
});
session.on('Debugger.resumed', () => {
	clock.write(Buffer.from([0]));
	frames = [];
	handles.clear();
	send({ event: 'continued' });
});
function display(remote) {
	if (!remote) return '<accessor>';
	const value = remote.unserializableValue ?? remote.description ?? remote.value ?? remote.type;
	return (remote.type === 'string' ? JSON.stringify(value) : String(value)).slice(0, 2048);
}
session.on('Runtime.consoleAPICalled', ({ params }) => {
	const message = params.args.slice(0, 32).map(arg => arg.type === 'string' ? arg.value : display(arg)).join(' ').slice(0, 4096);
	send({ event: params.type === 'error' ? 'error' : 'output', message: message.replaceAll(root, sourceRoot) });
});
session.on('Runtime.exceptionThrown', ({ params }) => {
	const detail = params.exceptionDetails;
	send({ event: 'error', message: (detail.exception?.description ?? detail.text).slice(0, 4096) });
});

async function setBreakpoints(path, lines) {
	const file = resolve(root, path);
	if (!inside(root, file) || !Array.isArray(lines) || lines.length > 512) throw new Error('Invalid extension breakpoint');
	for (const breakpointId of points.get(file) ?? []) await session.post('Debugger.removeBreakpoint', { breakpointId });
	const ids = [];
	points.set(file, ids);
	const breakpoints = [];
	const bound = new Set();
	for (const line of lines) {
		const mapped = originals.get(file + ':' + (line - 1));
		const target = mapped ?? { file, lineNumber: line - 1 };
		const key = target.file + ':' + target.lineNumber;
		if (!bound.has(key) && (mapped || /\.[cm]?[jt]s$/iu.test(file))) {
			try {
				const result = await session.post('Debugger.setBreakpointByUrl', { url: pathToFileURL(target.file).href, lineNumber: target.lineNumber });
				ids.push(result.breakpointId);
				bound.add(key);
			} catch { /* An unbound line is reported as unverified. */ }
		}
		breakpoints.push({ line, verified: bound.has(key) });
	}
	return { breakpoints };
}

async function request(input) {
	const { command, reference } = input;
	if (command === 'configure' && !configured) {
		if (!isAbsolute(input.root)) throw new Error('Expected an absolute development root');
		sourceRoot = input.root;
		await session.post('Debugger.enable');
		await session.post('Runtime.enable');
		await session.post('Debugger.setBlackboxPatterns', { patterns: ['^node:', '^ash:', '/extension-host/(?:node|ash|host)\\.mjs$'] });
		for (const [path, lines] of input.sources) await setBreakpoints(path, lines);
		configured = true;
		send({ event: 'attached' });
		parentPort.postMessage('ready');
		return;
	}
	switch (command) {
		case 'setBreakpoints': return setBreakpoints(input.path, input.lines);
		case 'stackTrace':
			return { stackFrames: frames.map(({ frame, location }, index) => ({ id: index + 1, name: frame.functionName || '<anonymous>', ...location })), totalFrames: frames.length };
		case 'scopes': {
			const frame = frames[reference - 1]?.frame;
			if (!frame) throw new Error('Stack frame is no longer paused');
			return {
				scopes: frame.scopeChain.filter(scope => scope.type !== 'global').map(scope => ({
					name: scope.type[0].toUpperCase() + scope.type.slice(1), variablesReference: handle(scope.object), expensive: false,
				}))
			};
		}
		case 'variables': {
			const objectId = handles.get(reference);
			if (!objectId) throw new Error('Variable is no longer available');
			const { result } = await session.post('Runtime.getProperties', { objectId, ownProperties: true, generatePreview: false });
			return {
				variables: result.slice(0, 256).map(property => ({
					name: property.name.slice(0, 512), value: display(property.value), type: property.value?.type, variablesReference: handle(property.value),
				}))
			};
		}
		case 'next': case 'stepIn': case 'stepOut': case 'continue': case 'pause': {
			const method = { next: 'stepOver', stepIn: 'stepInto', stepOut: 'stepOut', continue: 'resume', pause: 'pause' }[command];
			stepping = command !== 'continue' && command !== 'pause';
			await session.post('Debugger.' + method);
			return { allThreadsContinued: true };
		}
		default: throw new Error('Unsupported extension debug request');
	}
}

let buffer = '';
let work = Promise.resolve();
socket.setEncoding('utf8');
socket.on('data', chunk => {
	buffer += chunk;
	let end;
	while ((end = buffer.indexOf('\n')) >= 0) {
		if (end > 4_194_304) return disconnect();
		let input;
		try { input = JSON.parse(buffer.slice(0, end)); } catch { return disconnect(); }
		buffer = buffer.slice(end + 1);
		work = work.then(async () => {
			try {
				const body = await request(input);
				if (input.seq) send({ seq: input.seq, body });
			} catch (error) {
				if (input?.seq) send({ seq: input.seq, error: error.message });
				else { send({ event: 'error', message: String(error) }); disconnect(); }
			}
		});
	}
	if (buffer.length > 4_194_304) disconnect();
});
