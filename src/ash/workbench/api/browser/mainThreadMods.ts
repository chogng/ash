import { raceCancellationError, timeout } from '../../../base/common/async.js';
import { withAbortSignal, type CancellationToken } from '../../../base/common/cancellation.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { IExtensionHostApi, type ExtensionHostFleetSnapshot, type JsonValue } from '../../../platform/extensions/common/extensionHostApi.js';
import { ILogService } from '../../../platform/log/common/log.js';
import { IChatSlashCommandService } from '../../contrib/chat/common/participants/chatSlashCommands.js';
import { validateSlashParameters, type SlashCommandParameter, type SlashCommandValues } from '../../contrib/chat/common/slashCommandParameters.js';
import { IModSurfaceService, modSlots, type HomeEffectHost, type ModBandUpdate, type ModSlot, type ModView } from '../../services/extensions/browser/modSurface.js';
import { IExtensionService, type ExtensionManifest } from '../../services/extensions/common/extensionService.js';

function invalid(): never { throw new TypeError('Invalid Mod callback result'); }

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) invalid();
	return value as Record<string, unknown>;
}

function text(value: unknown, limit: number): string {
	if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)) invalid();
	return value;
}

function identifier(value: unknown): string {
	const id = text(value, 64);
	if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) invalid();
	return id;
}

function parseChoices(value: unknown): readonly string[] {
	if (!Array.isArray(value) || value.length > 128) invalid();
	const choices = value.map(item => text(item, 128));
	if (choices.some(item => item.trim() !== item) || new Set(choices).size !== choices.length) invalid();
	return Object.freeze(choices);
}

type ChoiceProvider = (values: SlashCommandValues, token: CancellationToken, query?: string) => Promise<readonly string[]>;

/** Only the active registration can bind a dynamic marker to its own callback. */
export function parseModParameters(input: unknown, provider?: (name: string) => ChoiceProvider): readonly SlashCommandParameter[] {
	if (!Array.isArray(input) || !input.length || input.length > 16) invalid();
	const result = input.map((value): SlashCommandParameter => {
		const param = record(value, ['name', 'kind', 'description', 'required', 'rest', 'choices']);
		if (param.kind !== undefined && param.kind !== 'positional' && param.kind !== 'option') invalid();
		if (param.required !== undefined && typeof param.required !== 'boolean') invalid();
		if (param.rest !== undefined && typeof param.rest !== 'boolean') invalid();
		const name = text(param.name, 48);
		let choices: SlashCommandParameter['choices'];
		if (param.choices === 'search' && provider) {
			const complete = provider(name);
			choices = Object.freeze({ search: (query: string, params: SlashCommandValues, token: CancellationToken) => complete(params, token, query) });
		} else if (param.choices === 'dynamic' && provider) {
			choices = provider(name);
		} else if (param.choices !== undefined) {
			choices = parseChoices(param.choices);
			if (!choices.length) invalid();
		}
		return Object.freeze({
			name, kind: param.kind, required: param.required, rest: param.rest, choices,
			description: param.description === undefined ? undefined : text(param.description, 128),
		});
	});
	validateSlashParameters(result);
	return Object.freeze(result);
}

/** Only host widgets cross the boundary. Never interpret markup, styles, arbitrary commands or resource URLs. */
export function parseModView(value: unknown, slots: readonly ModSlot[] = modSlots): ModView {
	const view = record(value, ['kind', 'id', 'title', 'slot', 'source', 'query', 'text', 'actions']);
	const id = identifier(view.id);
	const title = text(view.title, 80);
	const slot = view.slot === undefined ? 'abovePrompt' : slots.find(name => name === view.slot);
	if (!slot || slot !== 'abovePrompt' && view.kind === 'scenes') invalid();
	if (view.kind === 'scenes') {
		if (view.source !== 'mod' && view.source !== 'all' || view.actions !== undefined || view.text !== undefined) invalid();
		const query = view.query === undefined || view.query === '' ? undefined : text(view.query, 128);
		return { kind: 'scenes', id, title, source: view.source, query };
	}
	if (view.kind !== 'band' || view.source !== undefined || view.query !== undefined) invalid();
	const actions = view.actions === undefined ? [] : view.actions;
	if (!Array.isArray(actions) || actions.length > 8 || slot === 'underlay' && actions.length > 0) invalid();
	const body = view.text === undefined ? undefined : text(view.text, 512);
	if (slot === 'underlay') return { kind: 'band', id, title, slot, text: body, actions: [] };
	const names = new Set<string>();
	return {
		kind: 'band', id, title, ...(view.slot === undefined ? {} : { slot }), text: body,
		actions: actions.map(item => {
			const action = record(item, ['id', 'label']);
			const key = identifier(action.id);
			if (names.has(key)) invalid();
			names.add(key);
			return { id: key, label: text(action.label, 48) };
		}),
	};
}

