import { Range } from '../../../../editor/common/core/range.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { localize, localize2 } from '../../../../nls.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { type ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { EditorAction, registerEditorAction, registerEditorContribution, type ServicesAccessor } from '../../../../editor/browser/editorExtensions.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { type View } from '../../../../editor/browser/view.js';
import { Selection } from '../../../../editor/common/core/selection.js';
import { type CallHierarchyItem, type LocationLink } from '../../../../editor/common/languages.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { CallHierarchyModel } from '../common/callHierarchy.js';
import { CallHierarchyTreePeekWidget } from './callHierarchyPeek.js';

class PeekCallHierarchyAction extends EditorAction {
	constructor() {
		super({
			id: 'editor.showCallHierarchy',
			label: localize2('callHierarchy.peek', 'Peek Call Hierarchy'),
			precondition: EditorContextKeys.hasCallHierarchyProvider.isEqualTo(true),
			contextMenuOpts: { menuId: MenuId.EditorContextPeek, group: 'navigation', order: 1000 },
			kbOpts: {
				primary: KeyMod.Shift | KeyMod.Alt | KeyCode.KeyH,
				kbExpr: EditorContextKeys.editorTextFocus.isEqualTo(true),
				weight: KeybindingWeight.WorkbenchContrib,
			},
		});
	}

	async run(_accessor: ServicesAccessor, editor: ICodeEditor): Promise<void> {
		editor.focus();
		await CallHierarchyController.get(editor)?.startCallHierarchyFromEditor();
	}
}

registerEditorAction(PeekCallHierarchyAction);

class CallHierarchyController extends Disposable {
	static readonly Id = 'callHierarchy';
	static get(editor: ICodeEditor): CallHierarchyController | null {
		return editor.getContribution<CallHierarchyController>(CallHierarchyController.Id);
	}
	private readonly peek = this._register(new DisposableStore());
	private request: CancellationTokenSource | undefined;

	constructor(
		input: HTMLElement, private readonly editor: ICodeEditor, private readonly view: View,
		private readonly openLocation: ((location: LocationLink) => void | Promise<void>) | undefined,
		private readonly onError: (error: unknown) => void,
		@ILanguageFeaturesService private readonly features: ILanguageFeaturesService,
	) {
		super();
		this._register(toDisposable(() => this.close()));
		this._register(addDisposableListener(input, 'keydown', event => {
			if (event.defaultPrevented || event.isComposing || event.getModifierState('AltGraph')) { return; }
			if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'h') {
				if (!editor.getAction('editor.showCallHierarchy')?.isSupported()) { return; }
				stopEvent(event);
				editor.trigger('keyboard', 'editor.showCallHierarchy', {});
			}
		}));
		this._register(view.textModel.onDidChangeContent(() => this.close()));
		this._register(view.textModel.onDidChangeLanguage(() => this.close()));
		this._register(view.textModel.onWillDispose(() => this.close()));
		this._register(editor.onDidChangeCursorSelection(() => this.close()));
		this._register(editor.onDidBlurEditorWidget(() => this.close()));
		this._register(features.callHierarchyProvider.onDidChange(() => this.close()));
	}

	async startCallHierarchyFromEditor(): Promise<void> {
		this.close();
		const anchor = this.editor.getPosition();
		if (!anchor || this.isDisposed) { return; }
		const request = this.request = new CancellationTokenSource();
		try {
			const model = await CallHierarchyModel.create(this.view.textModel, anchor, request.token, this.features.callHierarchyProvider, this.onError);
			if (request.token.isCancellationRequested) { model?.dispose(); return; }
			if (!model) {
				this.view.announceAccessibilityStatus(localize('callHierarchy.empty', 'No call hierarchy found.'));
				return;
			}
			this.peek.add(model);
			const widget = this.peek.add(new CallHierarchyTreePeekWidget(this.editor, this.onError));
			this.peek.add(widget.onDidClose(() => this.close()));
			this.peek.add(widget.onDidSelectItem(item => { void this.open(item).catch(this.onError); }));
			widget.show(anchor);
			// The View must attach the zone before a result can take focus.
			this.view.render(true, false);
			await widget.showModel(model);
			if (!request.token.isCancellationRequested) {
				widget.element.querySelector<HTMLButtonElement>('.stanza-editor-language-hierarchy-item')?.focus({ preventScroll: true });
			}
		} catch (error) {
			if (!request.token.isCancellationRequested) { this.onError(error); this.close(); }
		}
	}

	private async open(item: CallHierarchyItem): Promise<void> {
		const selection = Range.lift(item.selectionRange);
		const location = { uri: item.uri, range: item.range, targetSelectionRange: item.selectionRange };
		if (item.uri.toString() === this.view.textModel.uri.toString()) {
			this.editor.setSelection(Selection.fromPositions(selection.getStartPosition(), selection.getEndPosition()), 'editor.showCallHierarchy');
			this.editor.revealPosition(selection.getStartPosition());
			this.editor.focus();
		} else {
			await this.openLocation?.(location);
		}
	}

	private close(): void {
		this.request?.dispose(true);
		this.request = undefined;
		this.peek.clear();
	}
}

registerEditorContribution({
	id: CallHierarchyController.Id,
	install: context => {
		if (context.kind !== 'text') { return; }
		return context.instantiationService.createInstance(CallHierarchyController,
			context.controller.element, context.editor, context.view, context.options.onOpenLocation, context.onLanguageError);
	},
});
