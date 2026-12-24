import { noneDisposable } from '../../../../../../base/common/lifecycle.js';
import { ITextModel } from '../../../../../../editor/common/model.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { CodeActionList, CodeActionContext, type CodeAction, CodeActionProvider } from '../../../../../../editor/common/languages.js';
import { localize } from '../../../../../../nls.js';
import { PromptFileParser } from '../promptFileParser.js';
import { getPromptFileType, PromptsType } from '../promptTypes.js';
import { PromptValidator } from './promptValidator.js';

/** Repairs unambiguous draft errors through the editor's versioned workspace edit owner. */
export class PromptCodeActionProvider implements CodeActionProvider {
	public readonly providedCodeActionKinds = ['quickfix'];
	private readonly parser = new PromptFileParser();
	private readonly validator = new PromptValidator();

	public provideCodeActions(document: ITextModel, range: Range, context: CodeActionContext, token: CancellationToken): CodeActionList {
		const type = getPromptFileType(document.uri);
		if (token.isCancellationRequested || document.getLanguageId() !== 'markdown' || !type
			|| context.only?.length && !context.only.some(kind => kind === 'quickfix' || kind === '')) {
			return { actions: [], ...noneDisposable };
		}
		const prompt = this.parser.parse(document.uri, document.createVersionedSnapshot().getText());
		const header = prompt.header;
		if (!header || header.errors.length) { return { actions: [], ...noneDisposable }; }
		const actions: CodeAction[] = [];
		const add = (title: string, range: Range, text: string): void => {
			actions.push({
				title, kind: 'quickfix',
				edit: { edits: [{ resource: document.uri, versionId: document.createVersionedSnapshot().version, textEdit: { range, text } }] },
			});
		};
		for (const diagnostic of this.validator.validate(prompt)) {
			if (!Range.areIntersectingOrTouching(diagnostic.range, range)) { continue; }
			if (diagnostic.code === 'nameMismatch') {
				const attribute = header.getAttribute('name');
				const name = type === PromptsType.skill ? document.uri.path.split('/').at(-2)! : document.uri.path.split('/').at(-1)!.slice(0, -3);
				const valid = type === PromptsType.skill ? /^[a-z0-9]+(?:-[a-z0-9]+)*$/u : /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u;
				if (attribute?.value.type === 'scalar' && ['none', 'single', 'double'].includes(attribute.value.format) && name.length <= 64 && valid.test(name)) {
					add(localize('prompt.definition.fixName', 'Use {0} as name', name), attribute.value.range, JSON.stringify(name));
				}
			}
			if (diagnostic.code === 'loadPolicy' && type === PromptsType.instructions) {
				const load = header.getAttribute('load');
				const patterns = header.getAttribute('patterns');
				if (load?.value.type !== 'scalar' || !['none', 'single', 'double'].includes(load.value.format)) { continue; }
				const policies = patterns?.value.type === 'sequence' && patterns.value.items.length > 0 ? ['contextual'] : ['global', 'on-demand'];
				for (const policy of policies) {
					add(localize('prompt.definition.fixLoad', 'Use {0} loading', policy), load.value.range, policy);
				}
			}
		}
		return { actions, ...noneDisposable };
	}
}
