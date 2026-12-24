import { Position } from '../../../../../../editor/common/core/position.js';
import { ITextModel } from '../../../../../../editor/common/model.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import type { Hover, HoverProvider } from '../../../../../../editor/common/languages.js';
import { MarkdownString, MarkdownStringTextNewlineStyle } from '../../../../../../base/common/htmlContent.js';
import { PromptValidator } from './promptValidator.js';
import { PromptFileParser } from '../promptFileParser.js';
import { getAttributeDefinition } from './promptFileAttributes.js';
import { getPromptFileType } from '../promptTypes.js';

export class PromptHoverProvider implements HoverProvider {
	private readonly parser = new PromptFileParser();
	private readonly validator = new PromptValidator();

	public provideHover(document: ITextModel, position: Position, token: CancellationToken): Hover | undefined {
		const type = document.uri && getPromptFileType(document.uri);
		if (token.isCancellationRequested || !document.uri || !type) { return undefined; }
		const source = document.createVersionedSnapshot().getText();
		const parsed = this.parser.parse(document.uri, source);
		const header = parsed.header;
		if (!header?.range.containsPosition(position)) return undefined;
		const attribute = header.attributes.find(attribute => attribute.range.startLineNumber === position.lineNumber && attribute.range.containsPosition(position));
		const keyRange = attribute?.keyRange;
		const definition = attribute && keyRange?.containsPosition(position) ? getAttributeDefinition(attribute.key, type) : undefined;
		const diagnostic = this.validator.validate(parsed).find(diagnostic => diagnostic.code !== 'requiredField' && diagnostic.range.containsPosition(position));
		if (!definition && !diagnostic) return undefined;
		return {
			range: diagnostic?.range ?? keyRange!,
			contents: [...(diagnostic ? [diagnostic.message] : []), ...(definition ? [definition.description] : [])]
				.map(text => new MarkdownString().appendText(text, MarkdownStringTextNewlineStyle.Break)),
		};
	}
}
