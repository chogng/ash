import { withAbortSignal } from '../../../../base/common/cancellation.js';
import { raceCancellationError, RunOnceScheduler } from '../../../../base/common/async.js';
import { IdleWebWorkerClient, type IWebWorkerClient } from '../../../../base/common/worker/webWorker.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../base/common/map.js';
import { posix } from '../../../../base/common/path.js';
import { Range } from '../../../../editor/common/core/range.js';
import type { SyntaxProvider } from '../../../../editor/common/languages.js';
import type { LanguageToken, LanguageTokenPresentation, LanguageTokenResult } from '../../../../editor/common/tokens/languageTokens.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { WebWorkerDescriptor } from '../../../../platform/webWorker/browser/webWorkerDescriptor.js';
import { IWebWorkerService } from '../../../../platform/webWorker/browser/webWorkerService.js';
import { chatHighlightChannel, chatHighlightTokenTypes, type HighlightCheckpoint, maximumChatHighlightLength } from './chatHighlightProtocol.js';

const editorLanguageAliases = new Map([
	['dockercompose', 'yaml'], ['dtd', 'xml'], ['gitignore', 'ignore'], ['gitignore_global', 'ignore'],
	['git-blame-ignore-revs', 'ignore'], ['javascriptreact', 'jsx'], ['jsx-tags', 'jsx'],
	['snippets', 'jsonc'], ['starlark', 'python'], ['typescriptreact', 'tsx'],
]);
const highlightIdleTimeout = 60_000;
const maximumCachedTokens = 100_000;

export const ICodeHighlightingService = createDecorator<ICodeHighlightingService>('codeHighlightingService');

export interface ICodeHighlightingService {
	readonly _serviceBrand: undefined;
	highlight(language: string, text: string, signal: AbortSignal): Promise<LanguageTokenResult>;
}

/** Uses the filename for files whose language is not registered in this window. */
export function createCodeHighlightingProvider(highlighter: ICodeHighlightingService): SyntaxProvider {
	return {
		id: 'ash.codeHighlighting',
		languageIds: ['*'],
		tokenPriority: 1,
		provideTokens: (request, token) => {
			return withAbortSignal(token, async signal => {
				const path = request.model?.uri.path;
				const language = request.languageId === 'plaintext' && path
					? (posix.extname(path) || posix.basename(path).match(/^\.[^.]+$/u)?.[0] || '').slice(1)
					: request.languageId;
				if (request.model && request.model.length > maximumChatHighlightLength) return undefined;
				return highlighter.highlight(language, request.snapshot.getText(), signal);
			});
		},
	};
}

/** A window shares one lazy highlighter across its text editors and code blocks. */
export class CodeHighlightingService extends Disposable implements ICodeHighlightingService {
	declare readonly _serviceBrand: undefined;
	private readonly worker = this._register(new IdleWebWorkerClient(() => this.createWorker(), highlightIdleTimeout));
	// Diff previews recreate both models even when their contents are unchanged.
	private readonly results = new LRUCache<string, LanguageTokenResult>(8);
	// Unregistered filename extensions have no grammar in this worker build.
	// Cache that fact without retaining every unhighlighted file as a key.
	private readonly unsupported = new LRUCache<string, true>(64);
	private readonly pending = new Map<string, { users: number; controller: AbortController; result: Promise<LanguageTokenResult>; }>();
	private prefix: { id: string; key: string; text: string; checkpoint: HighlightCheckpoint; } | undefined;
	private readonly forgetResults = this._register(new RunOnceScheduler(() => this.clearResults(), highlightIdleTimeout));

	constructor(@IWebWorkerService private readonly workers: IWebWorkerService, @IThemeService private readonly themes: IThemeService) {
		super();
		this._register(themes.onDidColorThemeChange(() => this.clearResults()));
	}

	async highlight(language: string, text: string, signal: AbortSignal): Promise<LanguageTokenResult> {
		this.assertNotDisposed();
		signal.throwIfAborted();
		const id = language.trim().split(/\s+/u, 1)[0]!.toLowerCase();
		if (!id || id === 'plaintext' || this.unsupported.has(id) || !text.length || text.length > maximumChatHighlightLength) return { tokens: [] };
		const key = `${id.length}:${id}${text}`;
		const cached = this.results.get(key);
		if (cached) {
			this.forgetResults.schedule();
			return cached;
		}
		let pending = this.pending.get(key);
		if (!pending) {
			const controller = new AbortController();
			pending = { users: 0, controller, result: this.compute(key, id, text, controller.signal) };
			this.pending.set(key, pending);
		}
		pending.users++;
		try {
			return await raceCancellationError(pending.result, signal);
		} finally {
			if (--pending.users === 0) {
				this.pending.delete(key);
				if (signal.aborted) pending.controller.abort();
			}
			signal.throwIfAborted();
		}
	}

