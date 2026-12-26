import type { IChatSlashCommandData } from './participants/chatSlashCommands.js';
import type { SlashCommandParameter } from './slashCommandParameters.js';
import { OPEN_LANGUAGE_SERVERS_COMMAND_ID } from '../../../../platform/language/common/languageServerService.js';
import { localize } from '../../../../nls.js';
import { observableValue } from '../../../../base/common/observable.js';
import { isTaskSlashCommandName, ProductSlashCommands, type SlashCommandDefinition } from '../../../services/chat/common/chatService.js';
import { NEW_CHAT_COMMAND_ID, OPEN_CHAT_SETTINGS_COMMAND_ID, OPEN_CHAT_PERMISSIONS_COMMAND_ID, OPEN_GUARDIAN_SETUP_COMMAND_ID } from './chat.js';

import { OPEN_EXTENSIONS_COMMAND_ID, OPEN_INSTALLED_EXTENSIONS_COMMAND_ID } from '../../../../platform/extensionManagement/common/extensionManagementService.js';

const SLASH_COMMAND_NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export type SlashCommandBinding =
	| { readonly origin: 'ui'; readonly runOnAccept: boolean; }
	| { readonly origin: 'local'; readonly actionId: string; }
	| { readonly origin: 'server'; readonly delivery: 'message' | 'command'; }
	| { readonly origin: 'client'; readonly executeDuringRequest: boolean; };

export type SlashCommandInput =
	| { readonly kind: 'message'; readonly text: string; }
	| { readonly kind: 'unknown'; readonly name: string; }
	| { readonly kind: 'command'; readonly command: SlashCommandDefinition; readonly invokedName: string; readonly binding: SlashCommandBinding; readonly argumentsText: string; };

/** Registers one canonical definition with its Desktop-only execution binding. */
export interface LocalSlashCommandRegistration {
	readonly definition: SlashCommandDefinition;
	readonly parameters?: readonly SlashCommandParameter[];
	readonly actionId: string;
	readonly suggest?: false;
}

interface CatalogEntry {
	readonly command: SlashCommandDefinition;
	readonly parameters?: readonly SlashCommandParameter[];
	readonly binding: SlashCommandBinding;
	readonly aliases: readonly string[];
}

/** Owns the current validated Slash Commands snapshot shared by parsing and completion. */
export class SlashCommandCatalog {
	private local: readonly LocalSlashCommandRegistration[];
	private client: readonly IChatSlashCommandData[] = [];
	private server: readonly SlashCommandDefinition[] = Object.freeze([]);
	private entriesByName: ReadonlyMap<string, CatalogEntry> = new Map();
	private readonly commandSnapshot = observableValue<readonly SlashCommandDefinition[]>(this, Object.freeze([]));
	/** Subscriptions own their listeners; the catalog remains a plain snapshot owner. */
	public readonly onDidChange = this.commandSnapshot.onDidChange;

	constructor(local: readonly LocalSlashCommandRegistration[], server: readonly SlashCommandDefinition[]) {
		this.local = Object.freeze([...local]);
		this.setServerCommands(server);
	}

	get commands(): readonly SlashCommandDefinition[] {
		return this.commandSnapshot.get();
	}

	setLocalCommands(local: readonly LocalSlashCommandRegistration[]): void {
		if (local.length === this.local.length && local.every((entry, index) => entry === this.local[index])) return;
		this.local = Object.freeze([...local]);
		this.rebuild();
	}

	setServerCommands(server: readonly SlashCommandDefinition[]): void {
		this.server = Object.freeze([...server]);
		this.rebuild();
	}

	setClientCommands(commands: readonly IChatSlashCommandData[]): void {
		this.client = commands;
		this.rebuild();
	}

	private rebuild(): void {
		const entriesByName = new Map<string, CatalogEntry>();
		const commands: SlashCommandDefinition[] = [];
		const append = (command: SlashCommandDefinition, binding: SlashCommandBinding, suggest = true, aliases: readonly string[] = [], parameters?: readonly SlashCommandParameter[]): void => {
			const normalized = validateDefinition(command);
			const entry = Object.freeze({ command: normalized, binding, aliases, parameters });
			for (const name of [normalized.name, ...aliases]) {
				validateName(name);
				if (entriesByName.has(name)) throw new RangeError(`Duplicate Slash Command name: /${name}`);
				entriesByName.set(name, entry);
			}
			if (suggest) {
				commands.push(normalized);
			}
		};
		for (const local of this.local) {
			if (!local.actionId.trim()) throw new TypeError(`Local Slash Command /${local.definition.name} requires an action ID`);
			append(local.definition, Object.freeze({ origin: 'local', actionId: local.actionId }), local.suggest, [], local.parameters);
		}
		for (const command of this.client) {
			// An extension must not shadow a local action or a server command.
			if (command.ui && (entriesByName.has(command.command) || this.server.some(item => item.name === command.command))) continue;
			append({ name: command.command, description: command.detail, argumentMode: 'optional', argumentHint: command.argumentHint },
				command.ui ? Object.freeze({ origin: 'ui', runOnAccept: command.ui.runOnAccept === true })
					: Object.freeze({ origin: 'client', executeDuringRequest: command.executeDuringRequest === true }), true, command.aliases, command.parameters);
		}
		for (const command of this.server) {
			const delivery = isTaskSlashCommandName(command.name) ? 'message' : 'command';
			append(command, Object.freeze({ origin: 'server', delivery }));
		}
		this.entriesByName = entriesByName;
		this.commandSnapshot.set(Object.freeze(commands));
	}

