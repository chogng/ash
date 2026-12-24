import { addDisposableListener } from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { ContentWidgetPositionPreference, type ICodeEditor, type IContentWidget } from '../../../../editor/browser/editorBrowser.js';
import { EditorOption } from '../../../../editor/common/config/editorOptions.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { CTX_INLINE_CHAT_VISIBLE, INLINE_CHAT_ID } from '../common/inlineChat.js';
import type { InlineChatController } from './inlineChatController.js';

export class InlineChatAffordance extends Disposable {
	private readonly widget = this._register(new MutableDisposable<IDisposable>());

	constructor(
		private readonly editor: ICodeEditor,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IContextKeyService private readonly context: IContextKeyService,
	) {
		super();
		const scheduler = this._register(new RunOnceScheduler(() => this.show(), 350));
		const update = () => {
			this.widget.clear();
			scheduler.cancel();
			if (!editor.isSimpleWidget && editor.hasTextFocus() && editor.getSelection()?.isEmpty() === false && configuration.getValue('inlineChat.affordance') === 'editor') scheduler.schedule();
		};
		this._register(editor.onDidChangeCursorSelection(update));
		this._register(editor.onDidFocusEditorText(update));
		this._register(editor.onDidBlurEditorText(update));
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('inlineChat.affordance') || event.affectsConfiguration('chat.disableAIFeatures')) update();
		}));
	}

	private show(): void {
		const anchor = this.editor.getDomNode();
		const selection = this.editor.getSelection();
		if (!anchor || !selection || selection.isEmpty() || this.editor.getSelections()?.length !== 1 || !this.editor.hasTextFocus()
			|| this.editor.getOption(EditorOption.readOnly) || this.configuration.getValue('chat.disableAIFeatures')
			|| this.context.contextMatchesRules(CTX_INLINE_CHAT_VISIBLE.isEqualTo(true))) return;
		const button = anchor.ownerDocument.createElement('button');
		button.type = 'button';
		button.className = 'ash-inline-chat-affordance';
		button.textContent = localize('inlineChat.start', 'Start Inline Chat');
		const widget: IContentWidget = {
			suppressMouseDown: true,
			getId: () => 'inlineChat.affordance',
			getDomNode: () => button,
			getPosition: () => ({ position: selection.getPosition(), preference: [ContentWidgetPositionPreference.BELOW, ContentWidgetPositionPreference.ABOVE] }),
		};
		const click = addDisposableListener(button, 'click', () => {
			this.widget.clear();
			this.editor.getContribution<InlineChatController>(INLINE_CHAT_ID)?.start();
		});
		this.editor.addContentWidget(widget);
		this.widget.value = toDisposable(() => {
			click.dispose();
			this.editor.removeContentWidget(widget);
		});
	}
}