	private async compute(key: string, id: string, text: string, signal: AbortSignal): Promise<LanguageTokenResult> {
		const language = editorLanguageAliases.get(id) ?? id;
		const base = this.prefix;
		let result: unknown = null;
		let tokens: LanguageToken[] = [];
		if (base?.id === id && text.startsWith(base.text)) {
			const cached = this.results.peek(base.key);
			if (cached) {
				result = await this.worker.request({ language, base: base.checkpoint.requestId, text: text.slice(base.checkpoint.offset) }, signal);
				// A Worker restart, another request, or a theme change can invalidate
				// either half of the checkpoint while the suffix is in flight.
				if (result !== null && this.results.peek(base.key) === cached) tokens = cached.tokens.slice(0, base.checkpoint.tokenCount);
				else result = null;
			}
		}
		if (result === null) result = await this.worker.request({ language, text }, signal);
		signal.throwIfAborted();
		this.assertNotDisposed();
		if (result === 'unsupported') {
			if (id.length <= 128) this.unsupported.set(id, true);
			return { tokens: [] };
		}
		const theme = this.themes.getColorTheme();
		let checkpoint: HighlightCheckpoint | undefined;
		if (result && typeof result === 'object' && 'checkpoint' in result && 'tokens' in result) {
			checkpoint = readCheckpoint(result.checkpoint, text);
			result = result.tokens;
		}
		if (!Array.isArray(result)) throw new TypeError('Invalid chat highlight result');
		const presentations = new Map<string, LanguageTokenPresentation>();
		const modifiers: readonly string[] = [];
		for (const value of result) {
			if (!Array.isArray(value) || value.length !== 4) throw new TypeError('Invalid chat highlight token');
			const [line, start, end, tokenType] = value;
			if (![line, start, end].every(value => Number.isSafeInteger(value) && value >= 1) || end <= start || !chatHighlightTokenTypes.has(tokenType)) {
				throw new TypeError('Invalid chat highlight range or token type');
			}
			let presentation = presentations.get(tokenType);
			if (!presentation) {
				const style = theme.getTokenStyleMetadata(tokenType, modifiers, id);
				const fontStyle = style && (['italic', 'bold', 'underline', 'strikethrough'] as const).filter(key => style[key]);
				presentation = { foreground: style?.foreground === undefined ? undefined : theme.tokenColorMap[style.foreground], fontStyle };
				presentations.set(tokenType, presentation);
			}
			tokens.push({
				range: new Range(line, start, line, end), tokenType, modifiers, presentation,
			});
		}
		if (checkpoint && checkpoint.tokenCount > tokens.length) throw new TypeError('Invalid chat highlight token count');
		const highlighted = { tokens };
		this.prefix = undefined;
		if (tokens.length <= maximumCachedTokens) {
			this.results.set(key, highlighted);
			if (checkpoint) this.prefix = { id, key, text: text.slice(0, checkpoint.offset), checkpoint };
			const oldest = this.results.entries();
			let remaining = 0;
			for (const entry of this.results.values()) remaining += entry.tokens.length;
			for (const [key, entry] of oldest) {
				if (remaining <= maximumCachedTokens) break;
				this.results.delete(key);
				remaining -= entry.tokens.length;
			}
			this.forgetResults.schedule();
		}
		return highlighted;
	}

	private clearResults(): void {
		this.prefix = undefined;
		this.results.clear();
	}

	protected override disposeCore(): void {
		this.clearResults();
		for (const entry of this.pending.values()) entry.controller.abort();
		super.disposeCore();
	}

	private createWorker(): IWebWorkerClient<object> {
		return this.workers.createWorkerClient(new WebWorkerDescriptor({
			label: 'ash-chat-highlighting',
			channel: chatHighlightChannel,
			createWorker: () => new Worker(new URL('./chatHighlightWorker.ts', import.meta.url), { type: 'module', name: 'ash-chat-highlighting' }),
		}));
	}
}

function readCheckpoint(value: unknown, text: string): HighlightCheckpoint {
	const checkpoint = value as HighlightCheckpoint;
	if (!checkpoint || !Number.isSafeInteger(checkpoint.requestId) || checkpoint.requestId < 1
		|| !Number.isSafeInteger(checkpoint.tokenCount) || checkpoint.tokenCount < 0
		|| checkpoint.offset <= 0 || checkpoint.offset !== text.lastIndexOf('\n') + 1) {
		throw new TypeError('Invalid chat highlight checkpoint');
	}
	return checkpoint;
}
