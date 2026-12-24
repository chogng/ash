import { ITextModel } from '../../../../editor/common/model.js';
import { throwIfCancelled, CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Position } from '../../../../editor/common/core/position.js';
import { Range } from '../../../../editor/common/core/range.js';
import { CompletionContext, CompletionItemKind, CompletionItemInsertTextRule, type CompletionProviderRegistrationOptions, type CompletionCandidateList } from '../../../../editor/common/languages.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { ISnippetsService } from './snippets.js';

export class SnippetCompletionProvider extends Disposable implements CompletionProviderRegistrationOptions {
	public readonly id = 'workbench.snippets';
	public readonly languageIds = ['*'];

	constructor(
		@ISnippetsService private readonly snippets: ISnippetsService,
		@ILanguageFeaturesService features: ILanguageFeaturesService,
	) {
		super();
		const registration = this._register(features.completionProvider.registerGroup([this]));
		this._register(snippets.onDidChange(() => registration.replace([this])));
	}

	public provideCompletionItems(document: ITextModel, position: Position, _context: CompletionContext, token: CancellationToken): CompletionCandidateList | undefined {
		this.assertNotDisposed();
		throwIfCancelled(token);
		const line = document.getLineContent(position.lineNumber);
		const before = line.slice(0, position.column - 1);
		const items: NonNullable<CompletionCandidateList>['suggestions'][number][] = [];
		const exact: typeof items = [];
		for (const snippet of this.snippets.getSnippetsSync(document.getLanguageId())) {
			if (!snippet.prefix) {
				continue;
			}
			const lowerPrefix = snippet.prefix.toLowerCase();
			for (let length = Math.min(before.length, snippet.prefix.length); length > 0; length--) {
				const start = before.length - length;
				const typed = before.slice(start);
				if (!lowerPrefix.startsWith(typed.toLowerCase()) || start > 0 && /[\p{L}\p{N}_]/u.test(before[start - 1])) {
					continue;
				}
				const matches = typed === snippet.prefix ? exact : items;
				matches.push({
					id: snippet.snippetIdentifier,
					label: snippet.prefix,
					kind: CompletionItemKind.Snippet,
					range: Range.fromPositions(new Position(position.lineNumber, start + 1), position),
					insertText: snippet.body,
					insertTextRules: CompletionItemInsertTextRule.InsertAsSnippet,
					detail: snippet.description || snippet.name,
					sortText: snippet.prefix,
				});
				break;
			}
		}
		return exact.length || items.length ? { suggestions: [...exact, ...items], incomplete: false } : undefined;
	}
}
