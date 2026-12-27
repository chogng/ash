// Product Node entry point. Rust owns consent, process-tree supervision and wire validation.
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createConnection } from 'node:net';
import { resolve, relative, isAbsolute, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { __runtime as runtime } from './host.mjs';

const maximumFrame = 1024 * 1024;
const maximumPayload = 512 * 1024;
const calls = new Map();
const retiredCalls = new Map();
const active = new Map();
const seen = new Set();
const invocation = new AsyncLocalStorage();
let nextCall = 0;
let sentCalls = 0;
let identity;
let phase = 'new';
let bridge;
let extension;
let stopping;
const args = process.argv.slice(2);
const development = args.length === 18 && args[12] === '--development-pipe'
	&& args[14] === '--protocol-address' && args[16] === '--protocol-token'
	&& /^127\.0\.0\.1:[1-9]\d{0,4}$/.test(args[15]) && /^[a-f0-9]{64}$/.test(args[17]);
if ((!development && args.length !== 12) || args[0] !== '--extension-id' || args[2] !== '--package'
	|| args[4] !== '--entry' || args[6] !== '--api' || args[7] !== 'ash'
	|| args[8] !== '--protocol-address' || args[10] !== '--protocol-token') {
	throw new Error('Invalid Node extension host binding');
}
const address = /^127\.0\.0\.1:([1-9]\d{0,4})$/.exec(args[9]);
if (!address || Number(address[1]) > 65535 || !/^[a-f0-9]{64}$/.test(args[11])) throw new Error('Invalid Node control binding');
const control = createConnection({ host: '127.0.0.1', port: Number(address[1]) });
control.on('error', error => {
	process.stderr.write(String(error) + '\n');
	process.exit(1);
});
await new Promise(resolveConnected => control.once('connect', resolveConnected));
control.setNoDelay(true);
await new Promise((resolveWrite, reject) => control.write(args[11] + '\n', error => error ? reject(error) : resolveWrite()));
const protocolWrite = control.write.bind(control);
const extensionId = args[1];
const root = realpathSync(args[3]);
const entry = realpathSync(resolve(root, args[5]));
const entryRelative = relative(root, entry);
if (!isAbsolute(args[3]) || isAbsolute(args[5]) || entryRelative.startsWith(`..${sep}`)
	|| entryRelative === '..' || isAbsolute(entryRelative) || !statSync(entry).isFile()) {
	throw new Error('Extension entry escapes its admitted package');
}
const manifestBytes = readFileSync(resolve(root, 'package.json'));
if (manifestBytes.length > 4 * 1024 * 1024) throw new Error('Extension manifest quota exceeded');
const manifest = JSON.parse(manifestBytes.toString('utf8'));
if (typeof manifest.publisher !== 'string' || typeof manifest.name !== 'string') throw new Error('Invalid extension manifest');

const reportDevelopmentError = development ? console.error.bind(console) : undefined;
if (development) {
	// A worker can use the local Inspector session while the extension's JS thread
	// is stopped. No inspector port is opened and extension code is not loaded yet.
	const { Worker } = await import('node:worker_threads');
	const debuggerWorker = new Worker(new URL('./development.mjs', import.meta.url), {
		workerData: { root, entry, pipe: args[13], port: Number(args[15].split(':')[1]), token: args[17] },
	});
	await new Promise((ready, reject) => {
		debuggerWorker.once('message', ready);
		debuggerWorker.once('error', reject);
		debuggerWorker.once('exit', () => reject(new Error('Extension debugger closed before initialization')));
	});
	debuggerWorker.unref();
}

function loadLocalization(language) {
	if (language === 'en' || typeof manifest.l10n !== 'string' || !manifest.l10n) return undefined;
	if (typeof language !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(language)) throw new Error('Invalid window language');
	for (const locale of new Set([language.toLowerCase(), language, language.split('-')[0]])) {
		try {
			const path = realpathSync(resolve(root, manifest.l10n, `bundle.l10n.${locale}.json`));
			const packagePath = relative(root, path);
			if (packagePath === '..' || packagePath.startsWith(`..${sep}`) || isAbsolute(packagePath)) throw new Error('Localization bundle escapes its admitted package');
			if (!statSync(path).isFile() || statSync(path).size > maximumPayload) throw new Error('Localization bundle quota exceeded');
			const bundle = JSON.parse(readFileSync(path, 'utf8'));
			if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle) || Object.values(bundle).some(value => typeof value !== 'string')) throw new Error('Invalid localization bundle');
			return { bundle: Object.freeze(bundle), uri: pathToFileURL(path).href };
		} catch (error) {
			if (error.code !== 'ENOENT') process.stderr.write(`Extension localization: ${error.message}\n`);
		}
	}
	return undefined;
}

