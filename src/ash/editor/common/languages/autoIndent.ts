import * as strings from '../../../base/common/strings.js';
import { Range } from '../core/range.js';
import { ITextModel } from '../model.js';
import { IndentAction } from './languageConfiguration.js';
import type { IndentRulesSupport } from './supports/indentRules.js';
import { EditorAutoIndentStrategy } from '../config/editorOptions.js';
import { ILanguageConfigurationService } from './languageConfigurationRegistry.js';
import { IViewLineTokens } from '../tokens/lineTokens.js';
import { IndentationContextProcessor, IndentationLineProcessor, isLanguageDifferentFromLineStart } from './supports/indentationLineProcessor.js';
import { CursorConfiguration } from '../cursorCommon.js';

export interface IVirtualModel {
	tokenization: {
		getLineTokens(lineNumber: number): IViewLineTokens;
		getLanguageId(): string;
		getLanguageIdAtPosition(lineNumber: number, column: number): string;
		forceTokenization?(lineNumber: number): void;
	};
	getLineContent(lineNumber: number): string;
}

interface IIndentConverter {
	shiftIndent(indentation: string): string;
	unshiftIndent(indentation: string): string;
}

interface InheritedIndent {
	readonly indentation: string;
	readonly action: IndentAction.Indent | null;
}

interface PrecedingLine {
	readonly lineNumber: number;
	readonly processed: string;
}

function getPrecedingValidLine(
	model: IVirtualModel,
	lineNumber: number,
	processor: IndentationLineProcessor,
	rules: IndentRulesSupport,
): PrecedingLine | undefined {
	const languageId = model.tokenization.getLanguageIdAtPosition(lineNumber, 0);
	let skipped: PrecedingLine | undefined;
	for (let i = lineNumber - 1; i > 0; i--) {
		if (model.tokenization.getLanguageIdAtPosition(i, 0) !== languageId) {
			// Stay inside the embedded language even if it only contains ignored lines.
			return skipped;
		}
		const processed = processor.getProcessedLine(i);
		if (!rules.shouldIgnore(processed) && !/^\s*$/.test(model.getLineContent(i))) {
			return { lineNumber: i, processed };
		}
		skipped = { lineNumber: i, processed };
	}
	return undefined;
}

function getInheritedIndent(
	model: IVirtualModel,
	lineNumber: number,
	languageConfigurationService: ILanguageConfigurationService,
	source: 'enter' | 'type',
): InheritedIndent | null {
	const rules = languageConfigurationService.getLanguageConfiguration(model.tokenization.getLanguageId()).indentRulesSupport;
	if (!rules) {
		return null;
	}

	let prior = lineNumber - 1;
	while (prior > 0 && model.getLineContent(prior) === '') {
		prior--;
	}
	if (prior === 0) {
		return { indentation: '', action: null };
	}

	const processor = new IndentationLineProcessor(model, languageConfigurationService);
	const preceding = getPrecedingValidLine(model, lineNumber, processor, rules);
	if (!preceding) {
		return null;
	}
	const indentAt = (line: number, action: IndentAction.Indent | null = null): InheritedIndent => ({
		indentation: strings.getLeadingWhitespace(model.getLineContent(line)),
		action,
	});
	const { lineNumber: previous, processed } = preceding;
	if (rules.shouldIncrease(processed) || rules.shouldIndentNextLine(processed)) {
		return indentAt(previous, IndentAction.Indent);
	}
	if (previous === 1 || rules.shouldDecrease(processed)) {
		return indentAt(previous);
	}

	// A chain of single-line indents ends after the first ordinary statement.
	const text = model.getLineContent(previous - 1);
	if (!rules.shouldIncrease(text) && !rules.shouldDecrease(text) && rules.shouldIndentNextLine(text)) {
		let start = previous - 1;
		while (start > 1 && rules.shouldIndentNextLine(processor.getProcessedLine(start - 1))) {
			start--;
		}
		return indentAt(start);
	}

	if (source === 'enter') {
		return indentAt(previous);
	}

	// Typing a closing delimiter looks past manually indented lines.
	for (let i = previous - 1; i > 0; i--) {
		const line = processor.getProcessedLine(i);
		if (rules.shouldIncrease(line)) {
			return indentAt(i, IndentAction.Indent);
		}
		if (rules.shouldIndentNextLine(line)) {
			break;
		}
		if (rules.shouldDecrease(line)) {
			return indentAt(i);
		}
	}
	return indentAt(1);
}

