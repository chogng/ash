import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import type { URI } from '../../../../../base/common/uri.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import type { IChatSideChatRequestOptions } from '../chatSideChatService.js';
import { localize } from '../../../../../nls.js';
import { parseSlashParameters, slashParameterHint, validateSlashParameters, type SlashCommandParameter, type SlashCommandValues } from '../slashCommandParameters.js';

export interface IChatSlashCommandData {
	readonly command: string;
	readonly aliases?: readonly string[];
	readonly detail: string;
	readonly argumentHint?: string;
	readonly parameters?: readonly SlashCommandParameter[];
	readonly executeDuringRequest?: boolean;
	/** Local UI commands never start side chats or receive the composer's attachments. */
	readonly ui?: { readonly runOnAccept?: boolean; readonly requiresTaskInput?: boolean; };
}

type SlashCommandHandler = (prompt: string, sessionResource: URI, options?: IChatSideChatRequestOptions, params?: SlashCommandValues) => Promise<void>;

export const IChatSlashCommandService = createDecorator<IChatSlashCommandService>('chatSlashCommandService');

export interface IChatSlashCommandService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeCommands: import('../../../../../base/common/event.js').Event<void>;
	registerSlashCommand(data: IChatSlashCommandData, handler: SlashCommandHandler): IDisposable;
	getCommands(): readonly IChatSlashCommandData[];
	executeCommand(command: string, prompt: string, sessionResource: URI, options?: IChatSideChatRequestOptions): Promise<void>;
}

/** Owns contributed client commands; input catalogs project this registry for parsing and completion. */
export class ChatSlashCommandService extends Disposable implements IChatSlashCommandService {
	declare readonly _serviceBrand: undefined;
	private readonly commands = new Map<string, { readonly data: IChatSlashCommandData; readonly handler: SlashCommandHandler; }>();
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChangeCommands = this.changed.event;

	registerSlashCommand(data: IChatSlashCommandData, handler: SlashCommandHandler): IDisposable {
		const aliases = Object.freeze([...(data.aliases ?? [])]);
		const names = new Set([data.command, ...aliases]);
		if (!data.detail.trim() || names.size !== aliases.length + 1 || [...names].some(name => !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(name) || this.commands.has(name))) {
			throw new TypeError('Invalid or duplicate client slash command');
		}
		if (data.parameters) {
			validateSlashParameters(data.parameters);
			data = { ...data, argumentHint: data.argumentHint ?? slashParameterHint(data.parameters) };
		}
		const entry = { data: Object.freeze({ ...data, aliases }), handler };
		for (const name of names) this.commands.set(name, entry);
		this.changed.fire();
		return toDisposable(() => {
			if (this.commands.get(data.command) !== entry) return;
			for (const name of names) this.commands.delete(name);
			this.changed.fire();
		});
	}

	getCommands(): readonly IChatSlashCommandData[] { return [...new Set(this.commands.values())].map(entry => entry.data); }

	async executeCommand(command: string, prompt: string, resource: URI, options?: IChatSideChatRequestOptions): Promise<void> {
		const entry = this.commands.get(command);
		if (!entry) throw new Error(`Unknown client slash command: /${command}`);
		const { parameters, argumentHint } = entry.data;
		if (!parameters) return entry.handler(prompt, resource, options);
		const params = parseSlashParameters(parameters, prompt);
		if (!params) throw new Error(localize('chat.slash.invalidParameters', 'Check the arguments for /{0}. Usage: /{0} {1}', command, argumentHint ?? ''));
		await entry.handler(prompt, resource, options, params);
	}

	protected override disposeCore(): void { this.commands.clear(); super.disposeCore(); }
}