function loadPackageMessages(language) {
	if (typeof language !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(language)) throw new Error('Invalid window language');
	const messages = Object.create(null);
	const files = ['package.nls.json', ...new Set([language.split('-')[0], language].map(locale => `package.nls.${locale}.json`))];
	for (const name of files) {
		try {
			const path = realpathSync(resolve(root, name));
			const packagePath = relative(root, path);
			if (packagePath === '..' || packagePath.startsWith(`..${sep}`) || isAbsolute(packagePath)) throw new Error('Package messages escape the extension');
			if (!statSync(path).isFile() || statSync(path).size > maximumPayload) throw new Error('Package messages quota exceeded');
			const values = JSON.parse(readFileSync(path, 'utf8'));
			if (!values || typeof values !== 'object' || Array.isArray(values) || Object.values(values).some(value => typeof value !== 'string')) throw new Error('Invalid package messages');
			Object.assign(messages, values);
		} catch (error) {
			if (error.code !== 'ENOENT') process.stderr.write(`Extension package messages: ${error.message}\n`);
		}
	}
	return Object.freeze(messages);
}

function applyEnvironment(environment) {
	if (environment === undefined || environment === null) return;
	if (typeof environment !== 'object' || Array.isArray(environment)) throw new Error('Invalid extension environment');
	const entries = Object.entries(environment);
	if (entries.length > 128 || entries.some(([key, value]) => key.length > 128 || !/^[a-z_][a-z0-9_]*$/i.test(key)
		|| value !== null && (typeof value !== 'string' || value.length > 8192 || value.includes('\0')))) {
		throw new Error('Invalid extension environment');
	}
	// Validate the whole handshake before changing this incarnation's process state.
	// Delivery follows executable selection, so overrides cannot alter the Node launcher.
	for (const [key, value] of entries) {
		if (value === null) delete process.env[key];
		else process.env[key] = value;
	}
}

// Debug children can inherit ordinary stdio; only the private socket carries Host RPC.
// This is a transport rule, not a sandbox: authorized Node extensions have user-level IO.
// Extension errors are recorded without killing unrelated registrations or interrupting shutdown.
// Malformed control frames still terminate the process in the transport reader below.
function reportExtensionError(error) {
	if (error?.code === 'cancelled') return;
	const detail = String(error?.stack ?? error);
	if (reportDevelopmentError) reportDevelopmentError(detail);
	else process.stderr.write(detail + '\n');
}
process.on('unhandledRejection', reportExtensionError);
process.on('uncaughtException', reportExtensionError);
function send(frame) {
	const bytes = JSON.stringify(frame);
	if (Buffer.byteLength(bytes) > maximumFrame) throw new Error('Host frame quota exceeded');
	return new Promise((resolveWrite, reject) => protocolWrite(bytes + '\n', error => error ? reject(error) : resolveWrite()));
}

runtime.onRegistrationsChanged(encoded => {
	// An extension can dispose its handles in deactivate. The whole snapshot is retiring.
	if (phase === 'stopping') return;
	if (phase !== 'active' || !identity) throw new Error('Extension activation is no longer active');
	void send({ context: { protocolVersion: 1, ...identity }, ...JSON.parse(encoded) }).catch(reportExtensionError);
});
function context(frame) {
	return {
		protocolVersion: frame.protocolVersion, requestId: frame.requestId,
		incarnation: frame.incarnation, activationGeneration: frame.activationGeneration
	};
}
function same(left, right) {
	return left && right && Object.keys(left).every(key => left[key] === right[key]);
}
function failCalls(requestId, message, code = 'cancelled') {
	for (const [id, call] of calls) {
		if (call.context.requestId !== requestId) continue;
		calls.delete(id);
		if (call.sent) sentCalls--;
		if (call.sent) retiredCalls.set(id, call.context);
		if (retiredCalls.size > 4096) retiredCalls.delete(retiredCalls.keys().next().value);
		call.reject(Object.assign(new Error(message), { code }));
	}
	pumpClientCalls();
}
Object.defineProperty(globalThis, '__ashInvocation', {
	value(required = true) {
		const current = invocation.getStore();
		if (current && active.get(current.requestId)?.context === current) return current.requestId;
		if (required) throw new Error('No active extension invocation');
		return undefined;
	}
});
Object.defineProperty(globalThis, '__ashRequest', {
	value(requestId, encoded) {
		const current = invocation.getStore();
		const owned = active.get(requestId);
		if (!current || current.requestId !== requestId || owned?.context !== current || owned.cancelled) {
			throw Object.assign(new Error('Extension service call belongs to an expired invocation'), { code: 'cancelled' });
		}
		return clientRequest(current, encoded);
	}
});