	get(name: string): SlashCommandDefinition | undefined {
		return this.entriesByName.get(name)?.command;
	}

	binding(name: string): SlashCommandBinding | undefined {
		return this.entriesByName.get(name)?.binding;
	}

	parameters(name: string): readonly SlashCommandParameter[] | undefined {
		return this.entriesByName.get(name)?.parameters;
	}

	matching(query: string): readonly SlashCommandDefinition[] {
		if (!query) return this.commands;
		const normalizedQuery = query.replace(/[A-Z]/g, character => character.toLowerCase());
		return this.commands
			.flatMap((command, index) => {
				let name = command.name;
				let score = commandMatchScore(name, normalizedQuery) ?? descriptionMatchScore(command.description, normalizedQuery);
				// Show a matching alias only when it was typed, never as a second row for the same action.
				for (const alias of this.entriesByName.get(name)?.aliases ?? []) {
					if (!alias.startsWith(normalizedQuery)) continue;
					const aliasScore = commandMatchScore(alias, normalizedQuery);
					if (aliasScore && (!score || compareMatchScores(aliasScore, score) < 0)) {
						name = alias;
						score = aliasScore;
					}
				}
				return score ? [{ command: name === command.name ? command : Object.freeze({ ...command, name }), index, score }] : [];
			})
			.sort((left, right) => compareMatchScores(left.score, right.score) || left.index - right.index)
			.map(match => match.command);
	}
}

const enum MatchKind {
	Exact,
	Prefix,
	WordPrefix,
	Substring,
	Subsequence,
	DescriptionWordPrefix,
	DescriptionSubstring,
	DescriptionSubsequence,
}

type MatchScore = readonly [kind: MatchKind, gap: number, start: number];

function commandMatchScore(name: string, query: string): MatchScore | undefined {
	if (name === query) return [MatchKind.Exact, 0, 0];
	if (name.startsWith(query)) return [MatchKind.Prefix, 0, 0];
	if ([...query].length < 2) return undefined;
	const wordStart = name.indexOf(`-${query}`);
	if (wordStart >= 0) return [MatchKind.WordPrefix, 0, wordStart + 1];
	const substringStart = name.indexOf(query);
	if (substringStart >= 0) return [MatchKind.Substring, 0, substringStart];
	const characters = [...name];
	const needle = [...query];
	let best: MatchScore | undefined;
	for (let start = 0; start < characters.length; start++) {
		if (characters[start] !== needle[0]) continue;
		let matched = 1;
		for (let end = start + 1; end < characters.length; end++) {
			if (characters[end] !== needle[matched]) continue;
			matched++;
			if (matched === needle.length) {
				const score: MatchScore = [MatchKind.Subsequence, end - start + 1 - needle.length, start];
				if (!best || compareMatchScores(score, best) < 0) best = score;
				break;
			}
		}
	}
	return best;
}

