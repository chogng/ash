import { createHighlighterCore, type HighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import { bundledLanguages, type BundledLanguage } from 'shiki/langs';
import type { Grammar, LanguageInput, LanguageRegistration, RegexEngine } from 'shiki/types';
import { WebWorkerServer, type WebWorkerRequestHandler } from '../../../../base/common/worker/webWorker.js';
import { start } from '../../../../base/common/worker/workerBootstrap.js';
import { chatHighlightChannel, type HighlightCheckpoint, maximumChatHighlightLength } from './chatHighlightProtocol.js';

const theme = { name: 'ash-token-scopes', type: 'dark' as const, settings: [] };
type HighlightToken = [line: number, start: number, end: number, type: string];
// Shiki does not ship these file grammars. Keep their basic highlighting available before installation.
const fileGrammars = new Map<string, LanguageRegistration>([
	['bazelrc', {
		name: 'bazelrc', scopeName: 'source.bazelrc', repository: {}, patterns: [
			{ name: 'comment.line.number-sign.bazelrc', match: '#.*$' },
			{ name: 'keyword.control.bazelrc', match: '^\\s*[a-z][\\w-]*(?=:|\\s|$)' },
			{ name: 'entity.name.function.bazelrc', match: '(?<=:)[\\w-]+' },
			{ name: 'variable.other.property.bazelrc', match: '(?<!\\S)--[\\w-]+' },
			{ name: 'string.quoted.double.bazelrc', begin: '"', end: '"', patterns: [{ match: '\\\\.' }] },
			{ name: 'string.quoted.single.bazelrc', begin: "'", end: "'" },
		]
	}],
	['ignore', {
		name: 'ignore', scopeName: 'source.ignore', repository: {}, patterns: [
			{ name: 'comment.line.number-sign.ignore', match: '^#.*$' },
			{
				name: 'string.unquoted.ignore', begin: '^(?=.)', end: '$', patterns: [
					{ name: 'constant.character.escape.ignore', match: '\\\\.' },
					{ name: 'keyword.operator.negation.ignore', match: '^!' },
					{ name: 'keyword.operator.wildcard.ignore', match: '[?*]' },
					{ name: 'punctuation.separator.ignore', match: '[/\\[\\]]' },
				]
			},
		]
	}],
]);

type RuleStack = ReturnType<Grammar['tokenizeLine']>['ruleStack'];
interface SavedPrefix extends HighlightCheckpoint {
	readonly grammar: Grammar;
	readonly lineCount: number;
	readonly state: RuleStack | null;
}

class GrammarHighlighter {
	private prefix: SavedPrefix | undefined;
	private highlighter: Promise<HighlighterCore> | undefined;
	private readonly loading = new Map<LanguageInput, Promise<void>>();

	constructor(private readonly createEngine: () => RegexEngine | Promise<RegexEngine>) { }

	async tokenize(load: LanguageInput, language: string, text: string, signal: AbortSignal, requestId: number, base?: number) {
		const highlighter = await (this.highlighter ??= createHighlighterCore({ themes: [theme], langs: [], engine: this.createEngine() }));
		let grammar = this.loading.get(load);
		let coldStart = !grammar;
		if (!grammar) {
			grammar = highlighter.loadLanguage(load);
			this.loading.set(load, grammar);
			void grammar.catch(() => this.loading.delete(load));
		}
		await grammar;
		signal.throwIfAborted();
		// The renderer applies theme styles. An encoded color-token pass would
		// tokenize the same text again just to recover the scopes below.
		const languageGrammar = highlighter.getLanguage(language);
		const prefix = base === undefined ? undefined : this.prefix;
		if (base !== undefined && (!prefix || prefix.requestId !== base || prefix.grammar !== languageGrammar)) return null;
		const offset = prefix?.offset ?? 0;
		if (offset + text.length > maximumChatHighlightLength) throw new TypeError('Invalid chat highlight length');
		const firstRow = prefix?.lineCount ?? 0;
		let state = prefix?.state ?? null;
		const output: HighlightToken[] = [];
		// Grammar scopes repeat across lines. Bound their lifetime to this pass.
		const types = new Map<string, string | null>();
		const lines = text.split(/\r?\n/u);
		let complete = true;
		for (const [row, line] of lines.entries()) {
			// A later append can change the last line's token boundaries, including
			// a trailing CR that becomes part of CRLF. Save the stack before it.
			if (row === lines.length - 1) {
				const end = offset + text.lastIndexOf('\n') + 1;
				this.prefix = complete && end >= 4096 ? {
					requestId, grammar: languageGrammar, state, lineCount: firstRow + row,
					offset: end, tokenCount: (prefix?.tokenCount ?? 0) + output.length,
				} : undefined;
			}
			if (!line.length || line.length >= 2048) continue;
			let result = languageGrammar.tokenizeLine(line, state, 50);
			// Lazy regex compilation can consume the first line's time budget. Retry
			// that line once from its original state before publishing any tokens.
			if (coldStart && result.stoppedEarly) {
				signal.throwIfAborted();
				result = languageGrammar.tokenizeLine(line, state, 50);
			}
			coldStart = false;
			if (result.stoppedEarly) complete = false;
			state = result.ruleStack;
			for (const token of result.tokens) {
				const end = Math.min(token.endIndex, line.length);
				if (end <= token.startIndex) continue;
				for (let index = token.scopes.length - 1; index >= 0; index--) {
					const scope = token.scopes[index]!;
					let type = types.get(scope);
					if (type === undefined) {
						type = tokenType(scope) ?? null;
						types.set(scope, type);
					}
					if (!type) continue;
					output.push([firstRow + row + 1, token.startIndex + 1, end + 1, type]);
					break;
				}
			}
		}
		if (!this.prefix) return output;
		return { tokens: output, checkpoint: { requestId, offset: this.prefix.offset, tokenCount: this.prefix.tokenCount } };
	}
}

class ChatHighlightWorker implements WebWorkerRequestHandler {
	private readonly javascript = new GrammarHighlighter(() => createJavaScriptRegexEngine({ forgiving: true }));
	private readonly oniguruma = new GrammarHighlighter(async () => {
		const [{ createOnigurumaEngine }, { default: wasm }] = await Promise.all([import('shiki/engine/oniguruma'), import('shiki/onig.wasm?url')]);
		return createOnigurumaEngine(fetch(wasm));
	});
	private readonly requiresOniguruma = new Set<LanguageInput>();

	async handleRequest(message: Record<string, unknown>, signal: AbortSignal) {
		const { language, text, requestId, base } = message;
		if (typeof requestId !== 'number' || (base !== undefined && typeof base !== 'number')) throw new TypeError('Invalid chat highlight revision');
		if (typeof language !== 'string' || typeof text !== 'string' || text.length > maximumChatHighlightLength) throw new TypeError('Invalid chat highlight request');
		const load = Object.hasOwn(bundledLanguages, language) ? bundledLanguages[language as BundledLanguage] : fileGrammars.get(language);
		if (!load) return 'unsupported';
		if (!this.requiresOniguruma.has(load)) {
			try {
				return await this.javascript.tokenize(load, language, text, signal, requestId, base);
			} catch {
				signal.throwIfAborted();
				this.requiresOniguruma.add(load);
				if (base !== undefined) return null;
			}
		}
		return this.oniguruma.tokenize(load, language, text, signal, requestId, base);
	}

	handleNotification(): never { throw new TypeError('Unexpected chat highlight notification'); }
}

function tokenType(scope: string): string | undefined {
	if (scope.startsWith('constant.numeric')) return 'number';
	if (scope.startsWith('keyword.operator')) return 'operator';
	if (/^(?:entity\.name\.function|support\.function)\./u.test(scope)) return 'function';
	if (/^(?:entity\.name\.type|entity\.name\.class|support\.type|support\.class)\./u.test(scope)) return 'type';
	if (/^(?:variable\.other\.property|support\.type\.property-name)\./u.test(scope)) return 'property';
	if (scope.startsWith('entity.other.attribute-name.')) return 'attribute';
	switch (scope.split('.', 1)[0]) {
		case 'storage': return 'keyword';
		case 'comment': return 'comment';
		case 'constant': return 'constant';
		case 'keyword': return 'keyword';
		case 'punctuation': return 'punctuation';
		case 'string': return 'string';
		case 'variable': return 'variable';
	}
	return undefined;
}

start(({ port, resources }) => resources.add(new WebWorkerServer(port, chatHighlightChannel, new ChatHighlightWorker())));
