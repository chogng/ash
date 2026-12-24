import { CancellationToken } from '../../../../base/common/cancellation.js';
import { type LanguageFeatureRegistry } from '../../../common/languageFeatureRegistry.js';
import { isLanguageFeatureRequestCurrent, type CodeActionProvider, type LanguageCodeActionRequest } from '../../../common/languages.js';
import { CodeActionItem, CodeActionKind, filtersAction, type CodeActionFilter, type CodeActionSet } from '../common/types.js';
import { HierarchicalKind } from '../../../../base/common/hierarchicalKind.js';
import { Disposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { CodeActionList } from '../../../common/languages.js';

/** Owns provider lists and the cancellation subscription, including while queries are pending. */
class CodeActionResults extends Disposable implements CodeActionSet {
	public allActions: readonly CodeActionItem[] = [];
	public validActions: readonly CodeActionItem[] = [];

	constructor(token: CancellationToken) {
		super();
		this._register(token.onCancellationRequested(() => this.dispose()));
		if (token.isCancellationRequested) { this.dispose(); }
	}

	public retain(resource: IDisposable): void {
		if (this.isDisposed) {
			resource.dispose();
		} else {
			this._register(resource);
		}
	}

	public get hasAutoFix(): boolean {
		return this.validActions.some(item => CodeActionKind.QuickFix.contains(new HierarchicalKind(item.action.kind ?? '')) && item.action.isPreferred === true);
	}

	public get hasAIFix(): boolean {
		return this.validActions.some(item => item.action.isAI === true);
	}

	public get allAIFixes(): boolean {
		return this.validActions.every(item => item.action.isAI === true);
	}
}

export async function getCodeActions(
	registry: Pick<LanguageFeatureRegistry<CodeActionProvider>, 'ordered'>,
	request: LanguageCodeActionRequest,
	filter: CodeActionFilter,
	onError: (error: unknown) => void,

): Promise<CodeActionSet> {
	const actions: CodeActionItem[] = [];
	const result = new CodeActionResults(request.token);
	try {
		for (const provider of registry.ordered(request.model)) {
			if (!isLanguageFeatureRequestCurrent(request)) { break; }
			let list: CodeActionList | undefined;
			try {
				list = await provider.provideCodeActions(request.model, request.range, { diagnostics: request.diagnostics, only: request.only }, request.token) ?? undefined;
				if (!list) continue;
				if (!Array.isArray(list.actions) || typeof list.dispose !== 'function') throw new TypeError('Invalid code action list');
				if (!isLanguageFeatureRequestCurrent(request)) { break; }
				const accepted: CodeActionItem[] = [];
				for (const original of list.actions) {
					const item = new CodeActionItem(original, provider);
					if (request.only && !request.only.some(kind => item.action.kind === kind || item.action.kind?.startsWith(kind + '.'))) { continue; }
					if (filtersAction(filter, item.action)) { accepted.push(item); }
				}
				if (list) {
					result.retain(list);
					list = undefined;
				}
				actions.push(...accepted);
			} catch (error) {
				if (isLanguageFeatureRequestCurrent(request)) { onError(error); }
			} finally {
				// Failed validation and late provider replies never transfer ownership.
				list?.dispose();
			}
		}
		if (!isLanguageFeatureRequestCurrent(request)) {
			actions.length = 0;
			result.dispose();
		}
		result.allActions = Object.freeze(actions);
		result.validActions = Object.freeze(actions.filter(item => item.action.disabledReason === undefined));
		return result;
	} catch (error) {
		result.dispose();
		throw error;
	}
}