export function getIndentForEnter(
	autoIndent: EditorAutoIndentStrategy,
	model: ITextModel,
	range: Range,
	indentConverter: IIndentConverter,
	languageConfigurationService: ILanguageConfigurationService
): { beforeEnter: string; afterEnter: string; } | null {
	if (autoIndent < EditorAutoIndentStrategy.Full) {
		return null;
	}
	const languageId = model.getLanguageIdAtPosition(range.startLineNumber, range.startColumn);
	const indentRulesSupport = languageConfigurationService.getLanguageConfiguration(languageId).indentRulesSupport;
	if (!indentRulesSupport) {
		return null;
	}

	model.tokenization.forceTokenization(range.startLineNumber);
	const indentationContextProcessor = new IndentationContextProcessor(model, languageConfigurationService);
	const processedContextTokens = indentationContextProcessor.getProcessedTokenContextAroundRange(range);
	const afterEnterProcessedTokens = processedContextTokens.afterRangeProcessedTokens;
	const beforeEnterProcessedTokens = processedContextTokens.beforeRangeProcessedTokens;
	const beforeEnterIndent = strings.getLeadingWhitespace(beforeEnterProcessedTokens.getLineContent());

	const virtualModel = createVirtualModelWithModifiedTokensAtLine(model, range.startLineNumber, beforeEnterProcessedTokens);
	const languageIsDifferentFromLineStart = isLanguageDifferentFromLineStart(model, range.getStartPosition());
	const currentLine = model.getLineContent(range.startLineNumber);
	const currentLineIndent = strings.getLeadingWhitespace(currentLine);
	const beforeEnter = languageIsDifferentFromLineStart ? currentLineIndent : beforeEnterIndent;
	const afterEnterAction = getInheritedIndent(virtualModel, range.startLineNumber + 1, languageConfigurationService, 'enter');
	if (!afterEnterAction) {
		return { beforeEnter, afterEnter: beforeEnter };
	}

	let afterEnterIndent = languageIsDifferentFromLineStart ? currentLineIndent : afterEnterAction.indentation;

	if (afterEnterAction.action === IndentAction.Indent) {
		afterEnterIndent = indentConverter.shiftIndent(afterEnterIndent);
	}

	if (indentRulesSupport.shouldDecrease(afterEnterProcessedTokens.getLineContent())) {
		afterEnterIndent = indentConverter.unshiftIndent(afterEnterIndent);
	}

	return {
		beforeEnter,
		afterEnter: afterEnterIndent
	};
}

/**
 * We should always allow intentional indentation. It means, if users change the indentation of `lineNumber` and the content of
 * this line doesn't match decreaseIndentPattern, we should not adjust the indentation.
 */
