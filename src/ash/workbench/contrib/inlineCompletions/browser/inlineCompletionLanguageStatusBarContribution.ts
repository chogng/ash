import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, DisposableStore, MutableDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import Severity from '../../../../base/common/severity.js';
import { getCodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { InlineCompletionsController } from '../../../../editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.js';
import { localize } from '../../../../nls.js';
import type { IWorkbenchContribution } from '../../../common/contributions.js';
import { IChatEntitlementService } from '../../../services/chat/common/chatEntitlementService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ILanguageStatusService } from '../../../services/languageStatus/common/languageStatusService.js';

export class InlineCompletionLanguageStatusBarContribution extends Disposable implements IWorkbenchContribution {
	static readonly Id = 'vs.contrib.inlineCompletionLanguageStatusBarContribution';
	private readonly editorListeners = this._register(new DisposableStore());

	constructor(
		@ILanguageStatusService private readonly languageStatus: ILanguageStatusService,
		@IEditorService private readonly editors: IEditorService,
		@IChatEntitlementService private readonly entitlement: IChatEntitlementService,
	) {
		super();
		this._register(editors.onDidActiveEditorChange(() => this.followEditor()));
		this._register(entitlement.onDidChangeSentiment(() => this.followEditor()));
		this.followEditor();
	}

	private followEditor(): void {
		this.editorListeners.clear();
		if (this.entitlement.sentiment.hidden) return;
		const editor = getCodeEditor(this.editors.activeEditorPane?.getControl());
		if (!editor) return;
		this.editorListeners.add(editor.onDidChangeModel(() => this.followEditor()));
		this.editorListeners.add(editor.onDidDispose(() => this.editorListeners.clear()));
		const model = editor.getModel();
		const controller = InlineCompletionsController.get(editor);
		if (!model || !controller) return;

		const entry = this.editorListeners.add(new MutableDisposable<IDisposable>());
		const update = () => {
			const status = controller.status.get();
			const labels = {
				loading: { value: localize('inlineSuggestionLoading', 'Loading...'), shortValue: '' },
				inlineEdit: { value: localize('inlineEditAvailable', 'Inline edit available'), shortValue: '$(lightbulb-sparkle)' },
				ghostText: { value: localize('inlineCompletionAvailable', 'Inline completion available'), shortValue: '$(lightbulb)' },
				noSuggestion: { value: localize('noInlineSuggestionAvailable', 'No inline suggestion available'), shortValue: '$(circle-slash)' },
			};
			entry.value = this.languageStatus.addStatus({
				id: 'inlineSuggestions',
				name: localize('inlineSuggestions', 'Inline Suggestions'),
				detail: localize('inlineSuggestionsSmall', 'Inline suggestions'),
				source: 'inlineSuggestions',
				selector: { scheme: model.uri.scheme, pattern: model.uri.scheme === 'file' ? model.uri.fsPath : model.uri.path },
				label: labels[status],
				busy: status === 'loading',
				severity: Severity.Info,
				command: undefined,
				accessibilityInfo: undefined,
			});
		};
		const scheduler = this.editorListeners.add(new RunOnceScheduler(update, 300));
		this.editorListeners.add(autorun(reader => {
			controller.status.read(reader);
			if (entry.value) scheduler.schedule();
			else update();
		}));
	}
}
