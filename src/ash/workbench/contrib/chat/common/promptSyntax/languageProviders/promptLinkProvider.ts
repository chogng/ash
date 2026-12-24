import { ITextModel } from '../../../../../../editor/common/model.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import type { ILinksList, ILink, LinkProvider } from '../../../../../../editor/common/languages.js';
import { localize } from '../../../../../../nls.js';
import { IPathService } from '../../../../../../platform/path/common/pathService.js';
import { PromptFileParser } from '../promptFileParser.js';
import { getPromptFileType } from '../promptTypes.js';

/** Links resolve relative to the exact resource; package access remains with the discovered Skill. */
export class PromptLinkProvider implements LinkProvider {
	private readonly parser = new PromptFileParser();

	constructor(@IPathService private readonly paths: IPathService) { }

	public provideLinks(document: ITextModel, token: CancellationToken): ILinksList {
		if (token.isCancellationRequested || document.getLanguageId() !== 'markdown' || !document.uri || (!getPromptFileType(document.uri) && document.uri.authority !== 'skill')) return { links: [] };
		const body = this.parser.parse(document.uri, document.createVersionedSnapshot().getText()).body;
		const home = this.paths.resolvedUserHome;
		const userHome = home?.scheme === document.uri.scheme && home.authority === document.uri.authority ? home : undefined;
		return {
			links: body?.fileReferences.flatMap(reference => {
				const target = body.resolveFilePath(reference.content, userHome);
				return target ? [{ range: reference.range, url: target.toString(), tooltip: localize('prompt.references.open', 'Open referenced file') }] : [];
			}) ?? []
		};
	}
}