export function getIndentActionForType(
	cursorConfig: CursorConfiguration,
	model: ITextModel,
	range: Range,
	ch: string,
	indentConverter: IIndentConverter,
	languageConfigurationService: ILanguageConfigurationService
): string | null {
	const autoIndent = cursorConfig.autoIndent;
	if (autoIndent < EditorAutoIndentStrategy.Full) {
		return null;
	}
	const languageIsDifferentFromLineStart = isLanguageDifferentFromLineStart(model, range.getStartPosition());
	if (languageIsDifferentFromLineStart) {
		// this line has mixed languages and indentation rules will not work
		return null;
	}

	const languageId = model.getLanguageIdAtPosition(range.startLineNumber, range.startColumn);
	const indentRulesSupport = languageConfigurationService.getLanguageConfiguration(languageId).indentRulesSupport;
	if (!indentRulesSupport) {
		return null;
	}

	const indentationContextProcessor = new IndentationContextProcessor(model, languageConfigurationService);
	const { before: beforeRangeText, after: afterRangeText } = indentationContextProcessor.getProcessedTextAroundRange(range);
	const textAroundRange = beforeRangeText + afterRangeText;
	const textAroundRangeWithCharacter = beforeRangeText + ch + afterRangeText;

	// If previous content already matches decreaseIndentPattern, it means indentation of this line should already be adjusted
	// Users might change the indentation by purpose and we should honor that instead of readjusting.
	if (!indentRulesSupport.shouldDecrease(textAroundRange) && indentRulesSupport.shouldDecrease(textAroundRangeWithCharacter)) {
		// after typing `ch`, the content matches decreaseIndentPattern, we should adjust the indent to a good manner.
		// 1. Get inherited indent action
		const r = getInheritedIndent(model, range.startLineNumber, languageConfigurationService, 'type');
		if (!r) {
			return null;
		}

		let indentation = r.indentation;
		if (r.action !== IndentAction.Indent) {
			indentation = indentConverter.unshiftIndent(indentation);
		}

		return indentation;
	}

	const previousLineNumber = range.startLineNumber - 1;
	if (previousLineNumber > 0) {
		const previousLine = model.getLineContent(previousLineNumber);
		if (indentRulesSupport.shouldIndentNextLine(previousLine) && indentRulesSupport.shouldIncrease(textAroundRangeWithCharacter)) {
			const inheritedIndentationData = getInheritedIndent(model, range.startLineNumber, languageConfigurationService, 'type');
			const inheritedIndentation = inheritedIndentationData?.indentation;
			if (inheritedIndentation !== undefined) {
				const currentLine = model.getLineContent(range.startLineNumber);
				const actualCurrentIndentation = strings.getLeadingWhitespace(currentLine);
				const inferredCurrentIndentation = indentConverter.shiftIndent(inheritedIndentation);
				// If the inferred current indentation is not equal to the actual current indentation, then the indentation has been intentionally changed, in that case keep it
				const inferredIndentationEqualsActual = inferredCurrentIndentation === actualCurrentIndentation;
				const textAroundRangeContainsOnlyWhitespace = /^\s*$/.test(textAroundRange);
				const autoClosingPairs = cursorConfig.autoClosingPairs.autoClosingPairsOpenByEnd.get(ch);
				const autoClosingPairExists = autoClosingPairs && autoClosingPairs.length > 0;
				const isChFirstNonWhitespaceCharacterAndInAutoClosingPair = autoClosingPairExists && textAroundRangeContainsOnlyWhitespace;
				if (inferredIndentationEqualsActual && isChFirstNonWhitespaceCharacterAndInAutoClosingPair) {
					return inheritedIndentation;
				}
			}
		}
	}

	return null;
}

function createVirtualModelWithModifiedTokensAtLine(model: ITextModel, modifiedLineNumber: number, modifiedTokens: IViewLineTokens): IVirtualModel {
	const virtualModel: IVirtualModel = {
		tokenization: {
			getLineTokens: (lineNumber: number): IViewLineTokens => {
				if (lineNumber === modifiedLineNumber) {
					return modifiedTokens;
				} else {
					return model.tokenization.getLineTokens(lineNumber);
				}
			},
			getLanguageId: (): string => {
				return model.getLanguageId();
			},
			getLanguageIdAtPosition: (lineNumber: number, column: number): string => {
				return model.getLanguageIdAtPosition(lineNumber, column);
			},
		},
		getLineContent: (lineNumber: number): string => {
			if (lineNumber === modifiedLineNumber) {
				return modifiedTokens.getLineContent();
			} else {
				return model.getLineContent(lineNumber);
			}
		}
	};
	return virtualModel;
}
