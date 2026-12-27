import type { IndentationRule } from '../languageConfiguration.js';

function matches(pattern: RegExp | null | undefined, text: string): boolean {
	if (!pattern) {
		return false;
	}
	if (pattern.global) {
		pattern.lastIndex = 0;
	}
	return pattern.test(text);
}

export class IndentRulesSupport {
	constructor(private readonly rules: IndentationRule) { }

	public shouldIncrease(text: string): boolean {
		return matches(this.rules.increaseIndentPattern, text);
	}

	public shouldDecrease(text: string): boolean {
		return matches(this.rules.decreaseIndentPattern, text);
	}

	public shouldIndentNextLine(text: string): boolean {
		return matches(this.rules.indentNextLinePattern, text);
	}

	public shouldIgnore(text: string): boolean {
		return matches(this.rules.unIndentedLinePattern, text);
	}
}
