import { CancellationToken } from '../../../../base/common/cancellation.js';

type ChoiceResult = readonly string[] | Promise<readonly string[]>;

/** Only an explicit search provider receives the current value prefix. */
export interface SlashCommandParameter {
	readonly name: string;
	readonly kind?: 'positional' | 'option';
	readonly description?: string;
	readonly required?: boolean;
	readonly rest?: boolean;
	readonly choices?: readonly string[]
	| ((values: SlashCommandValues, token: CancellationToken) => ChoiceResult)
	| { readonly search: (query: string, values: SlashCommandValues, token: CancellationToken) => ChoiceResult; };
	/** Host commands may have mutually exclusive short and long forms. */
	readonly suggestWhen?: (values: SlashCommandValues) => boolean;
	/** A host command that also resolves unquoted multi-word names on submission. */
	readonly matchesUnquoted?: (name: string) => boolean;
}

export type SlashCommandValues = Readonly<Record<string, string>>;

interface Word {
	readonly start: number;
	readonly end: number;
	readonly text: string;
	readonly option: boolean;
	readonly complete: boolean;
}

/** Keep source offsets so completion replaces one argument, including its quotes. */
function words(source: string): Word[] | undefined {
	const result: Word[] = [];
	let index = 0;
	while (index < source.length) {
		if (/\s/u.test(source[index])) { index++; continue; }
		const start = index;
		let text = '';
		let complete = true;
		const quoted = source[index] === '"';
		if (quoted) {
			index++;
			complete = false;
			while (index < source.length) {
				const char = source[index++];
				if (char === '"') { complete = true; break; }
				if (char === '\\' && (source[index] === '"' || source[index] === '\\')) text += source[index++];
				else text += char;
			}
			if (index < source.length && !/\s/u.test(source[index])) return undefined;
		} else {
			while (index < source.length && !/\s/u.test(source[index])) {
				if (source[index] === '"') return undefined;
				text += source[index++];
			}
		}
		result.push({ start, end: index, text, option: !quoted && text.startsWith('--'), complete });
	}
	return result;
}

export function slashParameterHint(parameters: readonly SlashCommandParameter[]): string {
	return parameters.map(param => {
		const label = param.kind === 'option' ? '--' + param.name + ' <' + param.name + '>' : '<' + param.name + '>';
		return param.required ? label : '[' + label + ']';
	}).join(' ');
}

export function validateSlashParameters(parameters: readonly SlashCommandParameter[]): void {
	const names = new Set<string>();
	let rest = false;
	let optional = false;
	for (const param of parameters) {
		if (!/^[a-z][a-z0-9-]*$/u.test(param.name) || param.name === 'constructor' || names.has(param.name)
			|| (param.kind === 'option' ? param.rest : rest || optional && param.required)) {
			throw new TypeError('Invalid slash command parameter: ' + param.name);
		}
		names.add(param.name);
		if (param.kind !== 'option') {
			rest = !!param.rest;
			optional = !param.required;
		}
	}
}

function scan(parameters: readonly SlashCommandParameter[], tokens: readonly Word[]) {
	const values: Record<string, string> = Object.create(null);
	const positions = parameters.filter(parameter => parameter.kind !== 'option');
	const options = parameters.filter(parameter => parameter.kind === 'option');
	let index = 0;
	let pending: SlashCommandParameter | undefined;
	let restStart: number | undefined;
	for (const word of tokens) {
		if (!word.complete || !word.text) return undefined;
		if (word.option) {
			if (pending) return undefined;
			restStart = undefined;
			pending = options.find(item => '--' + item.name === word.text);
			if (!pending || pending.name in values) return undefined;
		} else if (pending) {
			values[pending.name] = word.text;
			pending = undefined;
		} else {
			const param = positions[index];
			if (!param) return undefined;
			const previous = values[param.name];
			if (param.rest && !previous) restStart = word.start;
			values[param.name] = previous ? previous + ' ' + word.text : word.text;
			if (!param.rest) index++;
		}
	}
	return { values, pending, next: positions[index], restStart, options: options.filter(option => !(option.name in values)) };
}

export function parseSlashParameters(parameters: readonly SlashCommandParameter[], source: string): SlashCommandValues | undefined {
	const tokens = words(source);
	const state = tokens && scan(parameters, tokens);
	if (!state || state.pending || parameters.some(param => param.required && !(param.name in state.values))) return undefined;
	return Object.freeze({ ...state.values });
}