type Invoke = (data: Record<string, JsonValue>, signal: AbortSignal) => Promise<JsonValue>;
interface Binding {
	readonly lifetime: DisposableStore;
	readonly identity: string;
	readonly ready: Promise<void>;
}

/** Join admitted runtime registrations to their exact manifest owner before projecting commands. */
export class MainThreadMods extends Disposable {
	private readonly bindings = new Map<string, Binding>();

	constructor(
		private readonly timeout: number,
		@IExtensionHostApi private readonly runtime: IExtensionHostApi & Partial<HomeEffectHost>,
		@IExtensionService private readonly extensions: IExtensionService,
		@IChatSlashCommandService private readonly slash: IChatSlashCommandService,
		@IModSurfaceService private readonly surface: IModSurfaceService,
		@ILogService private readonly log: ILogService,
	) {
		super();
		this._register(toDisposable(() => this.clear()));
	}

	clear(): void {
		for (const binding of this.bindings.values()) binding.lifetime.dispose();
		this.bindings.clear();
	}

	async update(snapshot: ExtensionHostFleetSnapshot): Promise<void> {
		const declarations = this.extensions.getExtensionPointContributions<ExtensionManifest['contributes']['mods']>('mods');
		const active = new Set<string>();
		for (const owner of snapshot.extensions) {
			if (owner.lifecycle !== 'ready' || owner.incarnation === undefined) continue;
			const declaration = declarations.find(({ description }) => {
				if (description.sourceKind === 'builtIn') return description.id === owner.id && description.packageSha256 === owner.packageDigest;
				const binding = description.runtimeBinding;
				return description.sourceKind === 'plugin' && binding?.runtimeId === owner.id && binding.packageDigest === owner.packageDigest;
			});
			if (!declaration) continue;
			const source = { extensionId: owner.id, incarnation: owner.incarnation, activationGeneration: owner.activationGeneration };
			for (const registration of owner.registrations) {
				if (registration.kind !== 'dataChannel' || registration.channelId !== 'mod.ui.v1') continue;
				const registrationId = registration.registrationId;
				const mod = declaration.value.find(item => registrationId === 'ash.mod.' + item.id);
				if (!mod?.commands && !mod?.homeEffect) continue;
				if (mod.homeEffect && (declaration.description.sourceKind !== 'builtIn' || !this.runtime.attachHomeEffect)) continue;
				const key = JSON.stringify([owner.id, registrationId]);
				active.add(key);
				const identity = JSON.stringify([source, owner.packageDigest, declaration.description.id, mod.commands, mod.homeEffect]);
				const previous = this.bindings.get(key);
				if (previous?.identity === identity) continue;
				previous?.lifetime.dispose();
				const lifetime = new DisposableStore();
				if (mod.homeEffect) {
					lifetime.add(this.surface.registerHomeEffect({
						key: JSON.stringify([declaration.description.id, mod.id]),
						label: declaration.description.displayName,
						toggle: mod.homeEffect,
						attach: (canvas, port) => this.runtime.attachHomeEffect!(source, registrationId, canvas, port),
					}));
					this.bindings.set(key, { identity, lifetime, ready: Promise.resolve() });
					continue;
				}
				const controller = new AbortController();
				lifetime.add(toDisposable(() => controller.abort()));
				const invoke: Invoke = (data, signal) => this.runtime.invoke({
					...source, registrationId, operation: 'receiveData',
					payload: { data: data.type === 'command.complete' ? data : { ...data, slots: this.surface.slots } },
					deadlineUnixMillis: Date.now() + this.timeout,
				}, signal);
				const ready = this.activate(declaration.description.id, mod.id, mod.commands!, invoke, lifetime, controller.signal).catch(error => {
					if (!controller.signal.aborted) this.log.error('mods', 'Could not activate Mod ' + key, error);
					lifetime.dispose();
				});
				this.bindings.set(key, { identity, lifetime, ready });
			}
		}
		for (const [key, binding] of this.bindings) {
			if (active.has(key)) continue;
			binding.lifetime.dispose();
			this.bindings.delete(key);
		}
		await Promise.all(Array.from(this.bindings.values(), binding => binding.ready));
	}

