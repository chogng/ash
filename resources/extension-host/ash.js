import { createSCMApi } from './scm.js';
import { languages as ashLanguages, workspace as ashWorkspace, window as ashWindow, tasks as ashTasks, terminals as ashTerminals, speech as ashSpeech, debug as ashDebug, __runtime as ashRuntime, CancellationTokenSource, ResolvedAuthority, ManagedResolvedAuthority, RemoteAuthorityResolverError } from './host.mjs';

// This is the public editor contract inside the supervised process. Editor models and UI
// remain with the initiating client; this module owns only extension callback lifetimes.
export function createApi(configuration, initialization, loadPackageLocalization) {
	let localization = initialization?.localization ?? configuration.localization;
	if (localization?.package) {
		const visit = value => {
			if (typeof value === 'string') return value.replace(/^%(.+)%$/, (text, key) => localization.package[key] ?? text);
			if (Array.isArray(value)) return value.map(visit);
			if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, visit(entry)]));
			return value;
		};
		configuration = { ...configuration, commands: visit(configuration.commands), manifest: visit(configuration.manifest) };
	}
	const terminalContribution = configuration.manifest?.contributes?.terminal;
	if (terminalContribution !== undefined && (!terminalContribution || typeof terminalContribution !== 'object' || Array.isArray(terminalContribution))) throw new TypeError('Invalid terminal contributions');
	const declaredProfiles = terminalContribution?.profiles;
	const legacyProfiles = configuration.manifest?.contributes?.terminalProfiles;
	if (declaredProfiles !== undefined && legacyProfiles !== undefined) throw new TypeError('Conflicting terminal profile declarations');
	const terminalProfiles = declaredProfiles ?? legacyProfiles ?? [];
	if (!Array.isArray(terminalProfiles) || terminalProfiles.length > 128) throw new TypeError('Invalid terminal profile declarations');
	const titles = new Map();
	if (!Array.isArray(configuration.commands)) throw new TypeError('Invalid command contributions');
	for (const entry of configuration.commands) {
		if (typeof entry.command !== 'string' || !entry.command || typeof entry.title !== 'string' || !entry.title || titles.has(entry.command)) {
			throw new TypeError('Invalid command contribution');
		}
		titles.set(entry.command, entry.title);
	}
	const pending = new Map();
	let subscriptions;
	const environmentMutators = new Map();
	const environmentDescriptions = new Map();
	let environmentPersistent = true;
	let environmentAdmitted = false;
	let speechAdmitted = false;
	let imageEditorAdmitted = false;
	let modAdmitted = false;
	let canvasAdmitted = false;
	let canvasRegistrationGeneration = 0;
	const canvasRegistrations = new Map();
	const chatContextRegistrations = new Map();
	let chatContextGeneration = 0;
	const chatSessions = new Set();
	let chatSessionGeneration = 0;
	let dataChannelAdmitted = false;
	let treeAdmitted = false;
	let terminalLinksAdmitted = false;
	let terminalCompletionsAdmitted = false;
	let terminalQuickFixesAdmitted = false;
	function requireEnvironmentCapability() {
		if (!environmentAdmitted) throw new Error('Terminal environment collections require the admitted terminal provider capability');
	}
	function environmentCollection(scope) {
		const scopeId = scope?.workspaceFolder?.uri.toString() ?? '';
		const entries = () => [...environmentMutators.values()].filter(entry => (entry.scope?.workspaceFolder?.uri.toString() ?? '') === scopeId);
		const key = variable => JSON.stringify([scopeId, variable]);
		const view = Object.freeze({
			get persistent() { return environmentPersistent; },
			set persistent(value) {
				requireEnvironmentCapability();
				if (typeof value !== 'boolean') throw new TypeError('Environment collection persistence must be a boolean');
				environmentPersistent = value;
			},
			get description() { return environmentDescriptions.get(scopeId)?.description; },
			set description(value) {
				requireEnvironmentCapability();
				if (value !== undefined && (typeof value !== 'string' || value.length > 32768 || value.includes('\0'))) throw new TypeError('Invalid terminal environment description');
				if (value === undefined) environmentDescriptions.delete(scopeId);
				else environmentDescriptions.set(scopeId, { description: value, ...(scope ? { scope } : {}) });
			},
			replace(variable, value, options) { setEnvironmentMutator(key(variable), variable, value, 1, scope, options); },
			append(variable, value, options) { setEnvironmentMutator(key(variable), variable, value, 2, scope, options); },
			prepend(variable, value, options) { setEnvironmentMutator(key(variable), variable, value, 3, scope, options); },
			get(variable) { return environmentMutators.get(key(variable)); },
			delete(variable) { requireEnvironmentCapability(); environmentMutators.delete(key(variable)); },
			clear() { requireEnvironmentCapability(); for (const entry of entries()) environmentMutators.delete(key(entry.variable)); },
			forEach(callback, thisArg) { for (const entry of entries()) callback.call(thisArg, entry.variable, entry, view); },
			[Symbol.iterator]() { return entries().map(entry => [entry.variable, entry])[Symbol.iterator](); },
			getScoped(scope) {
				requireEnvironmentCapability();
				if (scope === undefined || scope.workspaceFolder === undefined) return environmentVariableCollection;
				const folder = scope.workspaceFolder;
				if (!folder || !(folder.uri instanceof Uri) || typeof folder.name !== 'string' || !folder.name || !Number.isSafeInteger(folder.index) || folder.index < 0) throw new TypeError('Invalid terminal environment scope');
				return environmentCollection(Object.freeze({ workspaceFolder: Object.freeze({ uri: folder.uri, name: folder.name, index: folder.index }) }));
			},
		});
		return view;
	}
	const environmentVariableCollection = environmentCollection();
	function setEnvironmentMutator(key, variable, value, type, scope, options = { applyAtProcessCreation: true }) {
		requireEnvironmentCapability();
		if (typeof variable !== 'string' || !variable || variable.length > 32768 || /[=\0]/.test(variable) || typeof value !== 'string' || value.length > 32768 || value.includes('\0')) throw new TypeError('Invalid terminal environment mutator');
		if (!environmentMutators.has(key) && environmentMutators.size >= 1024) throw new RangeError('Terminal environment collection quota exceeded');
		if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => !['applyAtProcessCreation', 'applyAtShellIntegration'].includes(key)) || Object.values(options).some(value => value !== undefined && typeof value !== 'boolean')) throw new TypeError('Invalid terminal environment mutator');
		environmentMutators.set(key, Object.freeze({ variable, value, type, options: Object.freeze({ ...options }), ...(scope ? { scope } : {}) }));
	}
	function snapshotEnvironment() {
		const entries = [...environmentMutators.values()];
		const used = new Set(entries.filter(entry => !entry.scope).map(entry => entry.variable));
		return {
			persistent: environmentPersistent,
			map: entries.map((entry, index) => {
				let key = entry.variable;
				if (entry.scope) {
					key = `scope:${index}`;
					while (used.has(key)) key += '#';
					used.add(key);
				}
				return [key, entry];
			}),
			descriptionMap: [...environmentDescriptions],
		};
	}
	let providerSequence = 0;
	let activeEditor;
	const editorContexts = new Map();
	const workspaceEdits = new WeakMap();
	const customPanels = new Map();
	const webviewAssets = new Set();
	const documents = new Map();
	// Live documents can change during an await; diagnostic versions belong to the invocation's reads.
	const observedDocuments = new Map();
	const documentListeners = { open: new Set(), change: new Set(), close: new Set() };
	let documentRegistration;
	let collectionSequence = 0;
	const statusItems = new Map();
	const statusFlushes = new Set();
	let statusSequence = 0;
	let statusRevision = 1;
	let statusActive = false;
	let activationPromise;
	let activationExports;
	let statusDisposed = false;
	const statusRegistrationId = 'ash.statusBar';
	const taskTypes = new Set();
	const fetchedTaskIds = new WeakMap();
	const fetchedTaskSnapshots = new WeakMap();
	// Execution provenance survives a public Task copy without moving the
	// provider's callback or retaining the fetched Task.
	const fetchedCustomExecutions = new WeakMap();
	const taskProblemRevealModes = new WeakMap();
	const taskTerminalGroups = new WeakMap();
	const providedTaskIds = new WeakMap();
	let providedTaskSequence = 0;
	const providedCustomExecutions = new Map();
	const taskExecutionHandles = new Map();
	const activeTaskExecutions = new Map();
	const pendingTaskExecutions = new Map();
	const taskListeners = { start: new Set(), end: new Set(), processStart: new Set(), processEnd: new Set() };
	let taskEventRegistration;
	let taskSnapshotSequence = 0;
	let taskEventSequence = 0;
	const taskStateSequences = new Map();
	const debuggerTypes = new Set((configuration.debuggers ?? []).map(value => value.type));
	const registeredDebuggerTypes = new Set();
	const debugSessions = new Map();
	const debugListeners = { start: new Set(), end: new Set(), active: new Set(), custom: new Set(), breakpoints: new Set(), stackItem: new Set() };
	let debugEventRegistration;
	let debugSequence = -1;
	let activeDebugSession;
	let activeStackItem;
	const debugBreakpoints = new Map();
	const breakpointStates = new WeakMap();
	let breakpointSequence = 0;

	function debugSession(value) {
		if (typeof value?.id !== 'string' || typeof value.type !== 'string' || typeof value.name !== 'string' || !value.configuration || typeof value.configuration !== 'object') throw new TypeError('Invalid debug session snapshot');
		let entry = debugSessions.get(value.id);
		if (!entry) {
			entry = { value, handle: undefined, parent: debugSessions.get(value.parentSessionId)?.handle };
			entry.handle = Object.freeze({
				id: value.id,
				get type() { return entry.value.type; },
				get parentSession() { return entry.value.parentSessionId == null ? undefined : entry.parent ??= debugSessions.get(entry.value.parentSessionId)?.handle; },
				get name() { return entry.value.name; },
				set name(name) {
					if (typeof name !== 'string' || name.length > 32768 || name.includes('\0')) throw new TypeError('Invalid debug session name');
					serviceOwner();
					entry.value = { ...entry.value, name };
					void request({ operation: 'setDebugSessionName', sessionId: value.id, name }, 'done');
				},
				get configuration() { return entry.value.configuration; },
				get workspaceFolder() {
					const folder = entry.value.workspaceFolder;
					return folder === null ? undefined : { uri: Uri.parse(folder.uri), name: folder.name, index: folder.index };
				},
				getDebugProtocolBreakpoint(breakpoint) {
					if (!(breakpoint instanceof Breakpoint)) throw new TypeError('Invalid debug breakpoint');
					return request({ operation: 'getDebugProtocolBreakpoint', sessionId: value.id, breakpointId: breakpoint.id }, 'debugResponse').then(result => result.hasBody ? result.value : undefined);
				},
				customRequest(command, args) {
					if (typeof command !== 'string' || !command || command.length > 256 || command.includes('\0')) throw new TypeError('Invalid Debug Adapter command');
					return request({ operation: 'debugCustomRequest', sessionId: value.id, command, arguments: args === undefined ? null : args, hasArguments: args !== undefined }, 'debugResponse').then(result => result.hasBody ? result.value : undefined);
				},
			});
			debugSessions.set(value.id, entry);
		} else entry.value = value;
		return entry.handle;
	}

	function listenDebug(kind, listener, thisArg, disposables) {
		if (typeof listener !== 'function') throw new TypeError('Debug event requires a listener');
		ensureDebugEvents();
		const entry = { listener, thisArg };
		debugListeners[kind].add(entry);
		const disposable = new Disposable(() => debugListeners[kind].delete(entry));
		disposables?.push(disposable);
		return disposable;
	}

	function ensureDebugEvents() {
		if (debugEventRegistration) return;
		debugEventRegistration = ashDebug.registerDebugEvents('ash.debug.events', (_context, event) => invoke(async () => {
			if (!Number.isSafeInteger(event?.sequence) || event.sequence < 0) throw new TypeError('Invalid debug event sequence');
			if (event.sequence < debugSequence) return;
			debugSequence = event.sequence;
			if (event.type === 'snapshot') {
				if (!Array.isArray(event.sessions) || !Array.isArray(event.breakpoints)) throw new TypeError('Invalid debug snapshot');
				await applyBreakpointChanges(event.breakpoints, [...debugBreakpoints.values()].filter(point => !event.breakpoints.some(value => value.id === point.id)).map(encodeBreakpoint), []);
				const retained = new Set(event.sessions.map(value => { debugSession(value); return value.id; }));
				for (const id of debugSessions.keys()) if (!retained.has(id)) debugSessions.delete(id);
				activeDebugSession = event.activeSession === null ? undefined : debugSessions.get(event.activeSession)?.handle;
				await updateActiveStackItem(event.activeStackItem);
				return;
			}
			if (event.type === 'stackItem') { await updateActiveStackItem(event.item); return; }
			if (event.type === 'name') { debugSession(event.session); return; }
			if (event.type === 'breakpoints') { await applyBreakpointChanges(event.added, event.removed, event.changed); return; }
			if (!Object.hasOwn(debugListeners, event.type)) throw new TypeError('Invalid debug event');
			const session = event.session === null ? undefined : debugSession(event.session);
			if (event.type === 'active') activeDebugSession = session;
			const value = event.type === 'custom' ? { session, event: event.event, body: event.hasBody ? event.body : undefined } : session;
			try {
				await Promise.all([...debugListeners[event.type]].map(async entry => entry.listener.call(entry.thisArg, value)));
			} finally {
				if (event.type === 'end') debugSessions.delete(event.session.id);
			}
		}));
		subscriptions.push(debugEventRegistration);
	}

	async function updateActiveStackItem(value) {
		let item;
		if (value !== undefined && value !== null) {
			if (!['thread', 'frame'].includes(value.kind) || !Number.isSafeInteger(value.threadId) || value.kind === 'frame' && !Number.isSafeInteger(value.frameId)) throw new TypeError('Invalid active debug stack item');
			const session = debugSession(value.session);
			if (activeStackItem?.session === session && activeStackItem.threadId === value.threadId && (activeStackItem instanceof DebugStackFrame ? activeStackItem.frameId : undefined) === (value.kind === 'frame' ? value.frameId : undefined)) return;
			item = value.kind === 'frame' ? new DebugStackFrame(session, value.threadId, value.frameId) : new DebugThread(session, value.threadId);
		}
		if (item === activeStackItem) return;
		activeStackItem = item;
		await Promise.all([...debugListeners.stackItem].map(async entry => entry.listener.call(entry.thisArg, item)));
	}

	function encodeBreakpoint(point) {
		if (!(point instanceof SourceBreakpoint) && !(point instanceof FunctionBreakpoint)) throw new TypeError('Unsupported breakpoint type');
		const state = breakpointStates.get(point);
		return {
			id: point.id, enabled: point.enabled,
			...(point instanceof SourceBreakpoint ? { kind: 'source', uri: point.location.uri.toString(), line: point.location.range.start.line, column: state.column === null ? null : point.location.range.start.character } : { kind: 'function', name: point.functionName }),
			...(point.condition === undefined ? {} : { condition: point.condition }),
			...(point.hitCondition === undefined ? {} : { hitCondition: point.hitCondition }),
			...(point.logMessage === undefined ? {} : { logMessage: point.logMessage }),
		};
	}

	function decodeBreakpoint(value) {
		if (typeof value?.id !== 'string' || typeof value.enabled !== 'boolean' || !['source', 'function'].includes(value.kind)) throw new TypeError('Invalid breakpoint snapshot');
		const previous = debugBreakpoints.get(value.id);
		const point = previous ?? (value.kind === 'source'
			? new SourceBreakpoint(new Location(Uri.parse(value.uri), new Position(value.line, value.column ?? 0)), value.enabled, value.condition, value.hitCondition, value.logMessage)
			: new FunctionBreakpoint(value.name, value.enabled, value.condition, value.hitCondition, value.logMessage));
		breakpointStates.set(point, { ...value, location: value.kind === 'source' ? new Location(Uri.parse(value.uri), new Position(value.line, value.column ?? 0)) : undefined });
		return point;
	}

	async function applyBreakpointChanges(additions, removals, changes) {
		if (![additions, removals, changes].every(Array.isArray)) throw new TypeError('Invalid breakpoint change');
		const added = [], removed = [], changed = [];
		for (const value of removals) {
			const point = debugBreakpoints.get(value.id);
			if (point) { debugBreakpoints.delete(value.id); removed.push(point); }
		}
		for (const value of [...additions, ...changes]) {
			const previous = debugBreakpoints.get(value.id);
			const before = previous && JSON.stringify(encodeBreakpoint(previous));
			const point = decodeBreakpoint(value);
			debugBreakpoints.set(value.id, point);
			if (!previous) added.push(point);
			else if (before !== JSON.stringify(encodeBreakpoint(point))) changed.push(point);
		}
		if (added.length || removed.length || changed.length) {
			const event = Object.freeze({ added: Object.freeze(added), removed: Object.freeze(removed), changed: Object.freeze(changed) });
			await Promise.all([...debugListeners.breakpoints].map(entry => entry.listener.call(entry.thisArg, event)));
		}
	}

	function changeBreakpoints(points, remove) {
		if (!Array.isArray(points)) throw new TypeError('Breakpoints must be an array');
		// Validate the complete batch before publishing its local public handles.
		const values = points.map(encodeBreakpoint);
		const owned = serviceOwner();
		ensureDebugEvents();
		const added = [], removed = [];
		for (const point of points) {
			if (remove) { const current = debugBreakpoints.get(point.id); if (current) { removed.push(current); debugBreakpoints.delete(point.id); } }
			else if (!debugBreakpoints.has(point.id)) { debugBreakpoints.set(point.id, point); added.push(point); }
		}
		const changes = added.length || removed.length
			? Promise.all([...debugListeners.breakpoints].map(entry => entry.listener.call(entry.thisArg, Object.freeze({ added: Object.freeze(added), removed: Object.freeze(removed), changed: Object.freeze([]) }))))
			: Promise.resolve();
		owned?.push(changes);
		void request(remove ? { operation: 'removeDebugBreakpoints', breakpointIds: values.map(value => value.id) } : { operation: 'addDebugBreakpoints', breakpoints: values }, 'done');
	}

	class ProcessExecution {
		constructor(process, argsOrOptions = [], options) {
			this.process = process;
			this.args = Array.isArray(argsOrOptions) ? argsOrOptions : [];
			this.options = Array.isArray(argsOrOptions) ? options : argsOrOptions;
		}
	}
	class ShellExecution {
		constructor(command, argsOrOptions, options) {
			if (Array.isArray(argsOrOptions)) {
				this.command = command;
				this.args = argsOrOptions;
				this.options = options;
			} else {
				if (typeof command !== 'string' || options !== undefined) throw new TypeError('ShellExecution requires a command line or a command and arguments');
				this.commandLine = command;
				this.options = argsOrOptions;
			}
		}
	}
	class CustomExecution { constructor(callback) { if (typeof callback !== 'function') throw new TypeError('CustomExecution requires a callback'); this.callback = callback; } }
	class EventEmitter {
		constructor() {
			this.listeners = new Set();
			this.event = (listener, thisArg, disposables) => {
				const entry = { listener, thisArg }; this.listeners.add(entry);
				const disposable = new Disposable(() => this.listeners.delete(entry));
				disposables?.push(disposable); return disposable;
			};
		}
		fire(value) { for (const entry of [...this.listeners]) entry.listener.call(entry.thisArg, value); }
		dispose() { this.listeners.clear(); }
	}
	class Task {
		constructor(definition, scopeOrName, nameOrSource, sourceOrExecution, executionOrMatchers, problemMatchers = []) {
			this.definition = definition;
			if (typeof scopeOrName === 'string') {
				this.name = scopeOrName; this.source = nameOrSource; this.execution = sourceOrExecution; this.problemMatchers = executionOrMatchers ?? [];
			} else {
				this.scope = scopeOrName; this.name = nameOrSource; this.source = sourceOrExecution; this.execution = executionOrMatchers; this.problemMatchers = problemMatchers;
			}
			this.problemMatchers = typeof this.problemMatchers === 'string' ? [this.problemMatchers] : this.problemMatchers;
			this.isBackground = false;
			this.presentationOptions = {};
			this.runOptions = {};
		}
	}
	class TaskGroup {
		constructor(id, label, isDefault) {
			if (typeof id !== 'string' || typeof label !== 'string') throw new TypeError('TaskGroup requires an ID and label');
			Object.defineProperties(this, { id: { value: id, enumerable: true }, isDefault: { value: isDefault, enumerable: true } });
			this.label = label;
		}
		static Build = new TaskGroup('build', 'Build');
		static Test = new TaskGroup('test', 'Test');
		static Clean = new TaskGroup('clean', 'Clean');
		static Rebuild = new TaskGroup('rebuild', 'Rebuild');
	}
	class DebugAdapterExecutable {
		constructor(command, args = [], options) { this.command = command; this.args = args; this.options = options; }
	}
	class DebugThread {
		constructor(session, threadId) { this.session = session; this.threadId = threadId; Object.freeze(this); }
	}
	class DebugStackFrame {
		constructor(session, threadId, frameId) { this.session = session; this.threadId = threadId; this.frameId = frameId; Object.freeze(this); }
	}
	class DebugAdapterInlineImplementation {
		constructor(implementation) { this.implementation = implementation; }
	}
	class DebugAdapterServer {
		constructor(port, host) {
			if (!Number.isInteger(port) || port < 1 || port > 65535 || host !== undefined && (typeof host !== 'string' || !host.trim() || host.length > 256 || host.includes('\0'))) { throw new TypeError('Invalid Debug Adapter server'); }
			this.port = port; this.host = host;
		}
	}
	class DebugAdapterNamedPipeServer {
		constructor(path) {
			if (typeof path !== 'string' || !path || path.length > 32768 || path.includes('\0')) { throw new TypeError('Invalid Debug Adapter named pipe'); }
			this.path = path;
		}
	}
	const TaskPanelKind = Object.freeze({ Shared: 1, Dedicated: 2, New: 3 });
	const TaskRevealKind = Object.freeze({ Always: 1, Silent: 2, Never: 3 });
	const taskPanelNames = ['shared', 'dedicated', 'new'];
	const taskRevealNames = ['always', 'silent', 'never'];
	function encodeTaskPresentationOptions(options) {
		if (options === undefined) return undefined;
		if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('Invalid Task presentationOptions');
		if (Object.keys(options).some(key => !['echo', 'showReuseMessage', 'panel', 'clear', 'reveal', 'focus', 'close'].includes(key))) return unsupported('Task presentation options');
		if (options.panel !== undefined && !Object.values(TaskPanelKind).includes(options.panel)
			|| options.reveal !== undefined && !Object.values(TaskRevealKind).includes(options.reveal)
			|| ['echo', 'showReuseMessage', 'clear', 'focus', 'close'].some(key => options[key] !== undefined && typeof options[key] !== 'boolean')) throw new TypeError('Invalid Task presentationOptions');
		const presentation = {
			...(options.echo === undefined ? {} : { echo: options.echo }),
			...(options.showReuseMessage === undefined ? {} : { showReuseMessage: options.showReuseMessage }),
			...(options.panel === undefined ? {} : { panel: taskPanelNames[options.panel - 1] }),
			...(options.reveal === undefined ? {} : { reveal: taskRevealNames[options.reveal - 1] }),
			...(options.focus === undefined ? {} : { focus: options.focus }),
			...(options.clear === undefined ? {} : { clear: options.clear }),
			...(options.close === undefined ? {} : { close: options.close }),
		};
		return Object.keys(presentation).length ? presentation : undefined;
	}
	function encodeTask(task, id, customExecutions, fetchedCustomExecution) {
		if (!(task instanceof Task) || typeof task.definition?.type !== 'string') throw new TypeError('Task requires a TaskDefinition');
		let presentation = encodeTaskPresentationOptions(task.presentationOptions);
		// revealProblems belongs to tasks.json, not the public TaskPresentationOptions.
		// Editing a fetched Task must retain this configuration-only policy even
		// when its catalog identity becomes an explicit execution identity.
		const revealProblems = taskProblemRevealModes.get(task);
		if (revealProblems !== undefined) presentation = { ...presentation, revealProblems };
		const terminalGroup = taskTerminalGroups.get(task);
		if (terminalGroup !== undefined) presentation = { ...presentation, group: terminalGroup };
		const runOptions = task.runOptions;
		if (runOptions !== undefined && (!runOptions || typeof runOptions !== 'object' || Array.isArray(runOptions) || Object.keys(runOptions).some(key => key !== 'reevaluateOnRerun') || runOptions.reevaluateOnRerun !== undefined && typeof runOptions.reevaluateOnRerun !== 'boolean')) {
			throw new TypeError('Invalid Task runOptions');
		}
		const execution = task.execution;
		if (execution instanceof CustomExecution) {
			if (execution === fetchedCustomExecution && typeof execution.callback !== 'function') customExecutions.delete(id);
			else {
				if (typeof execution.callback !== 'function') return unsupported('CustomExecution copied from another task owner');
				customExecutions.set(id, execution);
			}
		}
		else customExecutions.delete(id);
		let descriptor;
		if (execution instanceof ProcessExecution) {
			descriptor = { type: 'process', program: execution.process, args: execution.args };
		} else if (execution instanceof ShellExecution) {
			const options = execution.options;
			const shellOptions = options && { ...(options.executable === undefined ? {} : { executable: options.executable }), ...(options.shellArgs === undefined ? {} : { shellArgs: options.shellArgs }), ...(options.shellQuoting === undefined ? {} : { shellQuoting: options.shellQuoting }) };
			descriptor = { type: 'shell', ...(execution.commandLine === undefined ? { command: execution.command, args: execution.args } : { commandLine: execution.commandLine }), ...(shellOptions && Object.keys(shellOptions).length ? { options: shellOptions } : {}) };
		} else if (execution instanceof CustomExecution) {
			descriptor = { type: 'custom', id };
		} else if (execution !== undefined) {
			return unsupported('Task execution');
		}
		const scope = typeof task.scope === 'number' ? task.scope : task.scope?.uri ? { uri: task.scope.uri.toString() } : undefined;
		const group = ['build', 'test', 'clean', 'rebuild'].includes(task.group?.id) ? task.group.id : 'other';
		return {
			id, label: task.name, source: task.source, group, definition: task.definition,
			...(presentation === undefined ? {} : { presentation }),
			...(runOptions === undefined ? {} : { runOptions }),
			...(scope === undefined ? {} : { scope }),
			...(task.group?.isDefault === undefined ? {} : { groupIsDefault: task.group.isDefault }),
			...(descriptor === undefined ? {} : { execution: descriptor }),
			problemMatchers: task.problemMatchers ?? [], isBackground: task.isBackground ?? false,
			...(task.detail === undefined ? {} : { detail: task.detail }),
			...(execution?.options?.cwd === undefined ? {} : { cwd: execution.options.cwd }),
			...(execution?.options?.env === undefined ? {} : { env: execution.options.env }),
		};
	}
	function decodeTask(value) {
		if (typeof value?.id !== 'string' || typeof value.name !== 'string' || typeof value.source !== 'string' || typeof value.definition?.type !== 'string') throw new TypeError('Invalid task snapshot');
		const scope = typeof value.scope === 'number' ? value.scope : Object.freeze({ uri: Uri.parse(value.scope.uri), name: value.scope.name, index: value.scope.index });
		const descriptor = value.execution;
		let execution;
		if (descriptor?.type === 'process') execution = new ProcessExecution(descriptor.program, descriptor.args, value.options);
		else if (descriptor?.type === 'shell') {
			const options = { ...value.options, ...descriptor.options };
			execution = descriptor.commandLine === undefined ? new ShellExecution(descriptor.command, descriptor.args, options) : new ShellExecution(descriptor.commandLine, options);
		} else if (descriptor?.type === 'custom') {
			// The callback remains with the canonical task's extension owner. Fetched
			// instances expose its public execution type and run through that task identity.
			execution = Object.create(CustomExecution.prototype);
		} else if (descriptor !== undefined) throw new TypeError('Invalid task execution snapshot');
		const task = new Task(value.definition, scope, value.name, value.source, execution, value.problemMatchers);
		if (value.presentation !== undefined) {
			const presentation = value.presentation;
			if (!presentation || typeof presentation !== 'object' || Array.isArray(presentation)
				|| Object.keys(presentation).some(key => !['echo', 'showReuseMessage', 'panel', 'clear', 'reveal', 'revealProblems', 'focus', 'close', 'group'].includes(key))
				|| presentation.group !== undefined && (typeof presentation.group !== 'string' || presentation.group.length > 256 || presentation.group.includes('\0'))
				|| presentation.panel !== undefined && !taskPanelNames.includes(presentation.panel)
				|| presentation.reveal !== undefined && !taskRevealNames.includes(presentation.reveal)
				|| presentation.revealProblems !== undefined && !['always', 'onProblem', 'never'].includes(presentation.revealProblems)
				|| ['echo', 'showReuseMessage', 'clear', 'focus', 'close'].some(key => presentation[key] !== undefined && typeof presentation[key] !== 'boolean')) throw new TypeError('Invalid Task presentation snapshot');
			task.presentationOptions = {
				...(presentation.echo === undefined ? {} : { echo: presentation.echo }),
				...(presentation.showReuseMessage === undefined ? {} : { showReuseMessage: presentation.showReuseMessage }),
				...(presentation.panel === undefined ? {} : { panel: taskPanelNames.indexOf(presentation.panel) + 1 }),
				...(presentation.reveal === undefined ? {} : { reveal: taskRevealNames.indexOf(presentation.reveal) + 1 }),
				...(presentation.focus === undefined ? {} : { focus: presentation.focus }),
				...(presentation.clear === undefined ? {} : { clear: presentation.clear }),
				...(presentation.close === undefined ? {} : { close: presentation.close }),
			};
			if (presentation.revealProblems !== undefined) taskProblemRevealModes.set(task, presentation.revealProblems);
			if (presentation.group !== undefined) taskTerminalGroups.set(task, presentation.group);
		}
		task.runOptions = value.runOptions === undefined ? {} : { ...value.runOptions };
		task.isBackground = value.isBackground;
		if (value.detail !== null) task.detail = value.detail;
		const group = [TaskGroup.Build, TaskGroup.Test, TaskGroup.Clean, TaskGroup.Rebuild].find(group => group.id === value.group);
		if (value.groupIsDefault !== undefined && typeof value.groupIsDefault !== 'boolean') throw new TypeError('Invalid TaskGroup default flag');
		if (group) task.group = value.groupIsDefault === undefined ? group : new TaskGroup(group.id, group.label, value.groupIsDefault);
		fetchedTaskIds.set(task, value.id);
		fetchedTaskSnapshots.set(task, { signature: taskFingerprint(task), execution, callback: execution?.callback });
		if (execution instanceof CustomExecution) fetchedCustomExecutions.set(execution, value.id);
		return task;
	}
	function taskFingerprint(task) {
		const execution = task.execution;
		return JSON.stringify({
			definition: task.definition, scope: task.scope, name: task.name, source: task.source,
			isBackground: task.isBackground, detail: task.detail, group: task.group?.id, groupIsDefault: task.group?.isDefault, problemMatchers: task.problemMatchers,
			presentationOptions: task.presentationOptions, runOptions: task.runOptions,
			execution: execution instanceof CustomExecution ? { type: 'custom' } : execution,
		});
	}
	function decodeTaskExecution(value, task, sequence = 0) {
		if (typeof value?.id !== 'string' || typeof value.active !== 'boolean') throw new TypeError('Invalid task execution snapshot');
		let execution = taskExecutionHandles.get(value.id);
		if (!execution) {
			execution = Object.freeze({ task: task ?? pendingTaskExecutions.get(value.task.clientTaskId ?? value.task.id)?.task ?? decodeTask(value.task), terminate() { void request({ operation: 'terminateTask', executionId: value.id }, 'done'); } });
			taskExecutionHandles.set(value.id, execution);
		}
		if (value.active && sequence >= Math.max(taskSnapshotSequence, taskStateSequences.get(value.id) ?? 0)) {
			activeTaskExecutions.set(value.id, execution);
			taskStateSequences.set(value.id, sequence);
		}
		return execution;
	}
	function applyTaskSnapshot(executions, sequence) {
		if (!Array.isArray(executions) || !Number.isSafeInteger(sequence) || sequence < 0) throw new TypeError('Invalid task execution snapshot');
		if (sequence < taskEventSequence || sequence < taskSnapshotSequence) return;
		taskSnapshotSequence = sequence;
		activeTaskExecutions.clear();
		taskStateSequences.clear();
		for (const execution of executions) decodeTaskExecution(execution, undefined, sequence);
		for (const [id, execution] of taskExecutionHandles) if (!activeTaskExecutions.has(id) && !pendingTaskExecutions.has(fetchedTaskIds.get(execution.task) ?? providedTaskIds.get(execution.task))) taskExecutionHandles.delete(id);
	}
	function listenTask(kind, listener, thisArg, disposables) {
		if (typeof listener !== 'function') throw new TypeError('Task event requires a listener');
		ensureTaskEvents();
		const entry = { listener, thisArg };
		taskListeners[kind].add(entry);
		const disposable = new Disposable(() => taskListeners[kind].delete(entry));
		disposables?.push(disposable);
		return disposable;
	}
	function ensureTaskEvents() {
		if (taskEventRegistration) return;
		taskEventRegistration = ashTasks.registerTaskEvents('ash.tasks.events', (_context, event) => invoke(async () => {
			if (!Number.isSafeInteger(event.sequence) || event.sequence < 0) throw new TypeError('Invalid task event sequence');
			if (event.type === 'snapshot') {
				applyTaskSnapshot(event.executions, event.sequence);
				return;
			}
			if (!Object.hasOwn(taskListeners, event.type)) throw new TypeError('Invalid task event');
			taskEventSequence = Math.max(taskEventSequence, event.sequence);
			const execution = decodeTaskExecution(event.execution, undefined, event.sequence);
			const content = event.type === 'processStart' ? { execution, processId: event.processId } : event.type === 'processEnd' ? { execution, exitCode: event.exitCode ?? undefined } : { execution };
			if (event.type === 'end') {
				activeTaskExecutions.delete(event.execution.id);
				// Retain an end fence only while executeTask can still return an older start snapshot.
				if (pendingTaskExecutions.has(event.execution.task.clientTaskId ?? event.execution.task.id)) taskStateSequences.set(event.execution.id, event.sequence);
				else taskStateSequences.delete(event.execution.id);
			}
			try {
				await Promise.all([...taskListeners[event.type]].map(async entry => entry.listener.call(entry.thisArg, content)));
			} finally {
				if (event.type === 'end' && !pendingTaskExecutions.has(event.execution.task.clientTaskId ?? event.execution.task.id)) taskExecutionHandles.delete(event.execution.id);
			}
		}), (_context, executionId, definition) => invoke(async () => {
			const execution = providedCustomExecutions.get(executionId);
			if (!execution) throw new Error('Custom Task execution has retired');
			return await execution.callback(definition);
		}));
		subscriptions.push(taskEventRegistration);
	}

	function statusSnapshot() {
		return { revision: statusRevision, entries: [...statusItems.values()].filter(item => item.visible).map(item => item.snapshot()) };
	}
	function statusChanged() {
		++statusRevision;
		if (!statusActive || statusDisposed || ashRuntime.isDisposed) return;
		const id = globalThis.__ashInvocation(false);
		const owned = serviceOwner();
		if (statusFlushes.has(id)) return;
		statusFlushes.add(id);
		// Coalesce synchronous property changes and keep the flush inside its originating invocation.
		const flush = Promise.resolve().then(async () => {
			statusFlushes.delete(id);
			await request({ operation: 'setStatusBarEntries', registrationId: statusRegistrationId, ...statusSnapshot() }, 'done');
		});
		owned?.push(flush);
		flush.catch(() => undefined);
	}
	function checkStatusUpdate() {
		if (statusActive && !statusDisposed && !ashRuntime.isDisposed) serviceOwner();
	}
	class StatusBarItem {
		#handle;
		#values = { text: '', name: undefined, tooltip: undefined, command: undefined, accessibilityInformation: undefined };
		#disposed = false;
		#visible = false;
		constructor(id, alignment, priority) {
			Object.defineProperties(this, { id: { value: id, enumerable: true }, alignment: { value: alignment, enumerable: true }, priority: { value: priority, enumerable: true } });
			this.#handle = `item.${++statusSequence}`;
			statusItems.set(this.#handle, this);
		}
		get visible() { return this.#visible; }
		get text() { return this.#values.text; }
		set text(value) { if (typeof value !== 'string' || value.length > 8192 || value.includes('\0')) throw new TypeError('Invalid status bar text'); this.set('text', value); }
		get name() { return this.#values.name; }
		set name(value) { if (value !== undefined && (typeof value !== 'string' || value.length > 8192 || value.includes('\0'))) throw new TypeError('Invalid status bar name'); this.set('name', value); }
		get color() { return unsupported('StatusBarItem.color'); }
		set color(_value) { return unsupported('StatusBarItem.color'); }
		get backgroundColor() { return unsupported('StatusBarItem.backgroundColor'); }
		set backgroundColor(_value) { return unsupported('StatusBarItem.backgroundColor'); }
		get tooltip() { return this.#values.tooltip; }
		set tooltip(value) { if (value !== undefined && typeof value !== 'string') return unsupported('StatusBarItem.tooltip MarkdownString'); if (value?.length > 8192 || value?.includes('\0')) throw new TypeError('Invalid status bar tooltip'); this.set('tooltip', value); }
		get command() { return this.#values.command; }
		set command(value) {
			if (value !== undefined && (typeof (typeof value === 'string' ? value : value?.command) !== 'string' || !(typeof value === 'string' ? value : value.command) || typeof value !== 'string' && value.arguments !== undefined && !Array.isArray(value.arguments))) throw new TypeError('Invalid status bar command');
			this.set('command', value);
		}
		get accessibilityInformation() { return this.#values.accessibilityInformation; }
		set accessibilityInformation(value) { if (value !== undefined && (typeof value?.label !== 'string' || value.label.length > 8192 || value.label.includes('\0'))) throw new TypeError('Invalid status bar accessibility information'); if (value?.role !== undefined && value.role !== 'button') return unsupported('StatusBarItem.accessibilityInformation.role'); this.set('accessibilityInformation', value); }
		set(key, value) { if (this.#disposed) return; if (this.#visible) checkStatusUpdate(); this.#values[key] = value; if (this.#visible) statusChanged(); }
		show() { if (this.#disposed || this.#visible) return; checkStatusUpdate(); this.#visible = true; statusChanged(); }
		hide() { if (!this.#visible) return; checkStatusUpdate(); this.#visible = false; statusChanged(); }
		dispose() {
			if (this.#disposed) return;
			this.hide();
			this.#disposed = true;
			statusItems.delete(this.#handle);
			// A retained, disposed public item must not keep its last command's argument graph alive.
			this.#values = { text: '', name: undefined, tooltip: undefined, command: undefined, accessibilityInformation: undefined };
		}
		snapshot() {
			const value = this.#values.command;
			const command = value === undefined ? null : { command: typeof value === 'string' ? value : value.command, arguments: typeof value === 'string' ? [] : value.arguments ?? [] };
			return { id: this.#handle, text: this.text, tooltip: this.tooltip ?? null, ariaLabel: this.accessibilityInformation?.label ?? this.name ?? null, alignment: this.alignment === 1 ? 'left' : 'right', priority: this.priority ?? 0, command };
		}
	}
	function createStatusBarItem(idOrAlignment, alignmentOrPriority, priority) {
		if (statusDisposed || ashRuntime.isDisposed) throw new Error('Extension is not active');
		const explicitId = typeof idOrAlignment === 'string';
		const id = explicitId ? idOrAlignment : configuration.extensionId;
		const alignment = (explicitId ? alignmentOrPriority : idOrAlignment) ?? 1;
		const order = explicitId ? priority : alignmentOrPriority;
		if (!id || id.length > 256 || ![1, 2].includes(alignment) || order !== undefined && !Number.isFinite(order)) throw new TypeError('Invalid status bar identity, alignment or priority');
		if (statusItems.size >= 128) throw new RangeError('Status bar item quota exceeded');
		return new StatusBarItem(id, alignment, order);
	}

	class WorkspaceEdit {
		constructor() { workspaceEdits.set(this, []); }
		replace(uri, range, newText) { workspaceEdits.get(this).push({ uri, range, newText }); }
		insert(uri, position, newText) { this.replace(uri, new Range(position, position), newText); }
		delete(uri, range) { this.replace(uri, range, ''); }
		set(uri, edits) { const entries = workspaceEdits.get(this); workspaceEdits.set(this, entries.filter(entry => entry.uri.toString() !== uri.toString())); for (const edit of edits ?? []) this.replace(uri, edit.range, edit.newText); }
		renameFile(oldUri, newUri, options = {}) { workspaceEdits.get(this).push({ oldUri, newUri, options }); }
		entries() { const entries = new Map(); for (const entry of workspaceEdits.get(this)) { if (!entry.uri) continue; const key = entry.uri.toString(); if (!entries.has(key)) entries.set(key, [entry.uri, []]); entries.get(key)[1].push(new api.TextEdit(entry.range, entry.newText)); } return [...entries.values()]; }
	}
	async function encodeWorkspaceEdit(edit) {
		if (!(edit instanceof WorkspaceEdit)) throw new TypeError('Provider must return a WorkspaceEdit');
		const entries = [];
		for (const value of workspaceEdits.get(edit)) {
			if (value.oldUri) { entries.push({ kind: 'rename', source: value.oldUri.toString(), target: value.newUri.toString(), existing: value.options.overwrite ? 'overwrite' : value.options.ignoreIfExists ? 'ignore' : 'error' }); continue; }
			const resource = value.uri.toString();
			let previous = entries.at(-1);
			if (previous?.resource !== resource) {
				const snapshot = documents.get(resource)?.value ?? await api.workspace.openTextDocument(value.uri);
				previous = { kind: 'textDocument', resource, expectedText: snapshot.getText(), edits: [] };
				entries.push(previous);
			}
			previous.edits.push({ range: value.range, text: value.newText });
		}
		return { entries };
	}
	function coordinates(value, outbound) {
		if (value instanceof Uri) return value.toString();
		if (Array.isArray(value)) return value.map(entry => coordinates(entry, outbound));
		if (!value || typeof value !== 'object') return value;
		const names = outbound ? { line: 'lineIndex', character: 'columnIndex', startLine: 'startLineIndex', endLine: 'endLineIndex' } : { lineIndex: 'line', columnIndex: 'character', startLineIndex: 'startLine', endLineIndex: 'endLine' };
		return Object.fromEntries(Object.entries(value).map(([key, entry]) => [names[key] ?? key, coordinates(entry, outbound)]));
	}
	function registerLanguageOperation(selector, operation, provider, method) {
		ensureDocumentEvents();
		const entries = (Array.isArray(selector) ? selector : [selector]).map(entry => typeof entry === 'string' ? entry : entry.language);
		if (entries.some(entry => typeof entry !== 'string') || typeof provider?.[method] !== 'function') throw new TypeError('Invalid language provider');
		const registration = ashRuntime.registerContribution({ kind: 'languageProvider', registrationId: `ash.${operation}.${++providerSequence}`, languageIds: entries, operations: [operation] }, operation, (call, payload) => invoke(async () => {
			const request = coordinates(payload, false);
			const snapshot = operation === 'workspaceSymbols' ? undefined : document({ uri: payload.resource, ...payload });
			const point = request.position && new Position(request.position.line, request.position.character);
			const token = call.cancellationToken;
			let result;
			if (operation === 'workspaceSymbols') result = await provider[method](request.query, token);
			else if (operation === 'rename') result = request.kind === 'prepare' ? await provider.prepareRename?.(snapshot, point, token) : await provider[method](snapshot, point, request.newName, token);
			else if (operation === 'references') result = await provider[method](snapshot, point, { includeDeclaration: request.includeDeclaration }, token);
			else if (operation === 'codeAction') result = await provider[method](snapshot, new Range(request.range.start, request.range.end), { diagnostics: [], only: request.only?.[0] ? new api.CodeActionKind(request.only[0]) : undefined, triggerKind: 1 }, token);
			else if (operation === 'selectionRanges') result = await provider[method](snapshot, request.positions.map(value => new Position(value.line, value.character)), token);
			else if (operation === 'foldingRanges') result = await provider[method](snapshot, {}, token);
			else if (operation === 'formatting') {
				if (request.kind !== 'document') return { edits: [] };
				result = await provider[method](snapshot, request.options, token);
				return coordinates({ edits: (result ?? []).map(edit => ({ range: edit.range, text: edit.newText })) }, true);
			}
			else if (operation === 'definition' || operation === 'documentHighlights') result = await provider[method](snapshot, point, token);
			else result = await provider[method](snapshot, token);
			if (operation === 'rename' && request.kind !== 'prepare') return coordinates(await encodeWorkspaceEdit(result), true);
			if (operation === 'definition' || operation === 'references') result = (Array.isArray(result) ? result : result ? [result] : []).map(value => ({ resource: value.uri.toString(), range: value.range }));
			if (operation === 'workspaceSymbols') result = (result ?? []).map(value => ({ name: value.name, kind: value.kind + 1, resource: value.location.uri.toString(), range: value.location.range }));
			if (operation === 'documentSymbols') { const encode = values => values.map(value => ({ ...value, kind: value.kind + 1, children: encode(value.children ?? []) })); result = encode(result ?? []); }
			if (operation === 'selectionRanges') { const flat = []; for (let value of result ?? []) { while (value) { flat.push(value.range); value = value.parent; } } result = flat; }
			if (operation === 'documentLinks') result = (result ?? []).map(value => ({ range: value.range, target: value.target?.toString() }));
			if (operation === 'codeAction') result = await Promise.all((result ?? []).map(async value => ({ title: value.title, ...(value.kind ? { kind: value.kind.value } : {}), ...(value.edit ? { edit: await encodeWorkspaceEdit(value.edit) } : {}), ...(value.disabled ? { disabledReason: value.disabled.reason } : {}) })));
			return coordinates(result ?? (operation === 'rename' ? null : []), true);
		}));
		subscriptions.push(registration);
		return registration;
	}
	function registerCustomEditorProvider(viewType, provider) {
		const contribution = configuration.manifest?.contributes?.customEditors?.find(entry => entry.viewType === viewType);
		if (!contribution || typeof provider.resolveCustomTextEditor !== 'function') throw new TypeError('Custom editor must be declared in package.json');
		const registration = ashRuntime.registerContribution({ kind: 'customTextEditor', registrationId: viewType, viewType, displayName: contribution.displayName, selectors: contribution.selector.map(value => value.filenamePattern), priority: contribution.priority ?? 'default' }, 'resolveCustomTextEditor', (call, payload) => invoke(async () => {
			const value = document(payload.document, true);
			const listeners = new Set();
			const disposalListeners = new Set();
			const resources = {};
			const assetUris = new Set();
			const panel = { webview: { html: '', options: {}, asWebviewUri(uri) { return uri; }, onDidReceiveMessage: listener => { listeners.add(listener); return new Disposable(() => listeners.delete(listener)); }, async postMessage(message) { panel.update = message; return true; } }, onDidDispose: listener => { disposalListeners.add(listener); return new Disposable(() => disposalListeners.delete(listener)); }, dispose() { for (const listener of disposalListeners) listener(); disposalListeners.clear(); listeners.clear(); } };
			// Worker-owned object URLs are immutable package assets; renderer revokes them on retirement.
			panel.webview.asWebviewUri = uri => { if (uri.scheme === 'blob') { assetUris.add(uri.toString()); if (!webviewAssets.has(uri.toString())) { webviewAssets.add(uri.toString()); globalThis.__ashWebviewResource?.(uri.toString()); } } return uri; };
			customPanels.get(payload.document.uri)?.dispose();
			customPanels.set(payload.document.uri, panel);
			await provider.resolveCustomTextEditor(value, panel, call.cancellationToken);
			// Asset roles come from HTML, independent of the author's asWebviewUri call order.
			for (const match of panel.webview.html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>|<link\b[^>]*\bhref=["']([^"']+)["'][^>]*>/gi)) {
				const uri = match[1] ?? match[2];
				if (!assetUris.has(uri)) continue;
				const role = match[1] ? 'script' : 'style';
				if (resources[role] && resources[role] !== uri) return unsupported('multiple custom editor script/style assets');
				resources[role] = uri;
			}
			return { html: Object.keys(resources).length ? panel.webview.html.replace(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>|<link\b[^>]*\bhref=["']([^"']+)["'][^>]*>/gi, (tag, script, style) => script === resources.script || style === resources.style ? '' : tag) : panel.webview.html, ...(Object.keys(resources).length ? { resources } : {}), ...(panel.update ? { update: panel.update } : {}) };
		}));
		subscriptions.push(registration, new Disposable(() => { for (const panel of customPanels.values()) panel.dispose(); customPanels.clear(); }));
		return registration;
	}

	function registerMod(id, setup) {
		const declaration = configuration.manifest?.contributes?.mods?.find(entry => entry.id === id);
		if (!modAdmitted && !dataChannelAdmitted) throw new TypeError('Mods require the admitted dataChannel capability');
		if (!Array.isArray(declaration?.commands) || !declaration.commands.length) throw new TypeError('Mods must declare commands in contributes.mods');
		const handlers = new Map();
		let binding = true;
		const on = (type, filter, handler) => {
			if (!binding) throw new TypeError('Mod handlers must be bound during setup');
			if (type === 'activate') handler = filter;
			const key = type === 'activate' ? '' : type === 'command.run' ? filter?.command : filter?.id;
			if (!['activate', 'command.run', 'ui.action', 'ui.dismiss'].includes(type) || typeof handler !== 'function'
				|| typeof key !== 'string' || type === 'command.run' && !declaration.commands.includes(key)
				|| (type === 'ui.action' || type === 'ui.dismiss') && !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(key)
				|| handlers.has(type + ':' + key)) throw new TypeError('Invalid or duplicate Mod handler');
			handlers.set(type + ':' + key, handler);
		};
		let result;
		try { result = setup(on); } finally { binding = false; }
		if (typeof result?.then === 'function') {
			// A late call to on() will reject the invalid async setup.
			void Promise.resolve(result).catch(() => { });
			throw new TypeError('Register Mod handlers synchronously');
		}
		if (!handlers.has('activate:')) throw new TypeError('A Mod requires an activate handler');
		// Keep callbacks in the extension host. Only parameter metadata travels with activation.
		let providers = new Map();
		const registration = ashRuntime.registerContribution({ kind: 'dataChannel', registrationId: 'ash.mod.' + id, channelId: 'mod.ui.v1' }, 'receiveData', (call, payload) => invoke(async () => {
			const { slots = [], ...event } = payload.data;
			if (event.type === 'command.complete') {
				const provider = providers.get(event.command)?.get(event.parameter);
				if (!provider || call.cancellationToken.isCancellationRequested) return [];
				const params = Object.freeze(event.params);
				const choices = typeof provider === 'function'
					? await provider(params, call.cancellationToken)
					: await provider.search(event.query, params, call.cancellationToken);
				if (call.cancellationToken.isCancellationRequested) return [];
				if (!Array.isArray(choices) || choices.length > 128 || choices.some(value => typeof value !== 'string' || value.length > 128)) {
					throw new TypeError('Mod choices must return up to 128 strings of at most 128 characters');
				}
				return choices;
			}
			const handler = handlers.get(event.type + ':' + (event.command ?? event.id ?? ''));
			if (!handler || call.cancellationToken.isCancellationRequested) return [];
			const effects = [];
			const $ = { cancellationToken: call.cancellationToken, ui: { slots: Object.freeze(slots) } };
			let active = true;
			let nextProviders;
			if (event.type === 'activate') {
				nextProviders = new Map();
				$.command = {
					register(command) {
						if (!active || !declaration.commands.includes(command.name) || !handlers.has('command.run:' + command.name)) {
							throw new TypeError('Register declared Mod commands with a command.run handler during activate');
						}
						if (command.parameters !== undefined) {
							const callbacks = new Map();
							const parameters = command.parameters.map(parameter => {
								const choices = parameter.choices;
								if (choices === undefined || Array.isArray(choices)) return parameter;
								const dynamic = typeof choices === 'function';
								if (!dynamic && (typeof choices !== 'object' || typeof choices?.search !== 'function')) throw new TypeError('Supply a function or a search provider for Mod choices');
								callbacks.set(parameter.name, choices);
								return { ...parameter, choices: dynamic ? 'dynamic' : 'search' };
							});
							nextProviders.set(command.name, callbacks);
							command = { ...command, parameters };
						}
						effects.push({ kind: 'register', command });
					}
				};
			} else if (event.type === 'command.run' || event.type === 'ui.action') {
				const place = effect => {
					if (!active || effects.length) throw new TypeError('Only one Mod view may change per interaction');
					effects.push(effect);
				};
				$.ui.place = view => place({ kind: 'place', view });
				$.ui.close = ({ id }) => place({ kind: 'close', id });
			}
			if (event.params) Object.freeze(event.params);
			try { await handler($, Object.freeze(event)); } finally { active = false; }
			if (call.cancellationToken.isCancellationRequested) return [];
			if (nextProviders) providers = nextProviders;
			return effects;
		}));
		subscriptions.push(registration);
		return registration;
	}

	function registerImageEditorProvider(viewType, provider) {
		if (!imageEditorAdmitted) throw new Error('Image editors require the admitted imageEditor capability');
		const declaration = configuration.manifest?.contributes?.imageEditors?.find(entry => entry.id === viewType);
		if (!declaration || typeof provider?.resolveImageEditor !== 'function') throw new TypeError('Image editor must be declared in package.json');
		const registration = ashRuntime.registerContribution({ kind: 'dataChannel', registrationId: viewType, channelId: 'image.editor.v1' }, 'receiveData', (call, payload) => invoke(async () => {
			const context = payload?.data;
			if (!context || !['screen', 'selection'].includes(context.source) || Object.keys(context).join(',') !== 'source') throw new TypeError('Invalid image editor context');
			const assets = new Set();
			const view = {
				html: '', asWebviewUri(uri) {
					if (uri.scheme !== 'blob') throw new TypeError('Image view resources must belong to this browser extension');
					const value = uri.toString(); assets.add(value);
					if (!webviewAssets.has(value)) { webviewAssets.add(value); globalThis.__ashWebviewResource?.(value); }
					return uri;
				}, setState(value) { view.state = value; }
			};
			await provider.resolveImageEditor(Object.freeze({ source: context.source }), view, call.cancellationToken);
			return { html: view.html, resources: [...assets], state: view.state ?? null };
		}));
		subscriptions.push(registration);
		return registration;
	}

	function registerSessionProvider(id, provider) {
		if (!dataChannelAdmitted) throw new Error('Chat sessions require the admitted dataChannel capability');
		if (typeof id !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(id) || !configuration.manifest?.contributes?.chatSessions?.some(item => item.id === id)) throw new TypeError('Chat sessions must be declared in package.json');
		if (chatSessions.has(id)) throw new Error('Chat session provider is already registered');
		if (['provideChatSessionItems', 'provideChatSessionContent', 'provideChatResponse'].some(key => typeof provider?.[key] !== 'function')
			|| provider.onDidChangeChatSessions !== undefined && typeof provider.onDidChangeChatSessions !== 'function') throw new TypeError('Invalid chat session provider');
		const registrationId = 'chat.session.' + (++chatSessionGeneration) + '.' + id;
		const text = (value, max = 512) => {
			if (typeof value !== 'string' || !value.length || value.length > max || value.includes('\0')) throw new TypeError('Invalid chat session text');
			return value;
		};
		const items = (values, limit, encode) => {
			if (!Array.isArray(values) || values.length > limit) throw new TypeError('Invalid chat session list');
			return values.map(encode);
		};
		const describe = item => ({ id: text(item.id), title: text(item.title, 4096) });
		let active = true;
		const handle = ashRuntime.registerContribution({ kind: 'dataChannel', registrationId, channelId: 'chat.sessions.v1' }, 'receiveData', (call, payload) => invoke(async () => {
			const data = payload?.data;
			const token = call.cancellationToken;
			if (!active || token.isCancellationRequested) throw new Error('Chat session request cancelled');
			const declared = configuration.manifest.contributes.chatSessions.find(item => item.id === id).connector;
			if (declared !== data?.connection?.id) throw new Error('Chat connection does not match the declaration');
			let connection;
			if (declared !== undefined) {
				const requestId = text(data.connection.requestId);
				let used = false;
				connection = Object.freeze({
					id: declared,
					scope: text(data.connection.scope),
					async request() {
						if (used || !active || token.isCancellationRequested) throw new Error('Chat connection request expired');
						used = true;
						const result = await request({ operation: 'editorOperation', payload: { method: 'chatSessionRequest', registrationId, requestId } }, 'value');
						if (!active || token.isCancellationRequested) throw new Error('Chat session request cancelled');
						return result.value;
					},
				});
			}
			switch (data?.action) {
				case 'list': {
					const catalog = await provider.provideChatSessionItems(token, connection);
					return {
						projects: items(catalog.projects ?? [], 1024, describe),
						models: items(catalog.models ?? [], 256, describe),
						sessions: items(catalog.sessions, 4096, item => {
							const session = describe(item);
							if (item.projectId !== undefined) session.projectId = text(item.projectId);
							if (item.updatedAt !== undefined) {
								if (!Number.isSafeInteger(item.updatedAt)) throw new TypeError('Invalid chat session timestamp');
								session.updatedAt = item.updatedAt;
							}
							return session;
						}),
					};
				}
				case 'read':
					return items(await provider.provideChatSessionContent(text(data.sessionId), token, connection), 4096, item => {
						if (item.role !== 'user' && item.role !== 'assistant') throw new TypeError('Invalid chat session role');
						return { id: text(item.id), role: item.role, text: text(item.text, 1048576) };
					});
				case 'respond': {
					const requestId = text(data.requestId);
					const input = { text: text(data.text, 1048576) };
					for (const key of ['sessionId', 'projectId', 'modelId']) if (data[key] !== undefined) input[key] = text(data[key]);
					let pending = Promise.resolve();
					let closed = false;
					const stream = {
						markdown(delta) {
							if (closed || !active || token.isCancellationRequested) throw new Error('Chat session stream closed');
							text(delta, 65536);
							pending = pending.then(async () => {
								if (!active || token.isCancellationRequested) throw new Error('Chat session request cancelled');
								await request({ operation: 'editorOperation', payload: { method: 'chatSessionProgress', registrationId, requestId, delta } }, 'value');
							});
							// The host also waits for writers that were not awaited by the provider.
							pending.catch(() => { });
							return pending;
						}
					};
					try {
						const result = await provider.provideChatResponse(input, stream, token, connection);
						closed = true;
						await pending;
						return { sessionId: text(result.sessionId) };
					} finally { closed = true; }
				}
				default: throw new TypeError('Invalid chat session operation');
			}
		}));
		chatSessions.add(id);
		let changed;
		const registration = new Disposable(() => {
			active = false;
			chatSessions.delete(id);
			handle.dispose();
			changed?.dispose();
		});
		try {
			changed = provider.onDidChangeChatSessions?.(() => {
				if (active) void request({ operation: 'editorOperation', payload: { method: 'chatSessionsChanged', registrationId } }, 'value').catch(() => { });
			});
		} catch (error) { registration.dispose(); throw error; }
		subscriptions.push(registration);
		return registration;
	}

	const commentControllers = new Map();
	let commentRegistration = 0;
	function createCommentController(id, label) {
		if (!dataChannelAdmitted) throw new Error('Comments require the admitted dataChannel capability');
		if (typeof id !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(id) || commentControllers.has(id)
			|| typeof label !== 'string' || !label.trim() || label.length > 256) throw new TypeError('Invalid or duplicate comment controller');
		const registrationId = 'comments.' + (++commentRegistration);
		const threads = new Map();
		const messages = new WeakMap();
		let nextId = 0;
		let revision = 0;
		let active = true;
		let loading = true;
		let scheduled = false;
		const encode = range => range && ({
			startLineNumber: range.start.line + 1, startColumn: range.start.character + 1,
			endLineNumber: range.end.line + 1, endColumn: range.end.character + 1,
		});
		// Uri.fsPath lowercases Windows drive letters. Keep the workspace's spelling for
		// file service routing without changing the extension's original URI objects.
		const resourceUri = uri => {
			if (uri.scheme !== 'file' || configuration.pathSeparator !== '\\') return uri.toString();
			const root = workspaceFolder(uri)?.uri.path;
			return root && !uri.path.startsWith(root) ? uri.with({ path: root + uri.path.slice(root.length) }).toString() : uri.toString();
		};
		const iconUri = value => value instanceof Uri ? resourceUri(value) : typeof value === 'string' && value ? resourceUri(Uri.file(value)) : undefined;
		const messageId = message => {
			if (!messages.has(message)) messages.set(message, String(++nextId));
			return messages.get(message);
		};
		const snapshot = () => ({
			revision, id, label, prompt: controller.options?.prompt, placeHolder: controller.options?.placeHolder,
			ranges: !!controller.commentingRangeProvider, submit: !!controller.submitHandler, react: !!controller.reactionHandler,
			threads: [...threads].map(([key, thread]) => ({
				id: key, uri: resourceUri(thread.uri), range: encode(thread.range), label: thread.label, contextValue: thread.contextValue,
				expanded: thread.collapsibleState === 1, resolved: thread.state === 1, canReply: thread.canReply !== false,
				replyAuthor: typeof thread.canReply === 'object' ? thread.canReply?.name : undefined,
				replyIcon: iconUri(thread.canReply?.iconPath),
				messages: thread.comments.map(message => ({
					id: messageId(message), body: typeof message.body === 'string' ? message.body : message.body.value,
					authorName: message.author.name, authorIcon: iconUri(message.author.iconPath), createdAt: message.timestamp?.getTime(), markdown: typeof message.body !== 'string',
					label: message.label, contextValue: message.contextValue, editing: message.mode === 0,
					reactions: message.reactions?.map(({ label, count, authorHasReacted, iconPath }) => ({ label, count, authorHasReacted, icon: iconUri(iconPath) })),
				})),
			})),
		});
		const changed = () => {
			revision++;
			if (loading || !active || scheduled) return;
			scheduled = true;
			void Promise.resolve().then(() => {
				scheduled = false;
				if (active) return request({ operation: 'editorOperation', payload: { method: 'commentsChanged', registrationId, snapshot: snapshot() } }, 'value');
			}).catch(() => { /* A retired host cannot publish new comments. */ });
		};
		const observable = (target, values) => {
			for (const name of Object.keys(values)) Object.defineProperty(target, name, {
				enumerable: true, get: () => values[name], set(value) { values[name] = value; changed(); },
			});
			return Object.freeze(target);
		};
		const controller = observable({
			id, label,
			createCommentThread(uri, range, comments) {
				if (!active || !(uri instanceof Uri) || range !== undefined && !(range instanceof Range) || !Array.isArray(comments)) throw new TypeError('Invalid comment thread');
				const key = String(++nextId);
				const thread = observable({ uri, dispose() { if (threads.delete(key)) changed(); } },
					{ range, comments, canReply: true, collapsibleState: 0, contextValue: undefined, label: undefined, state: undefined });
				threads.set(key, thread);
				changed();
				return thread;
			},
			dispose() {
				if (!active) return;
				active = false;
				commentControllers.delete(id);
				threads.clear();
				handle.dispose();
			},
		}, { options: undefined, commentingRangeProvider: undefined, reactionHandler: undefined, submitHandler: undefined });
		const handle = ashRuntime.registerContribution({ kind: 'dataChannel', registrationId, channelId: 'comments.v1' }, 'receiveData', (call, payload) => invoke(async () => {
			const data = payload?.data;
			if (!active || !data) throw new TypeError('Invalid comment request');
			if (data.action === 'describe') { loading = false; return snapshot(); }
			if (data.action === 'ranges') {
				if (!controller.commentingRangeProvider) return { ranges: [], fileComments: false };
				const doc = documents.get(data.resource)?.value ?? await api.workspace.openTextDocument(Uri.parse(data.resource));
				const response = await controller.commentingRangeProvider.provideCommentingRanges(doc, call.cancellationToken);
				return { ranges: (Array.isArray(response) ? response : response?.ranges ?? []).map(encode), fileComments: (response?.enableFileComments ?? response?.fileComments) === true };
			}
			const thread = threads.get(data.thread);
			if (data.action === 'react' && thread && controller.reactionHandler) {
				const message = thread.comments.find(m => messageId(m) === data.message);
				const reaction = message?.reactions?.find(r => r.label === data.label);
				if (!reaction) throw new TypeError('Unknown comment reaction');
				await controller.reactionHandler(message, reaction);
				changed();
				return snapshot();
			}
			if (data.action === 'submit' && controller.submitHandler && typeof data.body === 'string' && data.body.trim()) {
				if (data.thread && (!thread || !thread.canReply)) throw new TypeError('This discussion is unavailable for replies');
				const range = data.range;
				const target = thread ?? controller.createCommentThread(Uri.parse(data.resource),
					range && new Range(range.startLineNumber - 1, range.startColumn - 1, range.endLineNumber - 1, range.endColumn - 1), []);
				try { await controller.submitHandler({ thread: target, text: data.body }); }
				catch (error) { if (!thread && !target.comments.length) target.dispose(); throw error; }
				return snapshot();
			}
			throw new TypeError('Unsupported comment action');
		}));
		// Menu callbacks receive the original live objects owned by this controller.
		commentControllers.set(id, {
			controller, registrationId,
			resolve(value) {
				const thread = threads.get(value.threadId);
				if (value.threadId !== undefined && !thread) throw new Error('Comment thread is no longer available');
				if (value.messageId !== undefined) {
					const item = thread?.comments.find(message => messageId(message) === value.messageId);
					if (!item) throw new Error('Comment is no longer available');
					if (typeof value.text === 'string') {
						item.body = typeof item.body === 'string' ? value.text : new api.MarkdownString(value.text);
					}
					return item;
				}
				if (typeof value.text !== 'string') return thread ?? controller;
				if (thread?.canReply === false) throw new Error('This discussion is unavailable for replies');
				const range = value.range;
				return {
					thread: thread ?? controller.createCommentThread(Uri.parse(value.resource),
						range && new Range(range.startLineNumber - 1, range.startColumn - 1, range.endLineNumber - 1, range.endColumn - 1), []),
					text: value.text,
				};
			},
		});
		return controller;
	}

	function registerChatContextProvider(kind, id, provider, selector) {
		if (!dataChannelAdmitted) throw new Error('Chat context providers require the admitted dataChannel capability');
		if (typeof id !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(id) || !provider || typeof provider[kind === 'workspace' ? 'provideWorkspaceChatContext' : 'provideChatContext'] !== 'function') throw new TypeError('Invalid chat context provider');
		if (chatContextRegistrations.has(id)) throw new Error('Chat context provider is already registered');
		if (kind === 'explicit' && !configuration.manifest?.contributes?.chatContext?.some(entry => entry.id === id)) throw new TypeError('Explicit chat context must be declared in package.json');
		if (provider.resolveChatContext !== undefined && typeof provider.resolveChatContext !== 'function' || provider.onDidChangeWorkspaceChatContext !== undefined && typeof provider.onDidChangeWorkspaceChatContext !== 'function') throw new TypeError('Invalid chat context callbacks');
		if (kind === 'resource') {
			const validSelector = value => {
				if (typeof value === 'string') return value.length > 0 && value.length <= 256;
				if (Array.isArray(value)) return value.length > 0 && value.length <= 64 && value.every(entry => !Array.isArray(entry) && validSelector(entry));
				return value && typeof value === 'object' && Object.keys(value).length > 0
					&& Object.entries(value).every(([key, entry]) => ['language', 'scheme', 'pattern'].includes(key) && typeof entry === 'string' && entry.length > 0 && entry.length <= 4096);
			};
			if (!selector || Object.keys(selector).length !== 1 || !('viewType' in selector ? typeof selector.viewType === 'string' && selector.viewType.length > 0 && selector.viewType.length <= 256 : validSelector(selector.uri))) throw new TypeError('Invalid chat context selector');
			selector = JSON.parse(JSON.stringify(selector));
		}
		const originals = new Map();
		const resourceRequests = new Map();
		let sequence = 0;
		const encode = (item, existingHandle) => {
			if (!item || typeof item !== 'object' || Array.isArray(item)) throw new TypeError('Invalid chat context item');
			for (const [key, limit] of [['label', 4096], ['value', 1024 * 1024], ['modelDescription', 16384]]) {
				if (item[key] !== undefined && (typeof item[key] !== 'string' || item[key].length > limit)) throw new TypeError('Invalid chat context ' + key);
			}
			if (item.resourceUri !== undefined && !(item.resourceUri instanceof Uri)) throw new TypeError('Invalid chat context resource');
			const result = { handle: existingHandle ?? ++sequence };
			for (const key of ['label', 'value', 'modelDescription']) if (item[key] !== undefined) result[key] = item[key];
			if (item.resourceUri) result.resourceUri = item.resourceUri.toString();
			if (item.tooltip !== undefined) {
				if (typeof item.tooltip.value !== 'string' || item.tooltip.value.length > 16384) throw new TypeError('Invalid chat context tooltip');
				result.tooltip = { value: item.tooltip.value };
			}
			if (item.iconPath !== undefined) {
				const icon = item.iconPath;
				if (icon instanceof Uri) result.iconPath = icon.toString();
				else if (icon?.light instanceof Uri && icon?.dark instanceof Uri) result.iconPath = { light: icon.light.toString(), dark: icon.dark.toString() };
				else if (typeof icon?.id === 'string' && /^[A-Za-z0-9-]+(?:~[A-Za-z]+)?$/.test(icon.id)) result.iconPath = { id: icon.id };
				else throw new TypeError('Invalid chat context icon');
			}
			if (item.command !== undefined) {
				if (typeof item.command.command !== 'string' || !item.command.command || item.command.command.length > 256) throw new TypeError('Invalid chat context command');
				result.command = { id: item.command.command };
			}
			originals.set(result.handle, item);
			if (originals.size > 4096) {
				const first = originals.keys().next().value;
				originals.delete(first);
				resourceRequests.delete(first);
			}
			return result;
		};
		const registrationId = 'chat.context.' + (++chatContextGeneration);
		const handle = ashRuntime.registerContribution({ kind: 'dataChannel', registrationId, channelId: 'chat.context.v1' }, 'receiveData', (call, payload) => invoke(async () => {
			const data = payload?.data;
			if (!data || typeof data !== 'object') throw new TypeError('Invalid chat context request');
			if (data.action === 'describe') return { id, kind, ...(selector ? { selector } : {}) };
			if (data.action === 'provide') {
				if (kind === 'resource') {
					if (typeof data.resource !== 'string' || data.resource.length > 8192 || typeof data.withValue !== 'boolean' || data.viewType !== null && typeof data.viewType !== 'string') throw new TypeError('Invalid chat context resource request');
					const item = await provider.provideChatContext(Uri.parse(data.resource), data.withValue, data.viewType ?? undefined, call.cancellationToken);
					if (item == null) return null;
					const encoded = encode(item);
					resourceRequests.set(encoded.handle, { resource: data.resource, viewType: data.viewType });
					return encoded;
				}
				const items = await provider[kind === 'workspace' ? 'provideWorkspaceChatContext' : 'provideChatContext'](call.cancellationToken) ?? [];
				if (!Array.isArray(items) || items.length > 512) throw new TypeError('Too many chat context items');
				return items.map(item => encode(item));
			}
			const item = originals.get(data.handle);
			if (!item) throw new Error('Chat context item has retired');
			if (data.action === 'resolve' && kind !== 'workspace') {
				let resolved = item;
				if (item.value === undefined && provider.resolveChatContext) resolved = await provider.resolveChatContext(item, call.cancellationToken);
				else if (item.value === undefined && kind === 'resource') {
					const request = resourceRequests.get(data.handle);
					resolved = await provider.provideChatContext(Uri.parse(request.resource), true, request.viewType ?? undefined, call.cancellationToken);
				}
				return encode(resolved ?? item, data.handle);
			}
			if (data.action === 'execute' && item.command) {
				await api.commands.execute(item.command.command, item, ...(item.command.arguments ?? []));
				return null;
			}
			throw new TypeError('Invalid chat context operation');
		}));
		let active = true;
		const changed = kind === 'workspace' ? provider.onDidChangeWorkspaceChatContext?.(() => {
			if (active) void request({ operation: 'editorOperation', payload: { method: 'chatContextChanged', registrationId } }, 'value').catch(() => { });
		}) : undefined;
		const registration = new Disposable(() => {
			active = false;
			changed?.dispose();
			originals.clear();
			resourceRequests.clear();
			chatContextRegistrations.delete(id);
			handle.dispose();
		});
		chatContextRegistrations.set(id, registration);
		subscriptions.push(registration);
		return registration;
	}

	function registerCanvasProvider(id, provider) {
		if (!canvasAdmitted) throw new Error('Canvas providers require the admitted dataChannel capability');
		if (typeof id !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(id) || ['resolveCanvas', 'closeCanvas', 'onDidChangeCanvases'].some(key => provider?.[key] !== undefined && typeof provider[key] !== 'function')) throw new TypeError('Invalid Canvas provider');
		const declaration = configuration.manifest?.contributes?.canvases?.find(entry => entry.id === id);
		if (!declaration || typeof declaration.displayName !== 'string' || !declaration.displayName.trim() || declaration.displayName.length > 256 || declaration.description !== undefined && (typeof declaration.description !== 'string' || declaration.description.length > 4096) || declaration.requiresInput !== undefined && typeof declaration.requiresInput !== 'boolean' || typeof provider?.openCanvas !== 'function') throw new TypeError('Canvas provider must be declared in package.json');
		if (canvasRegistrations.has(id)) throw new Error('Canvas provider is already registered');
		const registrationId = 'canvas.' + (++canvasRegistrationGeneration);
		const handle = ashRuntime.registerContribution({ kind: 'dataChannel', registrationId, channelId: 'canvas.provider.v1' }, 'receiveData', (call, payload) => invoke(async () => {
			const data = payload?.data;
			if (data?.action === 'describe') return { state: 'definition', canvasId: id, displayName: declaration.displayName, description: declaration.description ?? '', requiresInput: declaration.requiresInput === true };
			const context = data?.context;
			if (!context || Object.keys(context).sort().join(',') !== 'instanceId,sessionId,threadId' || Object.values(context).some(value => typeof value !== 'string' || !value.trim() || value.length > 1024) || !/^[A-Za-z0-9._-]{1,128}$/.test(context.instanceId)) throw new TypeError('Invalid Canvas context');
			const operation = data.action === 'open' ? provider.openCanvas : data.action === 'resolve' ? provider.resolveCanvas : data.action === 'close' ? provider.closeCanvas : undefined;
			if (!['open', 'resolve', 'close'].includes(data.action)) throw new TypeError('Invalid Canvas operation');
			if (!operation) return { state: 'unchanged' };
			const canvas = await operation.call(provider, Object.freeze({ sessionId: context.sessionId, threadId: context.threadId, instanceId: context.instanceId }), call.cancellationToken);
			if (data.action === 'close') return { state: 'closed' };
			if (canvas === null) return { state: 'closed' };
			if (canvas === undefined) return { state: 'pending' };
			if (typeof canvas.url !== 'string' || canvas.url.length > 8192 || canvas.title !== undefined && (typeof canvas.title !== 'string' || !canvas.title.trim() || canvas.title.length > 256) || canvas.status !== undefined && (typeof canvas.status !== 'string' || canvas.status.length > 4096)) throw new TypeError('Invalid Canvas source');
			return { state: 'ready', url: canvas.url, ...(canvas.title === undefined ? {} : { title: canvas.title }), ...(canvas.status === undefined ? {} : { status: canvas.status }) };
		}));
		let active = true;
		const changed = provider.onDidChangeCanvases?.(() => {
			if (active) void request({ operation: 'editorOperation', payload: { method: 'canvasChanged', canvasId: id } }, 'value').catch(() => { });
		});
		const registration = new Disposable(() => { active = false; changed?.dispose(); canvasRegistrations.delete(id); handle.dispose(); });
		canvasRegistrations.set(id, registration);
		subscriptions.push(registration);
		return registration;
	}

	function unsupported(name) { throw new Error(`Unsupported Ash API: ${name}`); }
	let workspaceFolders;
	const workspaceFolderStates = new WeakMap();
	const workspaceListeners = { configuration: new Set(), workspace: new Set(), jsonSchemas: new Set(), localization: new Set() };
	const workspaceRevisions = { configuration: 0, workspace: 0, jsonSchemas: 0, localization: 0 };
	let workspaceRegistration;
	function folderKey(uri) {
		const path = uri.scheme === 'file' && configuration.pathSeparator === '\\' ? uri.path.toLowerCase() : uri.path;
		return JSON.stringify([uri.scheme, uri.authority.toLowerCase(), path]);
	}
	function acceptFolders(folders, previous = []) {
		return Object.freeze(folders.map(folder => {
			const uri = Uri.parse(folder.uri);
			const retained = previous.find(value => folderKey(value.uri) === folderKey(uri));
			if (retained) {
				const state = workspaceFolderStates.get(retained);
				state.name = folder.name; state.index = folder.index;
				return retained;
			}
			const state = { name: folder.name, index: folder.index };
			const value = Object.freeze({ uri, get name() { return state.name; }, get index() { return state.index; } });
			workspaceFolderStates.set(value, state);
			return value;
		}));
	}
	function listenWorkspace(kind, listener, thisArg, disposables) {
		if (typeof listener !== 'function') throw new TypeError('Workspace event requires a listener');
		ensureWorkspaceEvents();
		const entry = { listener, thisArg };
		workspaceListeners[kind].add(entry);
		const disposable = new Disposable(() => workspaceListeners[kind].delete(entry));
		disposables?.push(disposable);
		return disposable;
	}
	function equalConfig(left, right) {
		if (Object.is(left, right)) return true;
		if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) !== Array.isArray(right)) return false;
		const keys = Object.keys(left);
		return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && equalConfig(left[key], right[key]));
	}
	function ensureWorkspaceEvents() {
		if (workspaceRegistration) return workspaceRegistration;
		workspaceRegistration = ashWorkspace.registerWorkspaceEvents('ash.workspace.events', (_context, event) => invoke(async () => {
			if (!Object.hasOwn(workspaceRevisions, event.type) || !Number.isSafeInteger(event.revision) || event.revision < 1 || typeof event.emit !== 'boolean') throw new TypeError('Invalid workspace event');
			if (event.revision <= workspaceRevisions[event.type]) return;
			const before = windowFacts();
			let emit = event.emit;
			let content;
			if (event.type === 'localization') {
				const { language, bundle, uri } = event;
				if (typeof language !== 'string' || !language || (bundle === null ? uri !== null : (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)
					|| Object.values(bundle).some(value => typeof value !== 'string') || typeof uri !== 'string'))) throw new TypeError('Invalid localization snapshot');
				// Local Node packages can supply translations outside the window's catalog.
				localization = bundle === null ? loadPackageLocalization?.(language) : { bundle: Object.freeze(bundle), uri };
				initialization = Object.freeze({ ...before, language, localization });
				// An activation that already used this language can receive a catch-up snapshot.
				emit &&= language !== (before.language ?? 'en');
				content = language;
			} else if (event.type === 'configuration') {
				if (!event.configurationValues || typeof event.configurationValues !== 'object' || Array.isArray(event.configurationValues) || !event.configurationData || typeof event.configurationData !== 'object' || Array.isArray(event.configurationData)
					|| !Array.isArray(event.change?.keys) || event.change.keys.some(key => typeof key !== 'string') || !Array.isArray(event.change.overrides)
					|| event.change.overrides.some(entry => !Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || !Array.isArray(entry[1]) || entry[1].some(key => typeof key !== 'string'))) throw new TypeError('Invalid configuration snapshot');
				const after = Object.freeze({ ...before, configurationValues: copyConfig(event.configurationValues), configurationData: copyConfig(event.configurationData) });
				initialization = after;
				const keys = [...event.change.keys, ...event.change.overrides.flatMap(entry => entry[1])];
				content = Object.freeze({
					affectsConfiguration(section, scope) {
						if (typeof section !== 'string') throw new TypeError('Configuration section must be a string');
						if (!keys.some(key => section === '' || key === section || key.startsWith(section + '.') || section.startsWith(key + '.'))) return false;
						return scope == null || !equalConfig(getConfiguration(undefined, scope, before).get(section), getConfiguration(undefined, scope, after).get(section));
					}
				});
			} else if (event.type === 'workspace') {
				if (!Array.isArray(event.workspaceFolders) || event.workspaceFolders.length > 256 || event.workspaceFolders.some((folder, index) => typeof folder.uri !== 'string' || typeof folder.name !== 'string' || folder.index !== index)
					|| event.workspaceName !== null && typeof event.workspaceName !== 'string' || event.workspaceFile !== null && typeof event.workspaceFile !== 'string') throw new TypeError('Invalid workspace snapshot');
				const previous = getWorkspaceFolders() ?? [];
				const next = acceptFolders(event.workspaceFolders, previous);
				initialization = Object.freeze({ ...before, workspaceFolders: copyConfig(event.workspaceFolders), workspaceName: event.workspaceName, workspaceFile: event.workspaceFile });
				workspaceFolders = next;
				content = Object.freeze({ added: Object.freeze(next.filter(folder => !previous.includes(folder))), removed: Object.freeze(previous.filter(folder => !next.includes(folder))) });
			}
			workspaceRevisions[event.type] = event.revision;
			if (emit) await Promise.all([...workspaceListeners[event.type]].map(async entry => entry.listener.call(entry.thisArg, content)));
		}));
		return workspaceRegistration;
	}
	function windowFacts() {
		if (!initialization || !Array.isArray(initialization.workspaceFolders) || !initialization.configurationValues || !initialization.configurationData) {
			throw new Error('Window initialization is unavailable for this activation');
		}
		return initialization;
	}
	function getWorkspaceFolders() {
		if (!workspaceFolders) workspaceFolders = acceptFolders(windowFacts().workspaceFolders);
		return workspaceFolders.length ? workspaceFolders : undefined;
	}
	function workspaceFolder(resource, folders = getWorkspaceFolders()) {
		if (!(resource instanceof Uri)) throw new TypeError('Workspace resource must be a URI');
		const normalize = path => configuration.pathSeparator === '\\' && resource.scheme === 'file' ? path.toLowerCase() : path;
		const path = normalize(resource.path);
		return (folders ?? []).filter(folder => {
			const root = normalize(folder.uri.path).replace(/\/+$/, '');
			return resource.scheme === folder.uri.scheme && resource.authority.toLowerCase() === folder.uri.authority.toLowerCase() && (path === root || path.startsWith(root + '/'));
		}).sort((a, b) => b.uri.path.length - a.uri.path.length)[0];
	}
	function configValue(values, key) {
		if (!key) return values;
		for (const part of key.split('.')) {
			if (!values || typeof values !== 'object' || !Object.hasOwn(values, part)) return undefined;
			values = values[part];
		}
		return values;
	}
	function copyConfig(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }
	function jsonValue(value) {
		// Reject lossy JSON conversion before crossing the private host boundary.
		const ancestors = [];
		return JSON.parse(JSON.stringify(value, function (_key, entry) {
			while (ancestors.length && ancestors.at(-1) !== this) ancestors.pop();
			if (entry && typeof entry === 'object') {
				if (ancestors.length >= 64) throw new TypeError('JSON value is too deeply nested');
				ancestors.push(entry);
			}
			if (entry === null || typeof entry === 'string' || typeof entry === 'boolean' || typeof entry === 'number' && Number.isFinite(entry)
				|| typeof entry === 'object' && (Array.isArray(entry) || Object.getPrototypeOf(entry) === Object.prototype || Object.getPrototypeOf(entry) === null)) return entry;
			throw new TypeError('Value must be JSON');
		}));
	}
	function mergeConfig(left, right) {
		if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) || Array.isArray(right)) return copyConfig(right);
		const result = Object.assign(Object.create(null), copyConfig(left));
		for (const [key, value] of Object.entries(right)) result[key] = Object.hasOwn(result, key) ? mergeConfig(result[key], value) : copyConfig(value);
		return result;
	}
	function getConfiguration(section, scope, facts = windowFacts()) {
		if (section !== undefined && typeof section !== 'string') throw new TypeError('Configuration section must be a string');
		const data = facts.configurationData;
		const resource = scope instanceof Uri ? scope : scope?.uri;
		const language = scope instanceof Uri ? undefined : scope?.languageId;
		const folders = facts.workspaceFolders.map(folder => ({ ...folder, uri: Uri.parse(folder.uri) }));
		const folder = resource ? workspaceFolder(resource, folders) : undefined;
		const folderModel = folder ? data.folders.find(([uri]) => folderKey(Uri.from(uri)) === folderKey(folder.uri))?.[1] : undefined;
		const models = [data.defaults, data.application, data.userLocal, data.userRemote, data.workspace, folderModel, data.policy].filter(Boolean);
		const languageContents = model => (model?.overrides ?? []).filter(override => override.identifiers.includes(language)).reduce((result, override) => mergeConfig(result, override.contents), {});
		let values = copyConfig(facts.configurationValues);
		if (folderModel) values = mergeConfig(values, folderModel.contents);
		if (language) for (const model of models) values = mergeConfig(values, languageContents(model));
		values = mergeConfig(values, data.policy?.contents ?? {});
		const fullKey = key => section ? key ? section + '.' + key : section : key;
		const combinedValue = (first, second, key, override) => {
			const a = configValue(override ? languageContents(first) : first?.contents, key);
			const b = configValue(override ? languageContents(second) : second?.contents, key);
			return b === undefined ? copyConfig(a) : a === undefined ? copyConfig(b) : mergeConfig(a, b);
		};
		const contents = configValue(values, section);
		return Object.freeze({
			...(contents && typeof contents === 'object' && !Array.isArray(contents) ? copyConfig(contents) : {}),
			get(key, fallback) { const value = configValue(values, fullKey(key)); return value === undefined ? fallback : copyConfig(value); },
			has(key) { return configValue(values, fullKey(key)) !== undefined; },
			async update(key, value, target) {
				if (typeof key !== 'string' || !fullKey(key) || fullKey(key).length > 1024 || fullKey(key).includes('\0')) throw new TypeError('Invalid configuration key');
				if (target !== 'user' && target !== 'workspace') throw new TypeError('Configuration target must be user or workspace');
				if (language !== undefined) return unsupported('Configuration language override writes');
				if (value === undefined) {
					await request({ operation: 'resetConfiguration', section: fullKey(key), target }, 'done');
				} else {
					await request({ operation: 'updateConfiguration', section: fullKey(key), value: jsonValue(value), target }, 'done');
				}
			},
			inspect(key) {
				const name = fullKey(key);
				if (!models.some(model => model.keys?.includes(name)) && configValue(values, name) === undefined) return undefined;
				return {
					key: name,
					defaultValue: copyConfig(configValue(data.defaults?.contents, name)),
					globalValue: combinedValue(data.userLocal, data.userRemote, name, false),
					workspaceValue: copyConfig(configValue(data.workspace?.contents, name)),
					workspaceFolderValue: copyConfig(configValue(folderModel?.contents, name)),
					defaultLanguageValue: language ? copyConfig(configValue(languageContents(data.defaults), name)) : undefined,
					globalLanguageValue: language ? combinedValue(data.userLocal, data.userRemote, name, true) : undefined,
					workspaceLanguageValue: language ? copyConfig(configValue(languageContents(data.workspace), name)) : undefined,
					workspaceFolderLanguageValue: language ? copyConfig(configValue(languageContents(folderModel), name)) : undefined,
					languageIds: [...new Set(models.flatMap(model => (model.overrides ?? []).filter(override => override.keys.includes(name)).flatMap(override => override.identifiers)))],
				};
			},
		});
	}
	function contract(name, members) {
		return new Proxy(Object.freeze(members), {
			get(object, key) {
				if (key in object || typeof key === 'symbol') return Reflect.get(object, key);
				// CommonJS transpilers probe module metadata before accessing public APIs.
				if (key === '__esModule') return undefined;
				return unsupported(`${name}.${key}`);
			},
		});
	}
	function serviceOwner() {
		const id = globalThis.__ashInvocation(false);
		const owned = pending.get(id);
		if (!owned && typeof globalThis.__ashBackgroundRequest !== 'function') {
			// Invocation-bound hosts retain the authorization and error for their own callback.
			if (id === undefined || id === null) globalThis.__ashInvocation();
			throw new Error('Ash callback is no longer active');
		}
		return owned;
	}
	function request(operation, resultKind) {
		const id = globalThis.__ashInvocation(false);
		const owned = serviceOwner();
		const promise = (async () => {
			const encoded = JSON.stringify(operation);
			const result = JSON.parse(await (owned ? globalThis.__ashRequest(id, encoded) : globalThis.__ashBackgroundRequest(encoded)));
			if (result.result !== resultKind) throw new Error(`Invalid result for ${operation.operation}`);
			return result;
		})();
		// The runtime callback retains its IO. Node lifecycle calls survive callback return
		// and are cancelled by the supervisor when this authorized incarnation retires.
		const settled = promise.then(() => undefined, () => undefined);
		owned?.push(settled);
		return promise;
	}

	function storageKey(key) {
		if (typeof key !== 'string' || !key || key.length > 1024 || /[\u0000-\u001f\u007f-\u009f]/.test(key)) throw new TypeError('Invalid extension state key');
		return key;
	}
	const storage = Object.freeze({
		async get(key) {
			const { response } = await request({ operation: 'coreService', request: { service: 'storageGet', key: storageKey(key) } }, 'coreService');
			if (response?.service !== 'storageValue' || typeof response.found !== 'boolean') throw new Error('Invalid extension state response');
			return response.found ? jsonValue(response.value) : undefined;
		},
		async update(key, value) {
			storageKey(key);
			const service = value === undefined ? { service: 'storageDelete', key } : { service: 'storageSet', key, value: jsonValue(value) };
			const { response } = await request({ operation: 'coreService', request: service }, 'coreService');
			if (response?.service !== 'storageUpdated') throw new Error('Invalid extension state response');
		},
	});

	// Use ECMAScript primitives: the restricted V8 host does not supply browser text codecs.
	function secretBytes(value) {
		try { return Array.from(encodeURIComponent(value).matchAll(/%([0-9a-f]{2})|(.)/gi), match => match[1] ? parseInt(match[1], 16) : match[2].charCodeAt(0)); }
		catch { throw new TypeError('Invalid extension secret text'); }
	}
	function secretKey(key) {
		if (typeof key !== 'string' || !key || key.length > 256 || secretBytes(key).length > 256 || /[\u0000-\u001f\u007f-\u009f]/.test(key)) throw new TypeError('Invalid extension secret key');
		return key;
	}
	async function secretRequest(service, resultKind) {
		const { response } = await request({ operation: 'coreService', request: service }, 'coreService');
		if (response?.service !== resultKind) throw new Error('Invalid extension secret response');
		return response;
	}
	const secrets = Object.freeze({
		async get(key) {
			const { value } = await secretRequest({ service: 'secretLoad', key: secretKey(key) }, 'secretLoaded');
			if (value === null) return undefined;
			if (!Array.isArray(value) || value.length > 65536 || value.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) throw new Error('Invalid extension secret response');
			try { return decodeURIComponent(value.map(byte => '%' + byte.toString(16).padStart(2, '0')).join('')); }
			catch { throw new Error('Invalid extension secret response'); }
		},
		async store(key, value) {
			secretKey(key);
			if (typeof value !== 'string') throw new TypeError('Extension secret must be a string');
			if (value.length > 65536) throw new TypeError('Invalid extension secret value');
			const bytes = secretBytes(value);
			if (bytes.length > 65536) throw new TypeError('Invalid extension secret value');
			await secretRequest({ service: 'secretStore', key, value: bytes }, 'secretStored');
		},
		async delete(key) {
			const { deleted } = await secretRequest({ service: 'secretDelete', key: secretKey(key) }, 'secretDeleted');
			if (typeof deleted !== 'boolean') throw new Error('Invalid extension secret response');
			return deleted;
		},

	});

	async function invoke(callback) {
		const id = globalThis.__ashInvocation();
		pending.set(id, []);
		observedDocuments.set(id, new Map());
		try {
			const result = await callback();
			let drained = 0;
			const owned = pending.get(id);
			while (drained < owned.length) {
				const batch = owned.slice(drained);
				drained = owned.length;
				await Promise.all(batch);
			}
			return result;
		} finally {
			pending.delete(id);
			if (editorContexts.has(id)) editorContexts.delete(id);
			observedDocuments.delete(id);
		}
	}
	function message(severity, text, ...items) {
		if (typeof text !== 'string') throw new TypeError('Message must be a string');
		if (items.length === 0) return request({ operation: 'showMessage', message: text, severity }, 'done').then(() => undefined);
		const labels = items.map(item => typeof item === 'string' ? item : item?.title);
		if (labels.length > 16 || labels.some(label => typeof label !== 'string' || !label.trim() || label.length > 512)) {
			throw new TypeError('Message buttons require at most 16 non-empty titles; message options are unsupported');
		}
		const operation = { operation: 'showMessage', message: text, severity, items: labels };
		const selection = (async () => {
			// Node choices outlive the command that produced them; other hosts retain invocation ownership.
			if (typeof globalThis.__ashBackgroundRequest !== 'function') return request(operation, 'selection');
			const result = JSON.parse(await globalThis.__ashBackgroundRequest(JSON.stringify(operation)));
			if (result.result !== 'selection') throw new Error('Invalid result for showMessage');
			return result;
		})();
		return selection.then(result => {
			if (result.index === null) return undefined;
			if (!Number.isInteger(result.index) || result.index < 0 || result.index >= items.length) throw new TypeError('Invalid message button selection');
			return items[result.index];
		});
	}
	class Disposable {
		#callback;
		constructor(callback) {
			if (typeof callback !== 'function') throw new TypeError('Disposable requires a callback');
			this.#callback = callback;
		}
		dispose() { const callback = this.#callback; this.#callback = undefined; callback?.(); }
		static from(...items) { return new Disposable(() => { for (const item of items) item.dispose(); }); }
	}
	class Position {
		constructor(line, character) {
			if (!Number.isSafeInteger(line) || line < 0 || !Number.isSafeInteger(character) || character < 0) throw new RangeError('Invalid position');
			this.line = line;
			this.character = character;
			Object.freeze(this);
		}
		compareTo(other) { return Math.sign(this.line - other.line || this.character - other.character); }
		isEqual(other) { return this.compareTo(other) === 0; }
		isBefore(other) { return this.compareTo(other) < 0; }
		isAfter(other) { return this.compareTo(other) > 0; }
		isBeforeOrEqual(other) { return this.compareTo(other) <= 0; }
		isAfterOrEqual(other) { return this.compareTo(other) >= 0; }
		translate(lineDelta = 0, characterDelta = 0) {
			if (typeof lineDelta === 'object') return this.translate(lineDelta.lineDelta ?? 0, lineDelta.characterDelta ?? 0);
			return new Position(this.line + lineDelta, this.character + characterDelta);
		}
		with(line = this.line, character = this.character) {
			if (typeof line === 'object') return this.with(line.line ?? this.line, line.character ?? this.character);
			return new Position(line, character);
		}
	}
	class Range {
		constructor(start, end, endLine, endCharacter) {
			if (typeof start === 'number') { start = new Position(start, end); end = new Position(endLine, endCharacter); }
			const first = new Position(start.line, start.character);
			const last = new Position(end.line, end.character);
			this.start = first.isBeforeOrEqual(last) ? first : last;
			this.end = first.isBeforeOrEqual(last) ? last : first;
			Object.freeze(this);
		}
		get isEmpty() { return this.start.isEqual(this.end); }
		get isSingleLine() { return this.start.line === this.end.line; }
		contains(value) {
			if (value.start && value.end) return this.contains(value.start) && this.contains(value.end);
			return this.start.isBeforeOrEqual(value) && this.end.isAfterOrEqual(value);
		}
		isEqual(other) { return this.start.isEqual(other.start) && this.end.isEqual(other.end); }
	}
	class Location {
		constructor(uri, rangeOrPosition) {
			if (!(uri instanceof Uri) || !(rangeOrPosition instanceof Position) && !(rangeOrPosition instanceof Range)) throw new TypeError('Invalid location');
			this.uri = uri;
			this.range = rangeOrPosition instanceof Range ? rangeOrPosition : new Range(rangeOrPosition, rangeOrPosition);
		}
	}
	class Breakpoint {
		constructor(enabled = true, condition, hitCondition, logMessage) {
			if (typeof enabled !== 'boolean' || [condition, hitCondition, logMessage].some(value => value !== undefined && (typeof value !== 'string' || value.length > 32768 || value.includes('\0')))) throw new TypeError('Invalid breakpoint properties');
			breakpointStates.set(this, { id: `ash.breakpoint.${configuration.extensionId}.${++breakpointSequence}.${Math.random().toString(36).slice(2)}`, enabled, condition, hitCondition, logMessage });
		}
		get id() { return breakpointStates.get(this).id; }
		get enabled() { return breakpointStates.get(this).enabled; }
		get condition() { return breakpointStates.get(this).condition; }
		get hitCondition() { return breakpointStates.get(this).hitCondition; }
		get logMessage() { return breakpointStates.get(this).logMessage; }
	}
	class SourceBreakpoint extends Breakpoint {
		constructor(location, enabled, condition, hitCondition, logMessage) {
			super(enabled, condition, hitCondition, logMessage);
			if (!(location instanceof Location)) throw new TypeError('SourceBreakpoint requires a Location');
			Object.assign(breakpointStates.get(this), { location, column: location.range.start.character });
		}
		get location() { return breakpointStates.get(this).location; }
	}
	class FunctionBreakpoint extends Breakpoint {
		constructor(functionName, enabled, condition, hitCondition, logMessage) {
			super(enabled, condition, hitCondition, logMessage);
			if (typeof functionName !== 'string' || !functionName || functionName.length > 32768 || functionName.includes('\0')) throw new TypeError('FunctionBreakpoint requires a function name');
			breakpointStates.get(this).name = functionName;
		}
		get functionName() { return breakpointStates.get(this).name; }
	}
	const uriPaths = new WeakMap();
	class Uri {
		constructor(scheme, authority, path, query = '', fragment = '') {
			Object.assign(this, { scheme, authority, path, query, fragment });
			Object.freeze(this);
		}
		static parse(value) {
			const match = /^([a-zA-Z][\w+.-]*):(?:(\/\/)([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(value);
			if (!match) throw new TypeError('Invalid URI');
			const uri = new Uri(match[1], decodeURIComponent(match[3] ?? ''), decodeURIComponent(match[4]), match[5] ?? '', match[6] ?? '');
			uriPaths.set(uri, match[4]);
			return uri;
		}
		static file(path) {
			if (typeof path !== 'string') throw new TypeError('File path required');
			if (configuration.pathSeparator === '\\') path = path.replaceAll('\\', '/');
			if (path.startsWith('//')) {
				const boundary = path.indexOf('/', 2);
				return new Uri('file', boundary < 0 ? path.slice(2) : path.slice(2, boundary), boundary < 0 ? '/' : path.slice(boundary));
			}
			return new Uri('file', '', path.startsWith('/') ? path : '/' + path);
		}
		static joinPath(base, ...segments) {
			if (!(base instanceof Uri) || !base.path || segments.some(value => typeof value !== 'string')) throw new TypeError('URI path required');
			let path = [base.path, ...segments.filter(value => value.length > 0)].join('/');
			if (base.scheme === 'file' && configuration.pathSeparator === '\\') path = path.replaceAll('\\', '/');
			const driveRoot = base.scheme === 'file' && configuration.pathSeparator === '\\' && /^\/[a-zA-Z]:\//.test(path);
			const parts = [];
			for (const part of path.split('/')) {
				if (!part || part === '.') continue;
				if (part === '..') {
					if (parts.length > (driveRoot ? 1 : 0)) parts.pop();
				} else parts.push(part);
			}
			return base.with({ path: (path.startsWith('/') ? '/' : '') + parts.join('/') + (path.endsWith('/') && parts.length ? '/' : '') });
		}
		static from(components) { return new Uri(components.scheme, components.authority ?? '', components.path ?? '', components.query ?? '', components.fragment ?? ''); }
		with(change) { const next = Uri.from({ ...this, ...change }); if (change.path === undefined && uriPaths.has(this)) uriPaths.set(next, uriPaths.get(this)); return next; }
		get fsPath() {
			let path = this.authority ? `//${this.authority}${this.path}` : this.path;
			if (!this.authority && /^\/[a-zA-Z]:/.test(path)) path = path[1].toLowerCase() + path.slice(2);
			return configuration.pathSeparator === '\\' ? path.replaceAll('/', '\\') : path;
		}
		toString(skipEncoding = false) {
			const path = skipEncoding ? this.path : uriPaths.get(this) ?? this.path.split('/').map(part => encodeURIComponent(part).replace(/%3A/gi, ':')).join('/');
			return `${this.scheme}:${this.authority || this.scheme === 'file' ? `//${this.authority}` : ''}${path}${this.query ? `?${this.query}` : ''}${this.fragment ? `#${this.fragment}` : ''}`;
		}
		toJSON() { return { scheme: this.scheme, authority: this.authority, path: this.path, query: this.query, fragment: this.fragment }; }
	}
	const extensionUri = Uri.file(configuration.extensionPath);
	const extension = Object.freeze({
		id: configuration.extensionId,
		extensionUri,
		extensionPath: extensionUri.fsPath,
		packageJSON: configuration.manifest,
		extensionKind: 1,
		get isActive() { return statusActive; },
		get exports() {
			if (!statusActive) throw new Error('Extension has not completed activation');
			return activationExports;
		},
		activate() { return activationPromise; },
	});
	function observeDocument(snapshot) {
		if (snapshot.uri !== undefined) observedDocuments.get(globalThis.__ashInvocation(false))?.set(snapshot.uri, snapshot.version);
	}
	function document(snapshot, live = false) {
		const key = snapshot.uri;
		observeDocument(snapshot);
		const existing = live ? documents.get(key) : undefined;
		if (existing && existing.snapshot.version > snapshot.version) return existing.value;
		if (existing) { existing.snapshot = snapshot; return existing.value; }
		const state = { snapshot, closed: false };
		const value = Object.freeze({
			uri: key === undefined ? undefined : Uri.parse(key),
			get version() { observeDocument(state.snapshot); return state.snapshot.version; },
			get languageId() { return state.snapshot.languageId; },
			get isClosed() { return state.closed; },
			get lineCount() { observeDocument(state.snapshot); return state.snapshot.text.split('\n').length; },
			getText(range) {
				observeDocument(state.snapshot);
				if (!range) return state.snapshot.text;
				return state.snapshot.text.slice(this.offsetAt(range.start), this.offsetAt(range.end));
			},
			offsetAt(position) {
				observeDocument(state.snapshot);
				const lines = state.snapshot.text.split('\n');
				if (position.line < 0) return 0;
				if (position.line >= lines.length) return state.snapshot.text.length;
				return lines.slice(0, position.line).reduce((total, line) => total + line.length + 1, 0) + Math.max(0, Math.min(position.character, lines[position.line].replace(/\r$/, '').length));
			},
			positionAt(offset) {
				observeDocument(state.snapshot);
				const text = state.snapshot.text;
				const bounded = Math.max(0, Math.min(Math.floor(offset), text.length));
				const lines = text.slice(0, bounded).split('\n');
				return new Position(lines.length - 1, lines.at(-1).replace(/\r$/, '').length);
			},
			lineAt(line) {
				observeDocument(state.snapshot);
				const index = typeof line === 'number' ? line : line.line;
				const lines = state.snapshot.text.split('\n');
				if (!Number.isSafeInteger(index) || index < 0 || index >= lines.length) throw new RangeError('Line is outside the document');
				const text = lines[index].replace(/\r$/, '');
				return Object.freeze({ lineNumber: index, text, range: new Range(index, 0, index, text.length), rangeIncludingLineBreak: index + 1 < lines.length ? new Range(index, 0, index + 1, 0) : new Range(index, 0, index, text.length), firstNonWhitespaceCharacterIndex: text.search(/\S/) < 0 ? text.length : text.search(/\S/), isEmptyOrWhitespace: !text.trim() });
			},
			getWordRangeAtPosition(position, regex) {
				if (regex !== undefined) return unsupported('TextDocument custom word regex');
				const text = this.lineAt(position).text;
				for (const match of text.matchAll(/[\p{L}\p{N}_]+/gu)) {
					if (match.index <= position.character && position.character <= match.index + match[0].length) return new Range(position.line, match.index, position.line, match.index + match[0].length);
				}
				return undefined;
			},
		});
		state.value = value;
		if (live && key !== undefined) documents.set(key, state);
		return value;
	}
	function listenDocument(kind, listener, thisArg, disposables) {
		if (typeof listener !== 'function') throw new TypeError('Document event requires a listener');
		ensureDocumentEvents();
		const entry = { listener, thisArg };
		documentListeners[kind].add(entry);
		const disposable = new Disposable(() => documentListeners[kind].delete(entry));
		disposables?.push(disposable);
		return disposable;
	}
	function ensureDocumentEvents() {
		if (!documentRegistration) {
			documentRegistration = ashWorkspace.registerTextDocumentEvents('ash.documents', (_call, event) => invoke(async () => {
				if (!['open', 'change', 'close'].includes(event.type) || !event.document) throw new TypeError('Invalid document event');
				const value = document(event.document, true);
				if (event.type === 'close') {
					const state = documents.get(event.document.uri);
					state.closed = true;
					documents.delete(event.document.uri);
				}
				const content = event.type === 'change' ? { document: value, contentChanges: event.contentChanges.map(change => ({ ...change, range: new Range(change.range.start, change.range.end) })), reason: event.reason === 'undo' ? 1 : event.reason === 'redo' ? 2 : undefined } : value;
				await Promise.all([...documentListeners[event.type]].map(entry => entry.listener.call(entry.thisArg, content)));
			}));
			subscriptions.push(documentRegistration);
		}
	}
	class Diagnostic {
		constructor(range, message, severity = 0) {
			if (!(range instanceof Range) || typeof message !== 'string' || !message || !Number.isInteger(severity) || severity < 0 || severity > 3) throw new TypeError('Invalid diagnostic');
			Object.assign(this, { range, message, severity });
		}
	}
	function diagnosticCollection(name = '') {
		if (typeof name !== 'string' || name.length > 256) throw new TypeError('Invalid diagnostic collection name');
		ensureDocumentEvents();
		const id = `ash.diagnostics.${++collectionSequence}`;
		let entries = new Map();
		let disposed = false;
		function publish(next) {
			if (disposed) throw new Error('Diagnostic collection is disposed');
			if (next.size > 1024) throw new RangeError('Too many diagnostic resources');
			const payload = [...next].map(([uri, value]) => ({
				uri, version: value.version, diagnostics: value.diagnostics.map(diagnostic => {
					if (!diagnostic || ![0, 1, 2, 3].includes(diagnostic.severity) || typeof diagnostic.message !== 'string' || !diagnostic.message || !(diagnostic.range instanceof Range)) throw new TypeError('Invalid diagnostic');
					if (diagnostic.relatedInformation !== undefined || diagnostic.tags !== undefined || typeof diagnostic.code === 'object') return unsupported('Diagnostic related information/tags/code targets');
					return { start: diagnostic.range.start, end: diagnostic.range.end, message: diagnostic.message, severity: ['error', 'warning', 'information', 'hint'][diagnostic.severity], source: diagnostic.source ?? null, code: diagnostic.code === undefined ? null : String(diagnostic.code) };
				})
			}));
			request({ operation: 'setDiagnostics', collection: id, entries: payload }, 'done');
			entries = next;
		}
		return Object.freeze({
			name,
			set(uri, diagnostics) {
				if (uri === undefined) { publish(new Map()); return; }
				const values = uri instanceof Uri ? [[uri, diagnostics]] : uri;
				if (!Array.isArray(values)) throw new TypeError('Diagnostic entries must be an array');
				const next = new Map(entries);
				const merged = new Map();
				for (const [resource, items] of values) {
					if (!(resource instanceof Uri)) throw new TypeError('Diagnostic resource must be a URI');
					const key = resource.toString();
					if (items === undefined) { next.delete(key); merged.delete(key); }
					else {
						if (!Array.isArray(items) || items.length > 10_000) throw new TypeError('Invalid diagnostic list');
						const combined = [...(merged.get(key) ?? []), ...items];
						merged.set(key, combined);
						next.set(key, { version: observedDocuments.get(globalThis.__ashInvocation(false))?.get(key) ?? null, diagnostics: Object.freeze(combined) });
					}
				}
				publish(next);
			},
			delete(uri) { const next = new Map(entries); next.delete(uri.toString()); publish(next); },
			clear() { publish(new Map()); },
			get(uri) { if (disposed) throw new Error('Diagnostic collection is disposed'); return entries.get(uri.toString())?.diagnostics ?? []; },
			has(uri) { return entries.has(uri.toString()); },
			forEach(callback, thisArg) { for (const [uri, value] of entries) callback.call(thisArg, Uri.parse(uri), value.diagnostics, this); },
			*[Symbol.iterator]() { for (const [uri, value] of entries) yield [Uri.parse(uri), value.diagnostics]; },
			dispose() {
				if (disposed) return;
				// Deactivation has no live client invocation; the Workbench retires its owners.
				if (!ashRuntime.isDisposed && (pending.has(globalThis.__ashInvocation(false)) || typeof globalThis.__ashBackgroundRequest === 'function')) publish(new Map());
				disposed = true;
				entries.clear();
			},
		});
	}
	const completionKinds = ['text', 'method', 'function', 'constructor', 'field', 'variable', 'class', 'interface', 'module', 'property', 'unit', 'value', 'enum', 'keyword', 'snippet', undefined, 'file', 'reference', 'folder', undefined, undefined, undefined, undefined, undefined, 'typeParameter'];
	const completionNames = ['Text', 'Method', 'Function', 'Constructor', 'Field', 'Variable', 'Class', 'Interface', 'Module', 'Property', 'Unit', 'Value', 'Enum', 'Keyword', 'Snippet', 'Color', 'File', 'Reference', 'Folder', 'EnumMember', 'Constant', 'Struct', 'Event', 'Operator', 'TypeParameter'];
	function completionResult(value, snapshot, position) {
		const items = value == null ? [] : Array.isArray(value) ? value : value.items;
		if (!Array.isArray(items) || items.length > 10_000) throw new TypeError('Invalid completion list');
		return {
			isIncomplete: value?.isIncomplete === true, items: items.map((item, index) => {
				const label = typeof item.label === 'string' ? item.label : item.label?.label;
				if (typeof label !== 'string' || !label || (item.kind !== undefined && !completionKinds[item.kind])) throw new TypeError('Invalid completion item');
				if (item.command !== undefined || item.range?.inserting !== undefined) return unsupported('CompletionItem command/insert-replace ranges');
				const range = item.textEdit?.range ?? item.range ?? snapshot.getWordRangeAtPosition(position) ?? new Range(position, position);
				const insertion = item.textEdit?.newText ?? item.insertText ?? label;
				const result = { id: String(index), label, kind: completionKinds[item.kind ?? 0], range, insertText: insertion instanceof SnippetString ? insertion.value : insertion, insertTextFormat: insertion instanceof SnippetString ? 'snippet' : 'plainText' };
				for (const field of ['detail', 'filterText', 'sortText', 'preselect', 'commitCharacters']) if (item[field] !== undefined) result[field] = item[field];
				if (item.documentation !== undefined) result.documentation = typeof item.documentation === 'string' ? item.documentation : item.documentation.value;
				if (item.additionalTextEdits !== undefined) result.additionalTextEdits = item.additionalTextEdits.map(edit => ({ range: edit.range, text: edit.newText }));
				return result;
			})
		};
	}
	function registerTreeDataProvider(provider, options) {
		if (!treeAdmitted) throw new Error('Tree views require the admitted treeView capability');
		if (!options || typeof options.id !== 'string' || !/^[A-Za-z][A-Za-z0-9._-]{0,127}$/.test(options.id) || typeof options.title !== 'string' || !options.title || options.title.length > 512 || typeof provider?.getChildren !== 'function' || typeof provider?.getTreeItem !== 'function') throw new TypeError('Invalid tree provider or view options');
		if (options.containerId !== undefined && (typeof options.containerId !== 'string' || !/^[A-Za-z][A-Za-z0-9._-]{0,127}$/.test(options.containerId))) throw new TypeError('Invalid tree container ID');
		const registrationId = `ash.tree.${++providerSequence}`;
		const reads = new CancellationTokenSource();
		const nodes = new Map();
		const identities = new Map();
		const children = new Map();
		let sequence = 0;
		let disposed = false;
		const retire = handle => {
			for (const child of children.get(handle) ?? []) retire(child);
			children.delete(handle);
			const node = nodes.get(handle);
			if (node) identities.delete(node.element);
			nodes.delete(handle);
		};
		const registration = ashRuntime.registerContribution({ kind: 'treeDataProvider', registrationId, viewId: options.id, title: options.title, ...(options.containerId === undefined ? {} : { containerId: options.containerId }) }, 'tree', (call, payload) => invoke(async () => {
			if (disposed) throw new Error('Tree provider was disposed');
			const node = payload.handle === undefined ? undefined : nodes.get(payload.handle);
			if (payload.handle !== undefined && !node) throw new Error('Tree item has retired');
			const token = call.cancellationToken;
			if (payload.method === 'children') {
				const elements = await provider.getChildren(node?.element, token) ?? [];
				if (!Array.isArray(elements) || elements.length > 10000) throw new TypeError('Tree children must be a bounded array');
				const result = [];
				const handles = new Set();
				const pendingNodes = new Map();
				const pendingIdentities = new Map();
				for (const element of elements) {
					const item = await provider.getTreeItem(element, token);
					if (disposed || token.isCancellationRequested) throw new Error('Tree request was cancelled');
					if (!item || typeof item !== 'object') throw new TypeError('Invalid tree item');
					const label = (typeof item.label === 'string' ? item.label : item.label?.label) ?? item.resourceUri?.path?.split('/').pop();
					if (typeof label !== 'string' || label.length > 4096) throw new TypeError('Tree item requires a bounded label');
					const handle = item.id ?? identities.get(element) ?? pendingIdentities.get(element) ?? `node.${++sequence}`;
					if (typeof handle !== 'string' || !handle || handle.length > 1024 || handles.has(handle) || handle === payload.handle) throw new TypeError('Invalid or duplicate tree item ID');
					const previous = nodes.get(handle);
					if (previous && previous.parent !== payload.handle) throw new TypeError('A tree item must have one parent');
					const collapsibleState = item.collapsibleState ?? 0;
					if (![0, 1, 2].includes(collapsibleState)) throw new TypeError('Invalid tree collapse state');
					const description = item.description === true ? item.resourceUri?.path : item.description === false ? undefined : item.description;
					const tooltip = item.tooltip === undefined || typeof item.tooltip === 'string' ? item.tooltip : { value: item.tooltip.value, supportThemeIcons: item.tooltip.supportThemeIcons === true };
					for (const text of [description, typeof tooltip === 'object' ? tooltip.value : tooltip, item.contextValue, item.accessibilityInformation?.label]) {
						if (text !== undefined && (typeof text !== 'string' || text.length > 4096)) throw new TypeError('Invalid tree description or tooltip');
					}
					if (tooltip && typeof tooltip !== 'string' && typeof tooltip.value !== 'string') throw new TypeError('Invalid tree Markdown tooltip');
					const highlights = typeof item.label === 'object' ? item.label.highlights : undefined;
					if (highlights !== undefined && (!Array.isArray(highlights) || highlights.length > 4096 || highlights.some(range => !Array.isArray(range) || range.length !== 2 || !Number.isInteger(range[0]) || !Number.isInteger(range[1]) || range[0] < 0 || range[1] <= range[0] || range[1] > label.length))) throw new TypeError('Invalid tree label highlights');
					const uri = value => {
						if (value === undefined) return undefined;
						if (!value || typeof value !== 'object' || typeof value.scheme !== 'string' || !/^[A-Za-z][A-Za-z0-9+.-]*$/.test(value.scheme)) throw new TypeError('Invalid tree URI');
						const result = { scheme: value.scheme };
						for (const key of ['authority', 'path', 'query', 'fragment']) {
							if (value[key] !== undefined) {
								if (typeof value[key] !== 'string') throw new TypeError('Invalid tree URI component');
								result[key] = value[key];
							}
						}
						if (JSON.stringify(result).length > 8192) throw new TypeError('Tree URI is too long');
						return result;
					};
					const resourceUri = uri(item.resourceUri);
					const themeIcon = item.iconPath?.id === undefined ? undefined : { id: item.iconPath.id };
					if (themeIcon && (typeof themeIcon.id !== 'string' || !/^[A-Za-z0-9-]{1,128}$/.test(themeIcon.id))) throw new TypeError('Invalid tree icon');
					const icon = themeIcon ? undefined : uri(item.iconPath?.light ?? item.iconPath);
					const iconDark = themeIcon ? undefined : uri(item.iconPath?.dark);
					if (item.checkboxState !== undefined && (![0, 1].includes(item.checkboxState) || typeof provider.setCheckboxState !== 'function')) throw new TypeError('Tree checkboxes require a state and callback');
					let command;
					if (item.command) {
						if (typeof item.command.command !== 'string' || !item.command.command || item.command.command.length > 256 || item.command.arguments !== undefined && (!Array.isArray(item.command.arguments) || item.command.arguments.length > 1024)) throw new TypeError('Invalid tree command');
						command = { id: item.command.command, arguments: item.command.arguments ?? [] };
					}
					pendingNodes.set(handle, { element, parent: payload.handle });
					pendingIdentities.set(element, handle);
					handles.add(handle);
					result.push({
						handle, label, collapsibleState,
						...(highlights === undefined ? {} : { highlights }), ...(resourceUri ? { resourceUri } : {}),
						...(icon ? { icon } : {}), ...(iconDark ? { iconDark } : {}), ...(themeIcon ? { themeIcon } : {}),
						...(item.contextValue === undefined ? {} : { contextValue: item.contextValue }),
						...(item.accessibilityInformation === undefined ? {} : { accessibilityInformation: { label: item.accessibilityInformation.label } }),
						...(description === undefined ? {} : { description }), ...(tooltip === undefined ? {} : { tooltip }),
						...(item.checkboxState === undefined ? {} : { checkboxState: item.checkboxState }),
						editable: item.editable === true && typeof provider.rename === 'function', ...(command ? { command } : {})
					});
				}
				// Validate the complete read before changing handle ownership or retiring old nodes.
				const removed = new Set();
				const collectRemoved = handle => {
					removed.add(handle);
					for (const child of children.get(handle) ?? []) collectRemoved(child);
				};
				for (const handle of children.get(payload.handle) ?? []) if (!handles.has(handle)) collectRemoved(handle);
				if (nodes.size - removed.size + [...handles].filter(handle => !nodes.has(handle)).length > 10000) throw new RangeError('Tree node quota exceeded');
				for (const handle of children.get(payload.handle) ?? []) if (!handles.has(handle)) retire(handle);
				for (const [handle, next] of pendingNodes) {
					const previous = nodes.get(handle);
					if (previous) identities.delete(previous.element);
					identities.set(next.element, handle);
					nodes.set(handle, next);
				}
				children.set(payload.handle, handles);
				return result;
			}
			if (payload.method === 'visibility') { await provider.onDidChangeVisibility?.(payload.visible === true); return null; }
			const transferData = value => {
				if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 32 || JSON.stringify(value).length > 1048576
					|| Object.entries(value).some(([mime, text]) => !/^[a-z0-9.+-]+\/[a-z0-9.+-]{1,128}$/.test(mime) || typeof text !== 'string')) throw new TypeError('Invalid tree data transfer');
				return value;
			};
			if (payload.method === 'drag') {
				if (!Array.isArray(payload.handles) || payload.handles.length > 10000 || payload.handles.some(handle => !nodes.has(handle))) throw new TypeError('Invalid tree drag sources');
				return transferData(await provider.handleDrag?.(payload.handles.map(handle => nodes.get(handle).element), token) ?? {});
			}
			if (payload.method === 'drop') { await provider.handleDrop?.(transferData(payload.data), node?.element, token); return null; }
			if (payload.method === 'selection') {
				const handles = payload.handles ?? (payload.handle === undefined ? [] : [payload.handle]);
				if (!Array.isArray(handles) || handles.some(handle => !nodes.has(handle))) throw new TypeError('Invalid tree selection');
				await provider.onDidChangeSelectionAndFocus?.({ selection: handles.map(handle => nodes.get(handle).element), focus: node?.element });
				if (node) await provider.onDidChangeSelection?.(node.element);
				return null;
			}
			if (!node) throw new Error('Tree operation requires an item');
			if (payload.method === 'expand') { await provider.onDidExpandElement?.(node.element); return null; }
			if (payload.method === 'collapse') { await provider.onDidCollapseElement?.(node.element); return null; }
			if (payload.method === 'checkbox' && typeof provider.setCheckboxState === 'function' && typeof payload.isChecked === 'boolean') { await provider.setCheckboxState(node.element, payload.isChecked ? 1 : 0, token); return null; }
			if (payload.method === 'rename' && typeof provider.rename === 'function' && typeof payload.value === 'string' && payload.value.length <= 32768) { await provider.rename(node.element, payload.value, token); return null; }
			throw new TypeError('Unsupported tree operation');
		}));
		let queued = false;
		let refreshAll = false;
		const refreshHandles = new Set();
		const changed = provider.onDidChangeTreeData?.(element => {
			if (disposed) return;
			const handle = identities.get(element);
			if (handle === undefined) refreshAll = true;
			else refreshHandles.add(handle);
			if (queued) return;
			queued = true;
			const update = Promise.resolve().then(() => {
				queued = false;
				const handles = refreshAll ? undefined : [...refreshHandles];
				refreshAll = false;
				refreshHandles.clear();
				if (!disposed) return request({ operation: 'editorOperation', payload: { method: 'treeViewChanged', registrationId, ...(handles ? { handles } : {}) } }, 'value');
			});
			update.catch(error => { if (!disposed) console.error('Tree refresh failed', error); });
		});
		const lifetime = new Disposable(() => { disposed = true; reads.cancel(); reads.dispose(); changed?.dispose(); registration.dispose(); nodes.clear(); identities.clear(); children.clear(); });
		const control = async (action, handles = [], options) => {
			if (disposed) throw new Error('Tree provider was disposed');
			await request({ operation: 'editorOperation', payload: { method: 'treeViewOperation', registrationId, action, handles, ...(options === undefined ? {} : { options }) } }, 'value');
		};
		const handleFor = element => {
			const handle = identities.get(element);
			if (handle === undefined || !nodes.has(handle)) throw new Error('Tree item is not loaded');
			return handle;
		};
		lifetime.configure = async options => {
			if (disposed) throw new Error('Tree provider was disposed');
			if (options?.dragMimeTypes?.length && typeof provider.handleDrag !== 'function') throw new TypeError('Tree dragging requires handleDrag');
			if (options?.dropMimeTypes?.length && typeof provider.handleDrop !== 'function') throw new TypeError('Tree dropping requires handleDrop');
			await request({ operation: 'editorOperation', payload: { method: 'treeViewOperation', registrationId, action: 'configure', options } }, 'value');
		};
		lifetime.reveal = async (element, options) => {
			const path = [];
			const seen = new Set();
			const prepared = new Map();
			try {
				for (let current = element; current !== undefined && current !== null;) {
					if (disposed) throw new Error('Tree provider was disposed');
					if (seen.has(current) || path.length >= 1000) throw new Error('Invalid tree parent chain');
					seen.add(current);
					let handle = identities.get(current);
					if (handle === undefined) {
						if (typeof provider.getParent !== 'function') throw new Error('Revealing unloaded items requires getParent');
						const item = await provider.getTreeItem(current, reads.token);
						if (disposed) throw new Error('Tree provider was disposed');
						if (!item || typeof item !== 'object' || item.id !== undefined && (typeof item.id !== 'string' || !item.id || item.id.length > 1024)) throw new TypeError('Invalid tree item ID');
						handle = item.id ?? `node.${++sequence}`;
						identities.set(current, handle);
						prepared.set(current, handle);
					}
					path.unshift(handle);
					if (typeof provider.getParent === 'function') current = await provider.getParent(current, reads.token);
					else {
						const parent = nodes.get(handle)?.parent;
						current = parent === undefined ? undefined : nodes.get(parent)?.element;
					}
				}
				await control('reveal', path, options);
			} finally {
				for (const [element, handle] of prepared) { if (!nodes.has(handle)) identities.delete(element); }
			}
		};
		lifetime.expand = elements => control('expand', elements.map(handleFor));
		lifetime.setSelection = elements => control('select', elements.map(handleFor));
		lifetime.collapseAll = () => control('collapseAll');
		subscriptions.push(lifetime);
		return lifetime;
	}
	class SnippetString { constructor(value = '') { this.value = value; } }
	class TreeItem {
		constructor(labelOrResource, collapsibleState = 0) {
			if (labelOrResource instanceof Uri) this.resourceUri = labelOrResource;
			else this.label = labelOrResource;
			this.collapsibleState = collapsibleState;
		}
	}
	function localizeMessage(messageOrOptions, ...parameters) {
		const message = typeof messageOrOptions === 'string' ? messageOrOptions : messageOrOptions?.message;
		if (typeof message !== 'string') throw new TypeError('Localization requires a message');
		let values = parameters.length === 1 && parameters[0] && typeof parameters[0] === 'object' ? parameters[0] : parameters;
		let key = message;
		if (typeof messageOrOptions !== 'string') {
			values = messageOrOptions.args ?? {};
			const comment = Array.isArray(messageOrOptions.comment) ? messageOrOptions.comment.join('') : messageOrOptions.comment;
			if (comment) key += '/' + comment;
		}
		const bundle = localization?.bundle;
		const translated = bundle && Object.hasOwn(bundle, key) ? bundle[key] : message;
		return translated.replace(/\{([^}]+)\}/g, (placeholder, name) => Object.hasOwn(values, name) ? String(values[name]) : placeholder);
	}
	const scmBridge = createSCMApi(ashRuntime, request, invoke, promise => serviceOwner()?.push(promise), async (operation, resultKind) => {
		// Provider state belongs to the incarnation, even when a short-lived read callback triggers it.
		if (typeof globalThis.__ashBackgroundRequest !== 'function') return request(operation, resultKind);
		const result = JSON.parse(await globalThis.__ashBackgroundRequest(JSON.stringify(operation)));
		if (result.result !== resultKind) throw new Error(`Invalid result for ${operation.operation}`);
		return result;
	});
	let outputSequence = 0;
	const logChannels = new Map();
	const outputFlushes = new Set();
	let outputEvents;
	const LogLevel = Object.freeze({ Trace: 1, Debug: 2, Info: 3, Warning: 4, Error: 5, Off: 0 });
	function ensureOutputEvents() {
		if (!outputEvents) {
			outputEvents = ashRuntime.registerContribution({ kind: 'outputEvents', registrationId: 'ash.output.events' }, 'outputEvent', (_call, event) => invoke(() => {
				if (!event || typeof event.channelId !== 'string' || !Number.isInteger(event.level) || event.level < 0 || event.level > 5) throw new TypeError('Invalid output log level');
				logChannels.get(event.channelId)?.(event.level);
			}));
			subscriptions.push(outputEvents);
		}
	}

	function createOutputChannel(name, options) {
		if (typeof name !== 'string' || !name.trim() || name.length > 512 || name.includes('\0')) throw new TypeError('Invalid output channel label');
		name = name.trim();
		const logging = typeof options === 'object' && options !== null && options.log === true;
		if (options !== undefined && !logging && (typeof options !== 'string' || !options.trim() || options.length > 256 || options.includes('\0'))) throw new TypeError('Invalid output channel options');
		const channelId = `output.${++outputSequence}`;
		let disposed = false;
		let level = LogLevel.Info;
		const changed = logging ? new EventEmitter() : undefined;

		if (logging) logChannels.set(channelId, next => {
			if (level === next) return;
			level = next;
			changed.fire(level);
		});
		let pending = Promise.resolve();
		const send = operation => {
			pending = pending.catch(() => undefined).then(() => request({ operation: 'editorOperation', payload: { method: 'output', channelId, ...operation } }, 'value'));
			// Retain the entire queue before a callback returns, including chained writes.
			const settled = pending.then(() => undefined, () => undefined);
			outputFlushes.add(settled);
			void settled.then(() => outputFlushes.delete(settled));
			serviceOwner()?.push(settled);
			void pending.catch(error => console.error('Output channel failed', error));
		};
		send({ action: 'create', label: name, kind: logging ? 'log' : 'output', ...(typeof options === 'string' ? { languageId: options } : {}) });
		const writeLog = (severity, message, args) => {
			if (disposed) return;
			if (message instanceof Error) message = message.stack ?? message.message;
			if (typeof message !== 'string') throw new TypeError('Log message must be a string or Error');
			const formatted = message.replace(/%[sdj%]/g, token => {
				if (token === '%%') return '%';
				if (!args.length) return token;
				const value = args.shift();
				return token === '%j' ? JSON.stringify(value) : token === '%d' ? String(Number(value)) : String(value);
			});
			send({ action: 'log', severity, text: [formatted, ...args.map(value => typeof value === 'string' ? value : value instanceof Error ? value.stack ?? value.message : JSON.stringify(value))].join(' ') });
		};
		const channel = {
			name,
			append(text) { if (!disposed) send({ action: 'append', text: String(text) }); },
			appendLine(text) { if (!disposed) send({ action: 'append', text: String(text) + '\n' }); },
			replace(text) { if (!disposed) send({ action: 'replace', text: String(text) }); },
			clear() { if (!disposed) send({ action: 'clear' }); },
			show(preserveFocus = false) { if (!disposed) send({ action: 'show', preserveFocus: typeof preserveFocus === 'number' ? arguments[1] === true : preserveFocus === true }); },
			hide() { if (!disposed) send({ action: 'hide' }); },
			...(logging ? {
				onDidChangeLogLevel: changed.event,
				trace(message, ...args) { writeLog('trace', message, args); },
				debug(message, ...args) { writeLog('debug', message, args); },
				info(message, ...args) { writeLog('information', message, args); },
				warn(message, ...args) { writeLog('warning', message, args); },
				error(message, ...args) { writeLog('error', message, args); },
			} : {}),
			dispose() {
				if (disposed) return;
				disposed = true;
				logChannels.delete(channelId);
				changed?.dispose();
				send({ action: 'dispose' });
			},
		};
		if (logging) Object.defineProperty(channel, 'logLevel', { enumerable: true, get: () => level });
		Object.freeze(channel);
		subscriptions.push(channel);
		return channel;
	}

	const api = contract('ash', {
		views: Object.freeze({ registerTreeDataProvider }),
		LogLevel,
		SpeechToTextStatus: Object.freeze({ Started: 1, Recognizing: 2, Recognized: 3, Stopped: 4, Error: 5 }),
		TextToSpeechStatus: Object.freeze({ Started: 1, Stopped: 2, Error: 3 }),
		KeywordRecognitionStatus: Object.freeze({ Recognized: 1, Stopped: 2 }),
		speech: Object.freeze({
			registerSpeechProvider(identifier, provider) {
				if (!speechAdmitted) throw new Error('Speech providers require the admitted speechProvider capability');
				const registration = ashSpeech.registerSpeechProvider(`ash.speech.${++providerSequence}`, identifier, provider);
				subscriptions.push(registration);
				return registration;
			}
		}),
		TerminalCompletionItem: class TerminalCompletionItem { constructor(label, replacementRange, kind) { this.label = label; this.replacementRange = replacementRange; this.kind = kind; } },
		TerminalCompletionList: class TerminalCompletionList { constructor(items, resourceOptions) { this.items = items; this.resourceOptions = resourceOptions; } },
		TerminalCompletionItemKind: Object.freeze({ File: 0, Folder: 1, Method: 2, Alias: 3, Argument: 4, Option: 5, OptionValue: 6, Flag: 7, SymbolicLinkFile: 8, SymbolicLinkFolder: 9, ScmCommit: 10, ScmBranch: 11, ScmTag: 12, ScmStash: 13, ScmRemote: 14, PullRequest: 15, PullRequestDone: 16 }),
		TerminalQuickFixTerminalCommand: class TerminalQuickFixTerminalCommand { constructor(terminalCommand, shouldExecute) { this.terminalCommand = terminalCommand; this.shouldExecute = shouldExecute; } },
		TerminalQuickFixOpener: class TerminalQuickFixOpener { constructor(uri) { this.uri = uri; } },
		TerminalOutputAnchor: Object.freeze({ Top: 0, Bottom: 1 }),
		TerminalProfile: class TerminalProfile { constructor(options) { this.options = options; } },
		scm: scmBridge.api,
		files: Object.freeze({
			readTextFile(path) {
				if (typeof path !== 'string' || !path || path.length > 32768 || path.includes('\0')) throw new TypeError('A workspace file requires a valid path');
				if (ashRuntime.isDisposed || statusDisposed) throw new Error('Ash extension is not active');
				const id = globalThis.__ashInvocation();
				if (!pending.has(id)) throw new Error('Ash file requests require an active callback');
				return request({ operation: 'readWorkspaceFile', path }, 'file').then(response => {
					if (typeof response.text !== 'string') throw new Error('Invalid Ash file response');
					return response.text;
				});
			},
		}),
		env: contract('env', {
			get language() { return windowFacts().language ?? 'en'; },
			onDidChangeLanguage: (listener, thisArg, disposables) => listenWorkspace('localization', listener, thisArg, disposables),
		}),
		l10n: contract('l10n', {
			t: localizeMessage,
			get bundle() { return localization?.bundle; },
			get uri() { return localization?.uri ? Uri.parse(localization.uri) : undefined; },
		}),
		TreeItem, TreeItemCollapsibleState: Object.freeze({ None: 0, Collapsed: 1, Expanded: 2 }), TreeItemCheckboxState: Object.freeze({ Unchecked: 0, Checked: 1 }),
		Task, TaskGroup, ProcessExecution, ShellExecution, CustomExecution, EventEmitter, CancellationTokenSource, DebugConsoleMode: Object.freeze({ Separate: 0, MergeWithParent: 1 }), DebugAdapterExecutable, DebugAdapterServer, DebugAdapterNamedPipeServer, DebugAdapterInlineImplementation,
		TaskScope: Object.freeze({ Global: 1, Workspace: 2 }), TaskPanelKind, TaskRevealKind,
		ShellQuoting: Object.freeze({ Escape: 1, Strong: 2, Weak: 3 }),
		tasks: contract('tasks', {
			get taskExecutions() { return [...activeTaskExecutions.values()]; },
			onDidStartTask: (listener, thisArg, disposables) => listenTask('start', listener, thisArg, disposables),
			onDidEndTask: (listener, thisArg, disposables) => listenTask('end', listener, thisArg, disposables),
			onDidStartTaskProcess: (listener, thisArg, disposables) => listenTask('processStart', listener, thisArg, disposables),
			onDidEndTaskProcess: (listener, thisArg, disposables) => listenTask('processEnd', listener, thisArg, disposables),
			async fetchTasks(filter = {}) {
				if (filter.version !== undefined && typeof filter.version !== 'string' || filter.type !== undefined && typeof filter.type !== 'string') throw new TypeError('Invalid task filter');
				const result = await request({ operation: 'fetchTasks', version: filter.version ?? null, taskType: filter.type ?? null }, 'tasks');
				if (!Array.isArray(result.tasks) || !Array.isArray(result.executions)) throw new TypeError('Invalid task catalog');
				applyTaskSnapshot(result.executions, result.sequence);
				return result.tasks.map(decodeTask);
			},
			async executeTask(task) {
				if (!(task instanceof Task)) throw new TypeError('executeTask requires a Task');
				let fetchedId = fetchedTaskIds.get(task);
				const fetched = fetchedTaskSnapshots.get(task);
				if (fetchedId && (fetched.signature !== taskFingerprint(task) || task.execution instanceof CustomExecution && (fetched.execution !== task.execution || fetched.callback !== task.execution.callback))) {
					// Changed metadata becomes an explicit execution; the original custom
					// callback stays with its provider and is selected separately below.
					fetchedTaskIds.delete(task);
					fetchedTaskSnapshots.delete(task);
					fetchedId = undefined;
				}
				if (!fetchedId && !providedTaskIds.has(task)) providedTaskIds.set(task, `provided.${++providedTaskSequence}`);
				const taskId = fetchedId ?? providedTaskIds.get(task);
				const customId = fetchedCustomExecutions.get(task.execution);
				const originalCustom = customId && typeof task.execution.callback !== 'function' ? { id: customId, execution: task.execution } : undefined;
				const provided = fetchedId ? null : encodeTask(task, taskId, providedCustomExecutions, originalCustom?.execution);
				const pending = pendingTaskExecutions.get(taskId) ?? { task, count: 0 };
				pending.count++;
				pendingTaskExecutions.set(taskId, pending);
				let result;
				try {
					result = await request({ operation: 'executeTask', taskId: fetchedId ?? originalCustom?.id ?? null, task: provided }, 'taskExecution');
					return decodeTaskExecution(result.execution, task, result.sequence);
				} finally {
					if (--pending.count === 0) pendingTaskExecutions.delete(taskId);
					if (pending.count === 0) {
						providedCustomExecutions.delete(taskId);
						for (const [id, handle] of taskExecutionHandles) {
							const key = fetchedTaskIds.get(handle.task) ?? providedTaskIds.get(handle.task);
							if (key === taskId && !activeTaskExecutions.has(id)) { taskExecutionHandles.delete(id); taskStateSequences.delete(id); }
						}
					}
				}
			},
			registerTaskProvider(type, provider) {
				ensureTaskEvents();
				if (taskTypes.has(type)) throw new Error(`Task provider '${type}' is already registered`);
				const registrationId = `ash.tasks.${++providerSequence}`;
				const ids = new Map();
				const customExecutions = new Map();
				let sequence = 0;
				const handle = ashTasks.registerTaskProvider(registrationId, type, {
					provideTasks: context => invoke(async () => {
						const tasks = await provider.provideTasks(context.cancellationToken) ?? [];
						if (!Array.isArray(tasks) || tasks.length > 10000) throw new TypeError('Invalid task list');
						const current = new Set(tasks.map(task => JSON.stringify([task.definition, task.name])));
						for (const [key, id] of ids) if (!current.has(key)) { ids.delete(key); customExecutions.delete(id); }
						return tasks.map(task => {
							const key = JSON.stringify([task.definition, task.name]);
							if (!ids.has(key)) ids.set(key, `task.${++sequence}`);
							return encodeTask(task, ids.get(key), customExecutions);
						});
					}),
					resolveTask: (context, value) => invoke(async () => {
						if (!provider.resolveTask) return undefined;
						const task = decodeTask(value);
						const resolved = await provider.resolveTask(task, context.cancellationToken);
						if (resolved === undefined) return undefined;
						if (resolved.definition !== task.definition) throw new Error('resolveTask must retain the exact TaskDefinition');
						return encodeTask(resolved, value.id, customExecutions);
					}),
					createTaskTerminal: (_context, executionId, definition) => invoke(async () => {
						const execution = customExecutions.get(executionId);
						if (!execution) throw new Error('Custom task is no longer provided');
						return await execution.callback(definition);
					}),
				});
				taskTypes.add(type);
				return new Disposable(() => { try { handle.dispose(); } finally { ids.clear(); customExecutions.clear(); taskTypes.delete(type); } });
			},
		}),
		debug: contract('debug', {
			get activeDebugSession() { return activeDebugSession; },
			get activeStackItem() { return activeStackItem; },
			onDidChangeActiveStackItem: (listener, thisArg, disposables) => listenDebug('stackItem', listener, thisArg, disposables),
			asDebugSourceUri(source, session = activeDebugSession) {
				if (!source || typeof source !== 'object' || Array.isArray(source)) throw new TypeError('Invalid debug source');
				if (source.sourceReference !== undefined && source.sourceReference > 0) {
					if (!Number.isSafeInteger(source.sourceReference) || !/^[A-Za-z0-9._-]{1,256}$/.test(session?.id ?? '')) throw new TypeError('A debug source reference requires a session');
					const path = source.path || source.name || `source-${source.sourceReference}`;
					if (typeof path !== 'string' || path.includes('\0') || path.length > 32768) throw new TypeError('Invalid debug source path');
					return Uri.from({ scheme: 'debug', path: path.startsWith('/') ? path : '/' + path, query: `session=${session.id}&ref=${source.sourceReference}` });
				}
				if (typeof source.path !== 'string' || !source.path || source.path.includes('\0') || source.path.length > 32768) throw new TypeError('A debug source requires a path or reference');
				const path = /^(?:[a-z]:[\\/]|\\\\)/i.test(source.path) ? source.path.replaceAll('\\', '/') : source.path;
				if (path.startsWith('//')) {
					const slash = path.indexOf('/', 2);
					return Uri.from({ scheme: 'file', authority: slash < 0 ? path.slice(2) : path.slice(2, slash), path: slash < 0 ? '/' : path.slice(slash) });
				}
				return Uri.from({ scheme: 'file', path: path.startsWith('/') ? path : '/' + path });
			},
			get breakpoints() { return Object.freeze([...debugBreakpoints.values()]); },
			onDidChangeBreakpoints: (listener, thisArg, disposables) => listenDebug('breakpoints', listener, thisArg, disposables),
			addBreakpoints: points => changeBreakpoints(points, false),
			removeBreakpoints: points => changeBreakpoints(points, true),
			onDidStartDebugSession: (listener, thisArg, disposables) => listenDebug('start', listener, thisArg, disposables),
			onDidTerminateDebugSession: (listener, thisArg, disposables) => listenDebug('end', listener, thisArg, disposables),
			onDidChangeActiveDebugSession: (listener, thisArg, disposables) => listenDebug('active', listener, thisArg, disposables),
			onDidReceiveDebugSessionCustomEvent: (listener, thisArg, disposables) => listenDebug('custom', listener, thisArg, disposables),
			startDebugging(folder, nameOrConfiguration, options) {
				if (options && typeof options.id === 'string' && debugSessions.get(options.id)?.handle === options) options = { parentSession: options };
				let encoded;
				if (options !== undefined) {
					if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => !['parentSession', 'lifecycleManagedByParent', 'consoleMode', 'noDebug', 'suppressSaveBeforeStart'].includes(key)) || [options.noDebug, options.lifecycleManagedByParent, options.suppressSaveBeforeStart].some(value => value !== undefined && typeof value !== 'boolean') || options.consoleMode !== undefined && ![0, 1].includes(options.consoleMode)) throw new TypeError('Invalid Debug session options');
					if (options.parentSession !== undefined && debugSessions.get(options.parentSession?.id)?.handle !== options.parentSession) throw new TypeError('Invalid parent Debug session');
					const { parentSession, ...values } = options;
					encoded = { ...values, ...(parentSession === undefined ? {} : { parentSessionId: parentSession.id }) };
				}
				if (typeof nameOrConfiguration !== 'string' && (!nameOrConfiguration || typeof nameOrConfiguration !== 'object')) throw new TypeError('Debugging requires a name or configuration');
				return request({ operation: 'startDebugging', folder: folder?.uri?.toString() ?? null, configuration: nameOrConfiguration, ...(encoded === undefined ? {} : { options: encoded }) }, 'debugStarted').then(result => result.started);
			},
			stopDebugging(session) {
				if (session !== undefined && typeof session.id !== 'string') throw new TypeError('Invalid debug session');
				return request({ operation: 'stopDebugging', sessionId: session?.id ?? null }, 'done').then(() => undefined);
			},
			registerDebugConfigurationProvider(type, provider, triggerKind = 1) {
				const methods = ['provideDebugConfigurations', 'resolveDebugConfiguration', 'resolveDebugConfigurationWithSubstitutedVariables'];
				if (!provider || !methods.some(method => typeof provider[method] === 'function') || methods.some(method => provider[method] !== undefined && typeof provider[method] !== 'function')) throw new TypeError('Debug configuration provider requires callbacks');
				const folder = value => {
					if (value === undefined) return undefined;
					if (typeof value?.uri !== 'string' || typeof value.name !== 'string' || !Number.isSafeInteger(value.index) || value.index < 0) throw new TypeError('Invalid Debug workspace folder');
					return Object.freeze({ uri: Uri.parse(value.uri), name: value.name, index: value.index });
				};
				const callbacks = {};
				if (provider.provideDebugConfigurations) callbacks.provideDebugConfigurations = (context, value) => invoke(() => provider.provideDebugConfigurations(folder(value), context.cancellationToken));
				if (provider.resolveDebugConfiguration) callbacks.resolveDebugConfiguration = (context, value, config) => invoke(() => provider.resolveDebugConfiguration(folder(value), config, context.cancellationToken));
				if (provider.resolveDebugConfigurationWithSubstitutedVariables) callbacks.resolveDebugConfigurationWithSubstitutedVariables = (context, value, config) => invoke(() => provider.resolveDebugConfigurationWithSubstitutedVariables(folder(value), config, context.cancellationToken));
				return ashDebug.registerDebugConfigurationProvider(`ash.debugConfiguration.${++providerSequence}`, type, callbacks, triggerKind);
			},
			registerDebugAdapterTrackerFactory(type, factory) {
				if (typeof type !== 'string' || !type || typeof factory?.createDebugAdapterTracker !== 'function') { throw new TypeError('Invalid Debug Adapter tracker factory'); }
				return ashDebug.registerDebugAdapterTrackerFactory(`ash.debugTracker.${++providerSequence}`, type, {
					createDebugAdapterTracker: (_context, snapshot) => invoke(async () => {
						const tracker = await factory.createDebugAdapterTracker(debugSession(snapshot));
						if (!tracker) { return undefined; }
						const callbacks = {};
						for (const operation of ['onWillStartSession', 'onWillReceiveMessage', 'onDidSendMessage', 'onWillStopSession', 'onError', 'onExit']) {
							if (tracker[operation] === undefined) { continue; }
							if (typeof tracker[operation] !== 'function') { throw new TypeError('Invalid Debug Adapter tracker callback'); }
							callbacks[operation] = (_context, ...args) => invoke(() => tracker[operation].apply(tracker, args));
						}
						return callbacks;
					}),
				});
			},
			registerDebugAdapterDescriptorFactory(type, factory) {
				if (!debuggerTypes.has(type) || registeredDebuggerTypes.has(type)) throw new Error(`Debug adapter type '${type}' is undeclared or already registered`);
				const handle = ashDebug.registerDebugAdapterDescriptorFactory(`ash.debug.${++providerSequence}`, type, {
					createDebugAdapterDescriptor: (_context, value, session, executable) => invoke(async () => {
						const descriptor = await factory.createDebugAdapterDescriptor(debugSession({ ...session, type: value.type, name: value.name, configuration: value }), executable === undefined ? undefined : new DebugAdapterExecutable(executable.program, executable.arguments, { ...(executable.cwd === undefined ? {} : { cwd: executable.cwd }), ...(executable.env === undefined ? {} : { env: executable.env }) }));
						if (descriptor === undefined || descriptor === null) return descriptor;
						if (descriptor instanceof DebugAdapterInlineImplementation) {
							const implementation = descriptor.implementation;
							if (typeof implementation?.handleMessage !== 'function' || typeof implementation.onDidSendMessage !== 'function' || typeof implementation.dispose !== 'function') { throw new TypeError('Invalid inline Debug Adapter implementation'); }
							return {
								implementation: {
									handleMessage: (_context, message) => invoke(() => implementation.handleMessage(message)),
									onDidSendMessage: listener => implementation.onDidSendMessage(listener),
									dispose: context => context ? invoke(() => implementation.dispose()) : implementation.dispose(),
								}
							};
						}
						if (descriptor instanceof DebugAdapterServer) { return { connection: { type: 'server', port: descriptor.port, ...(descriptor.host === undefined ? {} : { host: descriptor.host }) } }; }
						if (descriptor instanceof DebugAdapterNamedPipeServer) { return { connection: { type: 'namedPipe', path: descriptor.path } }; }
						if (!(descriptor instanceof DebugAdapterExecutable)) return unsupported('Debug adapter descriptor');
						return { program: descriptor.command, arguments: descriptor.args, ...(descriptor.options?.cwd === undefined ? {} : { cwd: descriptor.options.cwd }), ...(descriptor.options?.env === undefined ? {} : { env: descriptor.options.env }) };
					}),
				});
				registeredDebuggerTypes.add(type);
				return new Disposable(() => { handle.dispose(); registeredDebuggerTypes.delete(type); });
			},
		}),
		StatusBarAlignment: Object.freeze({ Left: 1, Right: 2 }),
		DebugConfigurationProviderTriggerKind: Object.freeze({ Initial: 1, Dynamic: 2 }),
		ExtensionMode: Object.freeze({ Production: 1, Development: 2, Test: 3 }),
		ExtensionKind: Object.freeze({ UI: 1, Workspace: 2 }),
		ResolvedAuthority, ManagedResolvedAuthority, RemoteAuthorityResolverError, WorkspaceEdit,
		FileType: Object.freeze({ Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 }),
		SymbolKind: Object.freeze({ File: 0, Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5, Property: 6, Field: 7, Constructor: 8, Enum: 9, Interface: 10, Function: 11, Variable: 12, Constant: 13, String: 14, Number: 15, Boolean: 16, Array: 17, Object: 18, Key: 19, Null: 20, EnumMember: 21, Struct: 22, Event: 23, Operator: 24, TypeParameter: 25 }),
		CodeActionKind: class CodeActionKind { constructor(value) { this.value = value; } },
		Disposable, Position, Range, Location, Breakpoint, SourceBreakpoint, FunctionBreakpoint, DebugThread, DebugStackFrame, Uri, Diagnostic, SnippetString,
		DiagnosticSeverity: Object.freeze({ Error: 0, Warning: 1, Information: 2, Hint: 3 }),
		CompletionItemKind: Object.freeze(Object.fromEntries(completionNames.flatMap((name, index) => completionKinds[index] ? [[name, index]] : []))),
		CompletionTriggerKind: Object.freeze({ Invoke: 0, TriggerCharacter: 1, TriggerForIncompleteCompletions: 2 }),
		CompletionItem: class CompletionItem { constructor(label, kind) { this.label = label; this.kind = kind; } },
		CompletionList: class CompletionList { constructor(items = [], isIncomplete = false) { this.items = items; this.isIncomplete = isIncomplete; } },
		TextEdit: class TextEdit { constructor(range, newText) { this.range = range; this.newText = newText; } static replace(range, newText) { return new this(range, newText); } static insert(position, newText) { return new this(new Range(position, position), newText); } static delete(range) { return new this(range, ''); } },
		Hover: class Hover { constructor(contents, range) { this.contents = Array.isArray(contents) ? contents : [contents]; this.range = range; } },
		MarkdownString: class MarkdownString {
			constructor(value = '') { this.value = value; }
			appendText(value) { this.value += value.replace(/[\\`*_{}[\]()#+.!-]/g, '\\$&'); return this; }
			appendMarkdown(value) { this.value += value; return this; }
		},
		mods: contract('mods', { register: registerMod }),
		commands: contract('commands', {
			async execute(command, ...args) {
				if (typeof command !== 'string' || !command || command.includes('\0')) throw new TypeError('execute requires a command ID');
				if (command === 'ash.openWith') {
					const [resource, viewType, options] = args;
					const editor = editorContexts.get(globalThis.__ashInvocation(false));
					command = '_workbench.openWith';
					args = [resource.toJSON(), viewType, [typeof options === 'number' ? options : options?.viewColumn ?? -1], editor?.groupId];
				}
				if (command === 'reopenActiveEditorWith' && args.length === 1) {
					const editor = editorContexts.get(globalThis.__ashInvocation(false));
					if (editor) args.push({ groupId: editor.groupId, editorIndex: editor.editorIndex });
				}
				const result = await request({ operation: 'executeCommand', command, arguments: args }, 'command');
				return result.hasValue === false ? undefined : result.value;
			},
			register(command, callback, thisArg) {
				if (typeof callback !== 'function' || !titles.has(command)) throw new TypeError('Command must be declared in package.json');
				const contribution = configuration.manifest?.contributes?.commands?.find(entry => entry.command === command) ?? configuration.commands.find(entry => entry.command === command);
				const menus = Object.entries(configuration.manifest?.contributes?.menus ?? {}).flatMap(([menu, entries]) => entries.filter(entry => entry.command === command).map(({ command: _command, ...entry }) => ({ menu, ...entry })));
				return ashRuntime.registerContribution({ kind: 'command', registrationId: command, command, title: titles.get(command), ...(contribution.category !== undefined ? { category: contribution.category } : {}), ...(contribution.enablement !== undefined ? { enablement: contribution.enablement } : {}), ...(contribution.icon ? { icon: contribution.icon.slice(2, -1) } : {}), ...(menus.length ? { menus } : {}) }, 'execute', (_call, payload) => invoke(() => {
					const editor = payload.activeEditor;
					editorContexts.set(globalThis.__ashInvocation(false), editor);
					activeEditor = editor ? { document: { uri: Uri.from(editor.resource) }, viewColumn: editor.viewColumn } : undefined;
					const [first, ...rest] = payload.arguments ?? [];
					const ref = first?.$ashComment;
					if (ref && menus.some(({ menu }) => menu.startsWith('comments/') || menu.startsWith('commentsView/'))) {
						const handle = commentControllers.get(ref.controllerId);
						if (!handle || handle.registrationId !== ref.registrationId) throw new Error('Comment controller is no longer available');
						const argument = handle.resolve(ref);
						const failed = error => {
							if (!ref.threadId && argument.thread && !argument.thread.comments.length) argument.thread.dispose();
							throw error;
						};
						try { return Promise.resolve(callback.call(thisArg, argument, ...rest)).catch(failed); }
						catch (error) { return failed(error); }
					}
					return callback.apply(thisArg, payload.arguments);
				}));
			},
		}),
		CommentThreadCollapsibleState: Object.freeze({ Collapsed: 0, Expanded: 1 }),
		CommentMode: Object.freeze({ Editing: 0, Preview: 1 }),
		CommentThreadState: Object.freeze({ Unresolved: 0, Resolved: 1 }),
		comments: contract('comments', { createCommentController }),
		chat: contract('chat', {
			registerSessionProvider,
			registerChatWorkspaceContextProvider: (id, provider) => registerChatContextProvider('workspace', id, provider),
			registerChatExplicitContextProvider: (id, provider) => registerChatContextProvider('explicit', id, provider),
			registerChatResourceContextProvider: (selector, id, provider) => registerChatContextProvider('resource', id, provider, selector),
		}),
		window: contract('window', {
			async openComparison(input, options, sideBySide = false) {
				if (!input || typeof input !== 'object' || Array.isArray(input) || !['diff', 'binaryDiff', 'multiDiff'].includes(input.kind)) throw new TypeError('A comparison requires a diff, binaryDiff or multiDiff input');
				if (typeof sideBySide !== 'boolean') throw new TypeError('Comparison sideBySide must be a boolean');
				await request({ operation: 'editorOperation', payload: { method: 'open', input, ...(options === undefined ? {} : { options }), sideBySide } }, 'value');
			},
			registerTerminalCompletionProvider(provider, ...triggerCharacters) {
				if (!terminalCompletionsAdmitted) throw new Error('Terminal completions require the admitted terminalCompletionProvider capability');
				if (typeof provider?.provideTerminalCompletions !== 'function') throw new TypeError('Invalid terminal completion provider');
				const terminals = new Map();
				const registration = ashTerminals.registerTerminalCompletionProvider(`ash.terminalCompletions.${++providerSequence}`, triggerCharacters, (context, payload) => invoke(async () => {
					let entry = terminals.get(payload.terminal.id);
					if (!entry) {
						entry = { snapshot: payload.terminal };
						entry.terminal = contract('Terminal', { get name() { return entry.snapshot.name; }, get processId() { return Promise.resolve(entry.snapshot.processId ?? undefined); } });
						terminals.set(payload.terminal.id, entry);
						if (terminals.size > 256) terminals.delete(terminals.keys().next().value);
					}
					entry.snapshot = payload.terminal;
					const result = await provider.provideTerminalCompletions(entry.terminal, { commandLine: payload.commandLine, cursorIndex: payload.cursorIndex }, context.cancellationToken);
					if (!result?.resourceOptions) return result;
					return { items: result.items, resourceOptions: { ...result.resourceOptions, cwd: result.resourceOptions.cwd.toString() } };
				}));
				return new Disposable(() => { registration.dispose(); terminals.clear(); });
			},
			registerTerminalQuickFixProvider(id, provider) {
				if (!terminalQuickFixesAdmitted) throw new Error('Terminal quick fixes require the admitted terminalQuickFixProvider capability');
				const selector = configuration.manifest?.contributes?.terminalQuickFixes?.find(value => value.id === id);
				if (!selector || typeof provider?.provideTerminalQuickFixes !== 'function') throw new TypeError('Terminal quick fixes require a declared selector and provider');
				return ashTerminals.registerTerminalQuickFixProvider(`ash.terminalQuickFixes.${++providerSequence}`, id, selector,
					(context, match) => invoke(() => provider.provideTerminalQuickFixes(match, context.cancellationToken)),
					(_context, command) => invoke(() => api.commands.execute(command.command, ...(command.arguments ?? []))));
			},
			registerTerminalLinkProvider(provider) {
				if (!terminalLinksAdmitted) throw new Error('Terminal link providers require the admitted terminalLinkProvider capability');
				if (typeof provider?.provideTerminalLinks !== 'function' || typeof provider?.handleTerminalLink !== 'function') throw new TypeError('Invalid terminal link provider');
				const terminals = new Map();
				const handle = ashTerminals.registerTerminalLinkProvider(`ash.terminalLinks.${++providerSequence}`, {
					provideTerminalLinks: (context, payload) => invoke(() => {
						// Preserve the public object identity for repeated requests from one
						// terminal without retaining an unbounded set of closed terminals.
						let entry = terminals.get(payload.terminal.id);
						if (!entry) {
							entry = { snapshot: payload.terminal, processId: Promise.resolve(payload.terminal.processId ?? undefined) };
							entry.terminal = contract('Terminal', { get name() { return entry.snapshot.name; }, get processId() { return entry.processId; } });
							terminals.set(payload.terminal.id, entry);
							if (terminals.size > 256) terminals.delete(terminals.keys().next().value);
						}
						if (entry.snapshot.processId !== payload.terminal.processId) entry.processId = Promise.resolve(payload.terminal.processId ?? undefined);
						entry.snapshot = payload.terminal;
						return provider.provideTerminalLinks({ line: payload.line, terminal: entry.terminal }, context.cancellationToken);
					}),
					handleTerminalLink: (_context, link) => invoke(() => provider.handleTerminalLink(link)),
				});
				return new Disposable(() => { handle.dispose(); terminals.clear(); });
			},
			registerTerminalProfileProvider(id, provider) {
				const declaration = terminalProfiles.find(profile => profile.id === id);
				if (!declaration || typeof provider?.provideTerminalProfile !== 'function') throw new TypeError('Terminal profile requires a declared ID and provideTerminalProfile callback');
				const handle = ashTerminals.registerTerminalProfileProvider(`ash.terminalProfile.${++providerSequence}`, id, declaration.title, {
					createTerminalProfile: context => invoke(async () => {
						const profile = await provider.provideTerminalProfile(context.cancellationToken);
						if (profile === undefined || profile === null) return undefined;
						const options = profile.options;
						if (!options || typeof options !== 'object') throw new TypeError('provideTerminalProfile must return a TerminalProfile');
						const result = { name: options.name ?? declaration.title };
						if (options.pty) result.pty = options.pty;
						else {
							if (options.shellPath !== undefined) {
								if (typeof options.shellPath !== 'string' || !options.shellPath) throw new TypeError('Terminal profile shellPath must be a nonempty string');
								result.shellPath = options.shellPath;
							}
							if (options.shellArgs !== undefined && typeof options.shellArgs !== 'string' && !Array.isArray(options.shellArgs)) throw new TypeError('Terminal profile shellArgs must be a string or array');
							if (options.shellArgs !== undefined) result.shellArgs = options.shellArgs;
							if (options.cwd !== undefined) result.cwd = typeof options.cwd === 'string' ? options.cwd : options.cwd.fsPath;
							if (options.env !== undefined) result.env = options.env;
						}
						if (options.iconPath?.id) result.icon = options.iconPath.id;
						if (options.color?.id) result.color = options.color.id;
						return result;
					}),
				});
				return new Disposable(() => handle.dispose());
			},
			createOutputChannel,
			get activeTextEditor() { return activeEditor; },
			registerCustomEditorProvider,
			registerImageEditorProvider,
			registerCanvasProvider,
			async showImageEditor(viewType, options) {
				if (!imageEditorAdmitted) throw new Error('Image editors require the admitted imageEditor capability');
				if (typeof viewType !== 'string' || !['screen', 'selection'].includes(options?.source)) throw new TypeError('Invalid image editor request');
				await request({ operation: 'editorOperation', payload: { method: 'showImageEditor', viewType, source: options.source } }, 'value');
			},
			createStatusBarItem,
			showInformationMessage: (text, ...items) => message('information', text, ...items),
			showWarningMessage: (text, ...items) => message('warning', text, ...items),
			showErrorMessage: (text, ...items) => message('error', text, ...items),
			async showQuickPick(items, options = {}) {
				if (!Array.isArray(items) || options.canPickMany) return unsupported('window.showQuickPick input/multi-select');
				if (options.placeHolder !== undefined && typeof options.placeHolder !== 'string' || items.some(item => typeof item !== 'string' && (
					!item || typeof item.label !== 'string'
					|| item.description !== undefined && typeof item.description !== 'string'
					|| item.detail !== undefined && typeof item.detail !== 'string'
					|| item.separator !== undefined && typeof item.separator !== 'string'
					|| item.alwaysShow !== undefined && typeof item.alwaysShow !== 'boolean'
				))) throw new TypeError('Invalid Quick Pick item or placeholder');
				const entries = items.map(item => typeof item === 'string' ? { label: item } : {
					label: item.label,
					...(item.description === undefined ? {} : { description: item.description }),
					...(item.detail === undefined ? {} : { detail: item.detail }),
					...(item.separator === undefined ? {} : { separator: item.separator }),
					...(item.alwaysShow === undefined ? {} : { alwaysShow: item.alwaysShow }),
				});
				const { index } = await request({ operation: 'showQuickPick', items: entries, placeholder: options.placeHolder ?? '' }, 'selection');
				return index === null ? undefined : items[index];
			},
		}),
		workspace: contract('workspace', {
			fs: contract('workspace.fs', {
				async readFile(uri) { return Uint8Array.from((await request({ operation: 'readResourceFile', uri: uri.toString() }, 'resourceFile')).bytes); },
				async stat(uri) { const value = await request({ operation: 'statResource', uri: uri.toString() }, 'resourceStat'); return { type: value.fileType, size: value.size, mtime: value.mtime, ctime: 0 }; },
				async readDirectory(uri) { return (await request({ operation: 'readResourceDirectory', uri: uri.toString() }, 'resourceDirectory')).entries; },
			}),
			async applyEdit(edit) {
				const changes = await encodeWorkspaceEdit(edit);
				if (changes.entries.some(entry => entry.kind !== 'textDocument')) return unsupported('workspace.applyEdit file operations');
				const values = changes.entries.map(entry => ({ uri: entry.resource, version: documents.get(entry.resource)?.snapshot.version, edits: entry.edits.map(edit => ({ start: edit.range.start, end: edit.range.end, text: edit.text })) }));
				return (await request({ operation: 'applyEdit', documents: values }, 'applied')).applied;
			},
			registerRemoteAuthorityResolver: (prefix, resolver) => ashWorkspace.registerRemoteAuthorityResolver(prefix, resolver, Uri),
			onDidChangeConfiguration: (listener, thisArg, disposables) => listenWorkspace('configuration', listener, thisArg, disposables),
			onDidChangeWorkspaceFolders: (listener, thisArg, disposables) => listenWorkspace('workspace', listener, thisArg, disposables),
			get workspaceFolders() { return getWorkspaceFolders(); },
			get name() { return windowFacts().workspaceName ?? getWorkspaceFolders()?.[0]?.name; },
			get workspaceFile() { const uri = windowFacts().workspaceFile; return uri === null ? undefined : Uri.parse(uri); },
			get rootPath() { return getWorkspaceFolders()?.[0]?.uri.fsPath; },
			getWorkspaceFolder: resource => workspaceFolder(resource),
			getConfiguration: (section, scope) => getConfiguration(section, scope),
			get textDocuments() { return [...documents.values()].map(state => { observeDocument(state.snapshot); return state.value; }); },
			onDidOpenTextDocument: (listener, thisArg, disposables) => listenDocument('open', listener, thisArg, disposables),
			onDidChangeTextDocument: (listener, thisArg, disposables) => listenDocument('change', listener, thisArg, disposables),
			onDidCloseTextDocument: (listener, thisArg, disposables) => listenDocument('close', listener, thisArg, disposables),
			async openTextDocument(uri) {
				if (typeof uri === 'string') uri = Uri.file(uri);
				if (!(uri instanceof Uri)) return unsupported('workspace.openTextDocument overload');
				const result = await request({ operation: 'readDocument', uri: uri.toString() }, 'document');
				return document(result.document, true);
			},
		}),
		languages: contract('languages', {
			createDiagnosticCollection: diagnosticCollection,
			registerDocumentFormattingEditProvider: (selector, provider) => registerLanguageOperation(selector, 'formatting', provider, 'provideDocumentFormattingEdits'),
			onDidChangeJsonSchemas: (listener, thisArg, disposables) => listenWorkspace('jsonSchemas', listener, thisArg, disposables),
			async getJsonSchemaContributions() {
				const result = await request({ operation: 'editorOperation', payload: { method: 'jsonSchemaContributions' } }, 'value');
				const values = jsonValue(result.value);
				if (!Array.isArray(values) || values.length > 4096 || values.some(value => !value || typeof value.uri !== 'string' || !Array.isArray(value.fileMatch) || value.fileMatch.some(pattern => typeof pattern !== 'string') || !value.schema || typeof value.schema !== 'object' || Array.isArray(value.schema))) throw new TypeError('Invalid JSON schema contributions');
				return values;
			},
			registerDefinitionProvider: (selector, provider) => registerLanguageOperation(selector, 'definition', provider, 'provideDefinition'),
			registerReferenceProvider: (selector, provider) => registerLanguageOperation(selector, 'references', provider, 'provideReferences'),
			registerRenameProvider: (selector, provider) => registerLanguageOperation(selector, 'rename', provider, 'provideRenameEdits'),
			registerDocumentSymbolProvider: (selector, provider) => registerLanguageOperation(selector, 'documentSymbols', provider, 'provideDocumentSymbols'),
			registerFoldingRangeProvider: (selector, provider) => registerLanguageOperation(selector, 'foldingRanges', provider, 'provideFoldingRanges'),
			registerDocumentLinkProvider: (selector, provider) => registerLanguageOperation(selector, 'documentLinks', provider, 'provideDocumentLinks'),
			registerCodeActionsProvider: (selector, provider) => registerLanguageOperation(selector, 'codeAction', provider, 'provideCodeActions'),
			registerSelectionRangeProvider: (selector, provider) => registerLanguageOperation(selector, 'selectionRanges', provider, 'provideSelectionRanges'),
			registerWorkspaceSymbolProvider: provider => registerLanguageOperation(['*'], 'workspaceSymbols', provider, 'provideWorkspaceSymbols'),
			registerDocumentHighlightProvider: (selector, provider) => registerLanguageOperation(selector, 'documentHighlights', provider, 'provideDocumentHighlights'),
			registerCompletionItemProvider(selector, provider, ...triggerCharacters) {
				ensureDocumentEvents();
				const entries = Array.isArray(selector) ? selector : [selector];
				if (entries.some(entry => typeof entry !== 'string')) return unsupported('languages.registerCompletionItemProvider selector filters');
				if (typeof provider?.provideCompletionItems !== 'function' || provider.resolveCompletionItem !== undefined) return unsupported('CompletionItemProvider missing provideCompletionItems/resolveCompletionItem');
				const registration = ashLanguages.registerCompletionProvider(`ash.completion.${++providerSequence}`, entries, {
					provideCompletionItems: (call, snapshot, coordinate, context) => invoke(async () => {
						const value = document(snapshot);
						const position = new Position(coordinate.line, coordinate.character);
						const result = await provider.provideCompletionItems(value, position, call.cancellationToken, { triggerKind: context.kind === 'triggerCharacter' ? 1 : context.kind === 'incompleteRefresh' ? 2 : 0, triggerCharacter: context.triggerCharacter });
						return completionResult(result, value, position);
					}),
				}, triggerCharacters);
				subscriptions.push(registration);
				return registration;
			},
			registerHoverProvider(selector, provider) {
				const entries = Array.isArray(selector) ? selector : [selector];
				if (entries.some(entry => typeof entry !== 'string')) return unsupported('languages.registerHoverProvider selector filters');
				const registration = ashLanguages.registerHoverProvider(`ash.hover.${++providerSequence}`, entries, {
					provideHover: (call, snapshot, position) => invoke(async () => {
						const hover = await provider.provideHover(document(snapshot), new Position(position.line, position.character),
							call.cancellationToken);
						return hover == null ? undefined : { contents: hover.contents, ...(hover.range === undefined ? {} : { range: hover.range }) };
					}),
				});
				subscriptions.push(registration);
				return registration;
			},
		}),
	});
	return Object.freeze({
		api,
		activate(context, callback, receiver, capabilities) {
			subscriptions = context.subscriptions;
			ensureOutputEvents();
			environmentAdmitted = capabilities.includes('terminalProfileProvider');
			terminalLinksAdmitted = capabilities.includes('terminalLinkProvider');
			terminalCompletionsAdmitted = capabilities.includes('terminalCompletionProvider');
			terminalQuickFixesAdmitted = capabilities.includes('terminalQuickFixProvider');
			speechAdmitted = capabilities.includes('speechProvider');
			imageEditorAdmitted = capabilities.includes('imageEditor');
			modAdmitted = capabilities.includes('mod');
			canvasAdmitted = capabilities.includes('dataChannel');
			dataChannelAdmitted = capabilities.includes('dataChannel');
			treeAdmitted = capabilities.includes('treeView');
			if (environmentAdmitted) subscriptions.push(ashTerminals.registerEnvironmentVariableCollection('ash.terminalEnvironment', snapshotEnvironment));
			if (initialization) subscriptions.push(ensureWorkspaceEvents());
			// The supervisor supplies the admitted ceiling. Optional API observers must
			// not turn an unrelated command into a rejected registration handshake.
			if (capabilities.includes('taskProvider')) ensureTaskEvents();
			if (capabilities.includes('debugAdapter')) ensureDebugEvents();
			if (capabilities.includes('statusBar')) subscriptions.push(ashWindow.registerStatusBar(statusRegistrationId, statusSnapshot));
			subscriptions.push(new Disposable(() => {
				environmentAdmitted = false;
				speechAdmitted = false;
				imageEditorAdmitted = false;
				modAdmitted = false;
				canvasAdmitted = false;
				dataChannelAdmitted = false;
				treeAdmitted = false;
				environmentMutators.clear();
				scmBridge.dispose();
				statusDisposed = true;
				statusActive = false;
				for (const item of [...statusItems.values()]) item.dispose();
				statusFlushes.clear();
				activeTaskExecutions.clear();
				activeStackItem = undefined;
				taskExecutionHandles.clear();
				pendingTaskExecutions.clear();
				providedCustomExecutions.clear();
				taskStateSequences.clear();
				for (const listeners of Object.values(taskListeners)) listeners.clear();
				for (const listeners of Object.values(debugListeners)) listeners.clear();
				for (const listeners of Object.values(workspaceListeners)) listeners.clear();
				debugSessions.clear();
				debugBreakpoints.clear();
				activeDebugSession = undefined;
			}));
			// Keep the runtime subscription array: host retirement disposes this exact owner.
			const publicContext = Object.freeze({
				subscriptions,
				storage, secrets,
				environmentVariableCollection,
				extensionUri,
				extensionPath: extensionUri.fsPath,
				extensionMode: 1,
				extension,
				asAbsolutePath(relativePath) { return Uri.joinPath(extensionUri, relativePath).fsPath; },
			});
			activationPromise = Promise.resolve().then(() => callback.call(receiver, publicContext)).then(async result => {
				while (outputFlushes.size) await Promise.all([...outputFlushes]);
				activationExports = result;
				statusActive = true;
				return result;
			});
			return activationPromise;
		},
		deactivate() { statusActive = false; },
	});
}