function clientRequest(callContext, encoded) {
	if (typeof encoded !== 'string' || Buffer.byteLength(encoded) > maximumPayload || calls.size >= 128) {
		throw new Error('Extension client request quota exceeded');
	}
	const operation = JSON.parse(encoded);
	if (typeof operation.operation !== 'string') throw new Error('Invalid extension client operation');
	const callId = ++nextCall;
	if (!Number.isSafeInteger(callId)) throw new Error('Client call identity exhausted');
	return new Promise((resolveCall, reject) => {
		calls.set(callId, { context: callContext, operation, sent: false, resolve: resolveCall, reject });
		pumpClientCalls();
	});
}
function pumpClientCalls() {
	if (!['activating', 'active'].includes(phase)) return;
	// Backpressure matches the shared process limit; queued calls retain the same fence.
	for (const [callId, call] of calls) {
		if (sentCalls >= 32) break;
		if (call.sent) continue;
		call.sent = true;
		sentCalls++;
		void send({ context: call.context, callId, operation: call.operation }).catch(error => {
			if (!calls.delete(callId)) return;
			sentCalls--;
			call.reject(error);
			pumpClientCalls();
		});
	}
}
Object.defineProperty(globalThis, '__ashBackgroundRequest', {
	value(encoded) {
		if (!['activating', 'active'].includes(phase) || !identity) throw new Error('Extension activation is no longer active');
		return clientRequest({ protocolVersion: 1, ...identity }, encoded);
	}
});

