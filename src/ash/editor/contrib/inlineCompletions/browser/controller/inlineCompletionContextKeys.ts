import { RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';

export abstract class InlineCompletionContextKeys {
	public static readonly inlineSuggestionAlternativeActionVisible = new RawContextKey<boolean>('inlineSuggestionAlternativeActionVisible', false);
	public static readonly inlineEditVisible = new RawContextKey<boolean>('inlineEditIsVisible', false);
	public static readonly tabShouldJumpToInlineEdit = new RawContextKey<boolean>('tabShouldJumpToInlineEdit', false);
	public static readonly tabShouldAcceptInlineEdit = new RawContextKey<boolean>('tabShouldAcceptInlineEdit', false);
	public static readonly cursorAtInlineEdit = new RawContextKey<boolean>('cursorAtInlineEdit', false);
	public static readonly cursorBeforeGhostText = new RawContextKey<boolean>('cursorBeforeGhostText', false);
	public static readonly suppressSuggestions = new RawContextKey<boolean | undefined>('inlineSuggestionSuppressSuggestions', undefined);
	public static readonly inlineSuggestionVisible = new RawContextKey<boolean>('inlineSuggestionVisible', false);
}