function descriptionMatchScore(description: string, query: string): MatchScore | undefined {
	if ([...query].length < 2) return undefined;
	const normalized = description.replace(/[A-Z]/g, character => character.toLowerCase());
	for (const match of normalized.matchAll(new RegExp(escapeRegExp(query), 'g'))) {
		const start = match.index;
		if (start === 0 || !/[\p{L}\p{N}]/u.test([...normalized.slice(0, start)].at(-1)!)) return [MatchKind.DescriptionWordPrefix, 0, [...normalized.slice(0, start)].length];
	}
	const substringStart = normalized.indexOf(query);
	if (substringStart >= 0) return [MatchKind.DescriptionSubstring, 0, [...normalized.slice(0, substringStart)].length];
	const subsequence = commandMatchScore(normalized, query);
	return subsequence?.[0] === MatchKind.Subsequence
		? [MatchKind.DescriptionSubsequence, subsequence[1], subsequence[2]]
		: undefined;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compareMatchScores(left: MatchScore, right: MatchScore): number {
	return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

export function matchedCharacterIndices(text: string, query: string): readonly number[] {
	if (!query) return [];
	const characters = [...text.replace(/[A-Z]/g, character => character.toLowerCase())];
	const needle = [...query.replace(/[A-Z]/g, character => character.toLowerCase())];
	if (needle.length > characters.length) return [];
	for (let start = 0; start <= characters.length - needle.length; start++) {
		if (needle.every((character, offset) => characters[start + offset] === character)) {
			return needle.map((_, offset) => start + offset);
		}
	}
	let best: { gap: number; start: number; indices: number[]; } | undefined;
	for (let start = 0; start < characters.length; start++) {
		if (characters[start] !== needle[0]) continue;
		const indices = [start];
		for (let index = start + 1; index < characters.length && indices.length < needle.length; index++) {
			if (characters[index] !== needle[indices.length]) continue;
			indices.push(index);
			if (indices.length === needle.length) {
				const gap = index - start + 1 - needle.length;
				if (!best || gap < best.gap || (gap === best.gap && start < best.start)) best = { gap, start, indices };
			}
		}
	}
	return best?.indices ?? [];
}

const productActions: Record<Exclude<keyof typeof ProductSlashCommands, 'side' | 'btw'>, string> = {
	extensions: OPEN_EXTENSIONS_COMMAND_ID,
	plugins: OPEN_INSTALLED_EXTENSIONS_COMMAND_ID,
	skills: 'workbench.action.chat.configure.skills',
	lsp: OPEN_LANGUAGE_SERVERS_COMMAND_ID,
	permission: OPEN_CHAT_PERMISSIONS_COMMAND_ID,
	guardian: OPEN_GUARDIAN_SETUP_COMMAND_ID,
};

export const DesktopSlashCommands: readonly LocalSlashCommandRegistration[] = Object.freeze([
	localCommand('new', 'Start a new chat', NEW_CHAT_COMMAND_ID),
	localCommand('config', localize('chat.settings.openCommand', 'Open chat settings'), OPEN_CHAT_SETTINGS_COMMAND_ID),
	...Object.entries(productActions).map(([id, actionId]): LocalSlashCommandRegistration => {
		const definition = ProductSlashCommands[id as keyof typeof ProductSlashCommands];
		let description = definition.description;
		if (id === 'permission') {
			description = localize('slash.permission.description', description);
		} else if (id === 'guardian') {
			description = localize('slash.guardian.description', description);
		}
		// The sidebar owns Extensions discovery. The typed command remains available.
		return id === 'extensions'
			? { definition: { ...definition, description }, actionId, suggest: false }
			: { definition: { ...definition, description }, actionId };
	}),
]);

export function isCodeWorkflowSlashCommand(text: string): boolean {
	const command = text.trimStart().split(/\s/, 1)[0];
	return command === '/init' || command === '/team';
}

export function parseSlashCommandInput(value: string, catalog: SlashCommandCatalog): SlashCommandInput {
	if (!value.startsWith('/')) return { kind: 'message', text: value };
	const body = value.slice(1);
	const separator = body.search(/\s/);
	const name = separator === -1 ? body : body.slice(0, separator);
	const command = catalog.get(name);
	const binding = catalog.binding(name);
	if (!command || !binding) return { kind: 'unknown', name };
	const argumentsText = separator === -1 ? '' : body.slice(separator).trimStart();
	if (argumentsText && command.argumentMode === 'none') return { kind: 'unknown', name };
	return { kind: 'command', command, invokedName: name, binding, argumentsText };
}

function localCommand(name: string, description: string, actionId: string): LocalSlashCommandRegistration {
	return Object.freeze({ definition: Object.freeze({ name, description, argumentMode: 'none' }), actionId });
}

function validateDefinition(definition: SlashCommandDefinition): SlashCommandDefinition {
	if (!definition || typeof definition !== 'object') throw new TypeError('Slash Command definition must be an object');
	validateName(definition.name);
	if (!definition.description.trim()) throw new TypeError(`Slash Command /${definition.name} requires a description`);
	if (definition.argumentMode !== 'none' && definition.argumentMode !== 'optional') throw new TypeError(`Slash Command /${definition.name} has an invalid argument mode`);
	return Object.freeze({
		name: definition.name,
		description: definition.description,
		argumentMode: definition.argumentMode,
		...(definition.argumentHint ? { argumentHint: definition.argumentHint } : {}),
	});
}

function validateName(name: string): string {
	if (!SLASH_COMMAND_NAME.test(name)) throw new TypeError(`Invalid Slash Command name: ${name}`);
	return name;
}