// Synchronous public hooks preserve Node's CJS/ESM resolution and cache. Only the
// author API is substituted; builtins and package modules stay Node-owned.
const facadeURL = new URL('./ash.mjs', import.meta.url).href;
const apiModule = '@ash/sdk';
const apiURL = 'ash:sdk';
let apiSource;
const hooks = registerHooks({
	resolve(specifier, ctx, next) {
		if (specifier === '@ash/extension' || specifier === '@ash/extension/browser') throw new Error('Use the public @ash/sdk extension API');
		if (specifier === '@ash/sdk' || specifier === 'vscode') {
			if (specifier !== apiModule) throw new Error(`The ${specifier} API is unavailable in an Ash extension`);
			if (!apiSource) throw new Error('Extension API is not initialized');
			return { url: apiURL, shortCircuit: true };
		}
		return next(specifier, ctx);
	},
	load(url, ctx, next) {
		if (url === apiURL) return { format: 'module', source: apiSource, shortCircuit: true };
		return next(url, ctx);
	},
});
const { createApi } = await import(facadeURL);
async function dispatch(frame) {
	const ctx = context(frame);
	let success;
	try {
		switch (frame.method) {
			case 'initialize':
				if (phase !== 'new' || frame.params?.extensionId !== extensionId || frame.params?.runtimeApiVersion !== 1) throw new Error('Invalid initialization');
				applyEnvironment(frame.params.environment);
				identity = { incarnation: ctx.incarnation, activationGeneration: ctx.activationGeneration };
				phase = 'initialized';
				success = { result: 'initialized', body: { protocolVersion: 1, runtimeApiVersion: 1 } };
				break;
			case 'activate': {
				if (phase !== 'initialized' || frame.params?.extensionId !== extensionId || !frame.params.initialization) throw new Error('Invalid activation');
				phase = 'activating';
				const publicContext = runtime.beginActivation(extensionId);
				bridge = createApi({
					commands: manifest.contributes?.commands ?? [], debuggers: manifest.contributes?.debuggers ?? [],
					extensionId: `${manifest.publisher}.${manifest.name}`, extensionPath: root, pathSeparator: sep, manifest,
					localization: {
						...loadLocalization(frame.params.initialization.language ?? 'en'),
						package: loadPackageMessages(frame.params.initialization.language ?? 'en'),
					},
				}, frame.params.initialization, loadLocalization);
				Object.defineProperty(globalThis, '__ashExtensionApi', { value: bridge.api });
				apiSource = `const api = globalThis.__ashExtensionApi; export default api; export {api as 'module.exports'};\n`
					+ Object.keys(bridge.api).map(key => `export const ${key} = api[${JSON.stringify(key)}];`).join('\n');
				extension = await import(pathToFileURL(entry).href);
				const implementation = extension.default ?? extension;
				if (typeof implementation.activate !== 'function') throw new Error('Extension has no activate function');
				await bridge.activate(publicContext, implementation.activate, implementation, frame.params.capabilities);
				const registrations = JSON.parse(runtime.sealActivation());
				phase = 'active';
				success = { result: 'activated', body: { registrations } };
				break;
			}
			case 'invoke': {
				if (phase !== 'active' || frame.params?.extensionId !== extensionId) throw new Error('Extension is not active');
				if (!Number.isSafeInteger(frame.params.deadlineUnixMillis) || frame.params.deadlineUnixMillis <= Date.now()) {
					throw Object.assign(new Error('Invocation deadline expired'), { code: 'deadlineExceeded' });
				}
				const owned = { context: ctx, cancelled: false };
				active.set(ctx.requestId, owned);
				try {
					const payload = await invocation.run(ctx, () => runtime.invoke(frame.params.registrationId,
						JSON.stringify(frame.params.payload), ctx.requestId, frame.params.operation, frame.params.registrationGeneration, frame.params.deadlineUnixMillis));
					success = { result: 'invoked', body: { payload: JSON.parse(payload) } };
				} finally {
					active.delete(ctx.requestId);
					failCalls(ctx.requestId, 'Invocation has returned');
				}
				break;
			}
			case 'cancel': {
				const id = frame.params?.targetRequestId;
				if (!Number.isSafeInteger(id) || id < 1 || !['caller', 'deadline', 'authorityRevoked', 'shutdown'].includes(frame.params?.reason)
					|| Object.keys(frame.params).some(key => !['targetRequestId', 'reason'].includes(key))) throw new Error('Invalid cancellation target');
				const owned = active.get(id);
				if (owned) owned.cancelled = true;
				failCalls(id, 'Invocation was cancelled', frame.params.reason === 'deadline' ? 'deadlineExceeded' : 'cancelled');
				runtime.cancel(id);
				success = { result: 'cancelled' };
				break;
			}
			case 'ping': success = { result: 'pong' }; break;
			case 'deactivate':
			case 'shutdown':
				if (!stopping) stopping = (async () => {
					phase = 'stopping';
					failCalls(undefined, 'Extension is stopping');
					for (const [id, owned] of active) { owned.cancelled = true; runtime.cancel(id); failCalls(id, 'Extension is stopping'); }
					bridge?.deactivate();
					const implementation = extension?.default ?? extension;
					await runtime.deactivate(() => implementation?.deactivate?.());
					hooks.deregister();
					phase = 'disposed';
				})();
				await stopping;
				success = { result: frame.method === 'shutdown' ? 'shutdown' : 'deactivated' };
				break;
			default: throw new Error('Unsupported host method');
		}
		await send({ ...ctx, status: 'success', body: success });
		if (frame.method === 'shutdown') process.exit(0);
	} catch (error) {
		// The private development console can display the stack. Only a bounded
		// failure crosses the public protocol.
		const cancellation = error?.code === 'cancelled' || error?.code === 'deadlineExceeded';
		if (!cancellation) reportExtensionError(error);
		await send({ ...ctx, status: 'failure', body: { code: frame.method === 'activate' ? 'activationFailed' : cancellation ? error.code : 'internal', message: 'Extension host operation failed' } });
	}
}
function receive(frame) {
	if (frame.context && frame.callId !== undefined) {
		const call = calls.get(frame.callId);
		if (!call && same(retiredCalls.get(frame.callId), frame.context)) {
			retiredCalls.delete(frame.callId);
			return; // Revocation already rejected this call; its late reply has no authority.
		}
		if (!call || !same(call.context, frame.context)) throw new Error('Unknown extension client response');
		calls.delete(frame.callId);
		if (!call.sent) throw new Error('Response preceded client request');
		sentCalls--;
		pumpClientCalls();
		if (frame.outcome?.Ok) call.resolve(JSON.stringify(frame.outcome.Ok));
		else if (frame.outcome?.Err) call.reject(Object.assign(new Error(frame.outcome.Err.message), { code: frame.outcome.Err.code }));
		else throw new Error('Invalid extension client response');
		return;
	}
	const ctx = context(frame);
	if (ctx.protocolVersion !== 1 || ![ctx.requestId, ctx.incarnation, ctx.activationGeneration].every(value => Number.isSafeInteger(value) && value > 0)
		|| seen.has(ctx.requestId) || seen.size >= 1000000 || (identity && (ctx.incarnation !== identity.incarnation || ctx.activationGeneration !== identity.activationGeneration))) {
		throw new Error('Invalid extension request identity');
	}
	seen.add(ctx.requestId);
	void dispatch(frame);
}
let buffered = Buffer.alloc(0);
control.on('data', bytes => {
	try {
		buffered = Buffer.concat([buffered, bytes]);
		let end;
		while ((end = buffered.indexOf(10)) !== -1) {
			if (end > maximumFrame) throw new Error('Host input frame quota exceeded');
			const line = buffered.subarray(0, end);
			buffered = buffered.subarray(end + 1);
			receive(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line)));
		}
		if (buffered.length > maximumFrame) throw new Error('Host input frame quota exceeded');
	} catch (error) {
		process.stderr.write(String(error) + '\n');
		process.exit(1);
	}
});
// Parent transport closure revokes the incarnation, including extensions retaining timers.
control.on('end', () => process.exit(0));
control.on('close', () => process.exit(0));
