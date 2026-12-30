import { addDisposableListener } from '../../../../../base/browser/dom.js';
import { Disposable, DisposableStore, toDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import type { URI } from '../../../../../base/common/uri.js';
import type { IChatWidget, IChatWidgetService } from '../chat.js';
import { Emitter } from '../../../../../base/common/event.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';

/** Window-scoped input targeting. Models and media remain owned by each registered widget. */
export class ChatWidgetService extends Disposable implements IChatWidgetService {
	declare readonly _serviceBrand: undefined;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChangeWidgets = this.changed.event;
	private readonly focusedSessionChanged = this._register(new Emitter<void>());
	readonly onDidChangeFocusedSession = this.focusedSessionChanged.event;
	private lastWidget: IChatWidget | undefined;
	private lastSessionId: string | undefined;
	private readonly widgets = new Map<IChatWidget, DisposableStore>();
	private focused: IChatWidget | undefined;
	private readonly replyOnlyInput;

	constructor(@IContextKeyService contextKeys: IContextKeyService) {
		super();
		this.replyOnlyInput = ChatContextKeys.replyOnlyInput.bindTo(contextKeys);
		this._register(this.onDidChangeWidgets(() => this.updateFocusedChat()));
		this._register(toDisposable(() => this.replyOnlyInput.reset()));
	}

	get lastFocusedWidget(): IChatWidget | undefined {
		return this.focused?.visible ? this.focused : undefined;
	}

	getAllWidgets(): readonly IChatWidget[] {
		return [...this.widgets.keys()];
	}

	getWidgetByInputUri(uri: URI): IChatWidget | undefined {
		const key = uri.toString();
		for (const widget of this.widgets.keys()) {
			if (widget.input.inputUri.toString() === key) return widget;
		}
		return undefined;
	}

	register(widget: IChatWidget): IDisposable {
		if (this.widgets.has(widget)) throw new Error('Chat widget is already registered');
		const lifetime = this._register(new DisposableStore());
		this.widgets.set(widget, lifetime);
		lifetime.add(widget.onDidChangeVisibility(() => this.changed.fire()));
		lifetime.add(widget.onDidChangeViewModel(() => this.changed.fire()));
		lifetime.add(addDisposableListener(widget.domNode, 'focusin', () => {
			if (widget.visible && this.focused !== widget) {
				this.focused = widget;
				this.updateFocusedChat();
			}
		}));
		if (widget.visible && widget.domNode.contains(widget.domNode.ownerDocument.activeElement)) this.focused = widget;
		this.changed.fire();
		return toDisposable(() => {
			if (this.focused === widget) this.focused = undefined;
			this.widgets.delete(widget);
			this.changed.fire();
			this._store.delete(lifetime);
			lifetime.dispose();
		});
	}

	private updateFocusedChat(): void {
		const widget = this.lastFocusedWidget;
		this.replyOnlyInput.set(widget?.input.replyOnly === true);
		if (widget !== this.lastWidget || widget?.sessionId !== this.lastSessionId) {
			this.lastWidget = widget;
			this.lastSessionId = widget?.sessionId;
			this.focusedSessionChanged.fire();
		}
	}

	protected override disposeCore(): void {
		this.focused = undefined;
		this.lastWidget = undefined;
		this.widgets.clear();
		super.disposeCore();
	}
}