function quote(value: string): string {
	return /\s|"/u.test(value) || value.startsWith('--') ? JSON.stringify(value) : value;
}

export interface SlashParameterSuggestion {
	readonly label: string;
	readonly detail: string;
	readonly insert: string;
	readonly next: boolean;
}

/** Owned by one completion session. Refilter locally while typing the same value. */
export type SlashChoiceCache = WeakMap<SlashCommandParameter, { key: string; choices: readonly string[]; }>;

async function resolveChoices(parameter: SlashCommandParameter, prefix: string, values: SlashCommandValues, token: CancellationToken, cache?: SlashChoiceCache) {
	const provider = parameter.choices;
	if (provider && 'search' in provider) return provider.search(prefix, Object.freeze({ ...values }), token);
	if (typeof provider !== 'function') return provider ?? [];
	const key = JSON.stringify(values);
	const previous = cache?.get(parameter);
	if (previous?.key === key) return previous.choices;
	const choices = await provider(Object.freeze({ ...values }), token);
	if (!token.isCancellationRequested) cache?.set(parameter, { key, choices });
	return choices;
}

export async function suggestSlashParameters(parameters: readonly SlashCommandParameter[], source: string, cursor: number, token = CancellationToken.None, cache?: SlashChoiceCache) {
	if (token.isCancellationRequested) return undefined;
	const tokens = words(source);
	if (!tokens) return undefined;
	const active = tokens.find(word => word.start <= cursor && cursor <= word.end);
	let start = active?.start ?? cursor;
	const end = active?.end ?? cursor;
	let before = tokens.filter(word => word.end <= start);
	// Never re-query an earlier provider or infer word boundaries from its suggestions.
	const first = parameters.find(param => param.kind !== 'option');
	if (first?.matchesUnquoted && before.length > 1 && before.every(word => !word.option && source[word.start] !== '"')) {
		const name = before.map(word => word.text).join(' ');
		if (first.matchesUnquoted(name)) {
			before = [{ ...before[0], text: name }];
		}
	}
	const state = scan(parameters, before);
	if (!state) return undefined;
	const parameter = state.pending ?? state.next;
	const searching = parameter?.choices && 'search' in parameter.choices;
	let prefix = words(source.slice(start, cursor))?.[0]?.text ?? '';
	// A rest value may span several words. Never replace an intervening named option.
	if (searching && parameter.rest && state.restStart !== undefined && !active?.option) {
		start = state.restStart;
		prefix = state.values[parameter.name] + ' ' + prefix;
		delete state.values[parameter.name];
	}
	const query = prefix.toLowerCase();
	const items: SlashParameterSuggestion[] = [];
	const available = (param: SlashCommandParameter, values: SlashCommandValues) => param.suggestWhen?.(values) ?? true;
	const unused = state.options.filter(option => !tokens.some(word => word.start >= end && word.option && word.text === '--' + option.name));
	if (parameter && !active?.option && available(parameter, state.values) && !(parameter.rest && parameter.name in state.values)) {
		const choices = await resolveChoices(parameter, prefix, state.values, token, cache);
		if (token.isCancellationRequested) return undefined;
		for (const label of new Set(choices)) {
			// A search may rank matches by alias, spelling, or an external index.
			if (!label || !searching && !label.toLowerCase().includes(query)) continue;
			const filled = { ...state.values, [parameter.name]: label };
			const next = parameters.some(other => !(other.name in filled) && available(other, filled));
			items.push({ label, detail: parameter.description ?? parameter.name, insert: quote(label), next });
		}
	}
	if (!state.pending && !(state.next?.required && !(state.next.name in state.values))) {
		for (const option of unused) {
			const label = '--' + option.name;
			if (available(option, state.values) && label.startsWith(query)) items.push({ label, detail: option.description ?? option.name, insert: label, next: true });
		}
	}
	// Enter on a fully typed value must submit the command, even when it has optional arguments.
	const exact = active?.complete && !active.option && items.some(item => item.label.toLowerCase() === query);
	const preselect = !exact && (!!query || !!state.pending || !!parameter?.required || !tokens.length);
	return { start, end, query, items, preselect };
}
