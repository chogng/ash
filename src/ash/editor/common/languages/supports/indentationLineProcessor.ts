import { Range } from '../../core/range.js';
import { ITextModel } from '../../model.js';
import { ILanguageConfigurationService } from '../languageConfigurationRegistry.js';
import { createScopedLineTokens, type ScopedLineTokens } from '../supports.js';
import type { IVirtualModel } from '../autoIndent.js';
import { IViewLineTokens, LineTokens } from '../../tokens/lineTokens.js';
import { StandardTokenType } from '../../encodedTokenAttributes.js';
import { Position } from '../../core/position.js';

/** Filters brackets inside comments, strings and regular expressions around an edit. */
export class IndentationContextProcessor {

	private readonly indentationLineProcessor: IndentationLineProcessor;

	constructor(
		private readonly model: ITextModel,
		languageConfigurationService: ILanguageConfigurationService
	) {
		this.indentationLineProcessor = new IndentationLineProcessor(model, languageConfigurationService);
	}

	/**
	 * Returns the processed text, stripped from the language configuration brackets within the string, comment and regex tokens, around the given range
	 */
	getProcessedTokenContextAroundRange(range: Range): {
		beforeRangeProcessedTokens: IViewLineTokens;
		afterRangeProcessedTokens: IViewLineTokens;
	} {
		const beforeRangeProcessedTokens = this.getProcessedTokensBeforeRange(range);
		const afterRangeProcessedTokens = this.getProcessedTokensAfterRange(range);
		return { beforeRangeProcessedTokens, afterRangeProcessedTokens };
	}

	/** Skip token slicing for ordinary text at a single caret. */
	getProcessedTextAroundRange(range: Range): { before: string; after: string; } {
		if (range.isEmpty()) {
			this.model.tokenization.forceTokenization(range.startLineNumber);
			const tokens = this.model.tokenization.getLineTokens(range.startLineNumber);
			const language = tokens.getLanguageId(0);
			let i = 0;
			while (i < tokens.getCount() && tokens.getStandardTokenType(i) === StandardTokenType.Other && tokens.getLanguageId(i) === language) i++;
			if (i === tokens.getCount()) {
				const text = tokens.getLineContent();
				return { before: text.slice(0, range.startColumn - 1), after: text.slice(range.startColumn - 1) };
			}
		}
		return {
			before: this.getProcessedTokensBeforeRange(range).getLineContent(),
			after: this.getProcessedTokensAfterRange(range).getLineContent(),
		};
	}

	private getProcessedTokensBeforeRange(range: Range): IViewLineTokens {
		this.model.tokenization.forceTokenization(range.startLineNumber);
		const tokens = this.model.tokenization.getLineTokens(range.startLineNumber);
		const end = range.startColumn - 1;
		const scope = createScopedLineTokens(tokens, end);
		const start = isEmbeddedLanguage(tokens, scope) ? scope.firstCharOffset : 0;
		return this.indentationLineProcessor.getProcessedTokens(tokens.sliceAndInflate(start, end, 0));
	}

	private getProcessedTokensAfterRange(range: Range): IViewLineTokens {
		this.model.tokenization.forceTokenization(range.endLineNumber);
		const tokens = this.model.tokenization.getLineTokens(range.endLineNumber);
		const start = range.endColumn - 1;
		const scope = createScopedLineTokens(tokens, start);
		const end = scope.firstCharOffset + scope.getLineLength();
		return this.indentationLineProcessor.getProcessedTokens(tokens.sliceAndInflate(start, end, 0));
	}

	public getProcessedPreviousLineText(range: Range): string {
		const previous = range.startLineNumber - 1;
		if (previous === 0) {
			return '';
		}
		this.model.tokenization.forceTokenization(range.startLineNumber);
		const currentTokens = this.model.tokenization.getLineTokens(range.startLineNumber);
		const currentScope = createScopedLineTokens(currentTokens, range.startColumn - 1);
		if (currentScope.firstCharOffset !== 0) {
			return '';
		}
		this.model.tokenization.forceTokenization(previous);
		const previousTokens = this.model.tokenization.getLineTokens(previous);
		const previousScope = createScopedLineTokens(previousTokens, this.model.getLineMaxColumn(previous) - 1);
		if (currentScope.languageId !== previousScope.languageId) {
			return '';
		}
		return this.indentationLineProcessor.getProcessedTokens(previousScope.toIViewLineTokens()).getLineContent();
	}
}

/**
 * This class performs the actual processing of the indentation lines.
 * The brackets of the language configuration are removed from the regex, string and comment tokens.
 */
export class IndentationLineProcessor {

	constructor(
		private readonly model: IVirtualModel,
		private readonly languageConfigurationService: ILanguageConfigurationService
	) { }

	public getProcessedLine(lineNumber: number): string {
		this.model.tokenization.forceTokenization?.(lineNumber);
		const tokens = this.model.tokenization.getLineTokens(lineNumber);
		return this.getProcessedTokens(tokens).getLineContent();
	}

	/**
	 * Process the line with the given tokens, remove the language configuration brackets from the regex, string and comment tokens.
	 */
	getProcessedTokens(tokens: IViewLineTokens): IViewLineTokens {

		const shouldRemoveBracketsFromTokenType = (tokenType: StandardTokenType): boolean => {
			return tokenType === StandardTokenType.String
				|| tokenType === StandardTokenType.RegEx
				|| tokenType === StandardTokenType.Comment;
		};

		const languageId = tokens.getLanguageId(0);
		const bracketsConfiguration = this.languageConfigurationService.getLanguageConfiguration(languageId).bracketsNew;
		const bracketsRegExp = bracketsConfiguration.getBracketRegExp({ global: true });
		const textAndMetadata: { text: string; metadata: number; }[] = [];
		tokens.forEach((tokenIndex: number) => {
			const tokenType = tokens.getStandardTokenType(tokenIndex);
			let text = tokens.getTokenText(tokenIndex);
			if (shouldRemoveBracketsFromTokenType(tokenType)) {
				text = text.replace(bracketsRegExp, '');
			}
			const metadata = tokens.getMetadata(tokenIndex);
			textAndMetadata.push({ text, metadata });
		});
		const processedLineTokens = LineTokens.createFromTextAndMetadata(textAndMetadata, tokens.languageIdCodec);
		return processedLineTokens;
	}
}

export function isLanguageDifferentFromLineStart(model: ITextModel, position: Position): boolean {
	model.tokenization.forceTokenization(position.lineNumber);
	const lineTokens = model.tokenization.getLineTokens(position.lineNumber);
	const scopedLineTokens = createScopedLineTokens(lineTokens, position.column - 1);
	return isEmbeddedLanguage(lineTokens, scopedLineTokens);
}

function isEmbeddedLanguage(tokens: LineTokens, scope: ScopedLineTokens): boolean {
	return scope.firstCharOffset !== 0 && tokens.getLanguageId(0) !== scope.languageId;
}
