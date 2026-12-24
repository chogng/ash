import { withAbortSignal } from '../../../../base/common/cancellation.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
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
import { chatHighlightChannel, chatHighlightTokenTypes, maximumChatHighlightLength } from './chatHighlightProtocol.js';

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
	private readonly forgetResults = this._register(new RunOnceScheduler(() => this.results.clear(), highlightIdleTimeout));

	constructor(@IWebWorkerService private readonly workers: IWebWorkerService, @IThemeService private readonly themes: IThemeService) {
		super();
		this._register(themes.onDidColorThemeChange(() => this.results.clear()));
	}

	async highlight(language: string, text: string, signal: AbortSignal): Promise<LanguageTokenResult> {
		this.assertNotDisposed();
		signal.throwIfAborted();
		const id = language.trim().split(/\s+/u, 1)[0]!.toLowerCase();
		if (!id || id === 'plaintext' || !text.length || text.length > maximumChatHighlightLength) return { tokens: [] };
		const key = `${id.length}:${id}${text}`;
		const cached = this.results.get(key);
		if (cached) {
			this.forgetResults.schedule();
			return cached;
		}
		const result = await this.worker.request({ language: editorLanguageAliases.get(id) ?? id, text }, signal);
		signal.throwIfAborted();
		this.assertNotDisposed();
		const theme = this.themes.getColorTheme();
		if (!Array.isArray(result)) throw new TypeError('Invalid chat highlight result');
		const tokens: LanguageToken[] = [];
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
		const highlighted = { tokens };
		if (tokens.length <= maximumCachedTokens) {
			this.results.set(key, highlighted);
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

	protected override disposeCore(): void {
		this.results.clear();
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
