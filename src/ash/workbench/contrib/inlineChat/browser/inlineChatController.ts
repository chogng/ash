import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { EditorOption } from '../../../../editor/common/config/editorOptions.js';
import { Range } from '../../../../editor/common/core/range.js';
import type { ITextModel } from '../../../../editor/common/model.js';
import { EditSources } from '../../../../editor/common/textModelEditSource.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService, type IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { CTX_INLINE_CHAT_HAS_PROPOSAL, CTX_INLINE_CHAT_REQUEST_IN_PROGRESS, CTX_INLINE_CHAT_VISIBLE, IInlineChatSessionService, INLINE_CHAT_ID, type InlineChatRequest, type InlineChatThread } from '../common/inlineChat.js';
import { InlineChatZoneWidget, type InlineAction } from './inlineChatZoneWidget.js';

export function editorContext(model: ITextModel, range: Range, prompt: string): InlineChatRequest {
	const start = model.getOffsetAt(range.getStartPosition());
	const end = model.getOffsetAt(range.getEndPosition());
	return {
		file: model.uri.path.split('/').at(-1) || model.getLanguageId(),
		before: model.getValueInRange(Range.fromPositions(model.getPositionAt(Math.max(0, start - 8000)), range.getStartPosition())),
		after: model.getValueInRange(Range.fromPositions(range.getEndPosition(), model.getPositionAt(Math.min(model.getValueLength(), end + 8000)))),
		selection: model.getValueInRange(range), prompt,
	};
}

export class InlineChatController extends Disposable {
	static readonly ID = INLINE_CHAT_ID;
	private readonly zone = this._register(new MutableDisposable<InlineChatZoneWidget>());
	private request: CancellationTokenSource | undefined;
	private thread: InlineChatThread | undefined;
	private replacement: string | undefined;
	private range: Range | undefined;
	private version = 0;
	private readonly visible: IContextKey<boolean>;
	private readonly busy: IContextKey<boolean>;
	private readonly proposal: IContextKey<boolean>;

	constructor(private readonly editor: ICodeEditor, @IInlineChatSessionService private readonly sessions: IInlineChatSessionService) {
		super();
		const context = editor.invokeWithinContext(accessor => accessor.get(IContextKeyService));
		this.visible = CTX_INLINE_CHAT_VISIBLE.bindTo(context);
		this.busy = CTX_INLINE_CHAT_REQUEST_IN_PROGRESS.bindTo(context);
		this.proposal = CTX_INLINE_CHAT_HAS_PROPOSAL.bindTo(context);
		this._register(editor.onDidChangeModel(() => this.close()));
		this._register(editor.onDidChangeModelContent(() => this.close()));
		this._register(toDisposable(() => this.close()));
	}

	start(prompt?: string, range: Range | null = this.editor.getSelection()): void {
		const model = this.editor.getModel();
		if (!model || !range || this.editor.getOption(EditorOption.readOnly)) return;
		if (this.zone.value && !prompt) return this.zone.value.focus();
		this.close();
		this.range = range;
		this.version = model.getVersionId();
		const zone = this.zone.value = new InlineChatZoneWidget(this.editor, action => void this.run(action));
		zone.show(range.getEndPosition(), 6);
		this.visible.set(true);
		zone.edit(prompt);
	}

	private stop(): void {
		this.busy.reset();
		this.request?.dispose(true);
		this.request = undefined;
	}

	private close(): void {
		this.stop();
		this.visible.reset();
		this.proposal.reset();
		this.zone.clear();
		this.range = this.thread = this.replacement = undefined;
	}

	async run(action: InlineAction): Promise<void> {
		const zone = this.zone.value;
		const model = this.editor.getModel();
		const range = this.range;
		if (!zone || !model || !range) return;
		if (action === 'close') {
			this.close();
			this.editor.focus();
			return;
		}
		if (action === 'cancel' || action === 'rephrase') {
			this.stop();
			this.proposal.reset();
			this.replacement = undefined;
			zone.edit();
			return;
		}
		if (this.request || model.getVersionId() !== this.version) return;
		if (action === 'keep') {
			const text = this.replacement;
			if (text === undefined || this.editor.getOption(EditorOption.readOnly)) return;
			const source = EditSources.inlineChatApplyEdit({ sessionId: this.thread?.sessionId, languageId: model.getLanguageId(), modelId: undefined, requestId: undefined, extensionId: undefined });
			this.close();
			this.editor.pushUndoStop();
			this.editor.executeEdits(source, [{ range, text }]);
			this.editor.pushUndoStop();
			this.editor.focus();
			return;
		}
		try {
			if (action === 'continue') {
				if (this.thread) await this.sessions.open(this.thread);
				else await this.sessions.askInChat(editorContext(model, range, zone.prompt));
				if (zone === this.zone.value) this.close();
				return;
			}
			if (!zone.prompt || this.replacement !== undefined) return;
			const request = this.request = new CancellationTokenSource();
			this.busy.set(true);
			zone.render('cancel', localize('inlineChat.progress', 'Generating…'));
			try {
				const result = await this.sessions.request(editorContext(model, range, zone.prompt), this.thread, request.token, thread => {
					if (request === this.request) this.thread = thread;
				});
				if (request !== this.request) return;
				if ('answer' in result) zone.render('send', result.answer);
				else {
					this.replacement = result.replacement;
					this.proposal.set(true);
					zone.preview(model.getValueInRange(range), result.replacement);
				}
			} catch (error) {
				if (request === this.request) throw error;
			} finally {
				if (request === this.request) {
					this.busy.reset();
					this.request = undefined;
				}
				request.dispose();
			}
		} catch (error) {
			if (this.zone.value === zone) {
				this.proposal.reset();
				this.replacement = undefined;
				zone.render('send', String(error));
			}
		}
	}
}