	private async activate(extensionId: string, modId: string, allowed: readonly string[], invoke: Invoke, lifetime: DisposableStore, signal: AbortSignal): Promise<void> {
		const result = await invoke({ type: 'activate' }, signal);
		if (signal.aborted) return;
		if (!Array.isArray(result) || result.length > allowed.length) invalid();
		const names = new Set(allowed);
		// Completion never captures a surface or advances the revision of an in-flight command.
		const complete = (command: string, parameter: string): ChoiceProvider => (params, token, query) => withAbortSignal(token, async caller => {
			const request = AbortSignal.any([signal, caller, AbortSignal.timeout(Math.min(this.timeout, 2000))]);
			if (request.aborted) return [];
			try {
				// Show initial suggestions immediately. Superseded keystrokes need no host round trip.
				if (query) {
					const delay = timeout(200);
					try { await raceCancellationError(delay, request); } finally { delay.cancel(); }
					if (request.aborted) return [];
				}
				const data = { type: 'command.complete', command, parameter, params, ...(query !== undefined && { query }) };
				const choices = await raceCancellationError(invoke(data, request), request);
				return request.aborted ? [] : parseChoices(choices);
			} catch (error) {
				if (!request.aborted) this.log.error('mods', 'Could not complete /' + command + ' for ' + extensionId, error);
				return [];
			}
		});
		const commands = result.map(item => {
			const effect = record(item, ['kind', 'command']);
			const data = record(effect.command, ['name', 'description', 'runOnAccept', 'parameters']);
			const command = identifier(data.name);
			if (effect.kind !== 'register' || !names.delete(command) || data.runOnAccept !== undefined && typeof data.runOnAccept !== 'boolean') invalid();
			const parameters = data.parameters === undefined ? undefined : parseModParameters(data.parameters, name => complete(command, name));
			return { command, detail: text(data.description, 128), parameters, ui: { runOnAccept: data.runOnAccept === true && !parameters?.some(param => param.required) } };
		});
		let current: { view: ModView; controller: AbortController; update?: ModBandUpdate | void; } | undefined;
		let revision = 0;
		const report = (error: unknown) => { if (!signal.aborted) this.log.error('mods', 'Mod interaction failed for ' + extensionId, error); };

		const dispatch = async (command: string, event: Record<string, JsonValue>, request: AbortSignal) => {
			const sequence = ++revision;
			const place = this.surface.capture();
			const effects = await invoke(event, request);
			if (request.aborted || sequence !== revision) return;
			if (!Array.isArray(effects) || effects.length > 1) invalid();
			if (!effects.length) return;
			const effect = record(effects[0], ['kind', 'view', 'id']);
			if (effect.kind === 'close' && effect.view === undefined) {
				if (current?.view.id === identifier(effect.id)) {
					current.controller.abort();
					current = undefined;
				}
				return;
			}
			if (effect.kind !== 'place' || effect.id !== undefined) invalid();
			const view = parseModView(effect.view, this.surface.slots);
			const id = view.id;
			// An action can refresh the same live band without closing its controls or changing focus.
			if (event.type === 'ui.action' && current?.update && current.view.kind === 'band' && view.kind === 'band'
				&& current.view.id === id && (current.view.slot ?? 'abovePrompt') === (view.slot ?? 'abovePrompt')) {
				current.view = view;
				current.update(view);
				return;
			}
			current?.controller.abort();
			const controller = new AbortController();
			const placed = current = { view, controller };
			const visible = AbortSignal.any([signal, controller.signal]);
			try {
				const update = await place({
					command, extensionId, modId, view, signal: visible,
					action: action => {
						if (visible.aborted || placed.view.kind !== 'band' || !placed.view.actions.some(item => item.id === action)) return;
						return dispatch(command, { type: 'ui.action', id, action }, visible).catch(report);
					},
					dismiss: () => {
						if (visible.aborted) return;
						controller.abort();
						current = undefined;
						void invoke({ type: 'ui.dismiss', id }, signal).catch(report);
					},
				});
				if (current === placed) current.update = update;
			} catch (error) {
				controller.abort();
				if (current === placed) current = undefined;
				throw error;
			}
		};
		for (const { command, ...entry } of commands) {
			lifetime.add(this.slash.registerSlashCommand({ command, ...entry }, (args, _resource, options, params) =>
				dispatch(command, { type: 'command.run', command, args: args.trim(), ...(params && { params }) },
					options?.signal ? AbortSignal.any([signal, options.signal]) : signal)));
		}
	}
}
