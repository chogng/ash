import './floatingMenu.css';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { observeResize } from '../../../../base/browser/observer.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { FloatingToolbar, type IFloatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { type ICodeEditor, type IOverlayWidget, type IOverlayWidgetPosition, OverlayWidgetPositionPreference } from '../../../browser/editorBrowser.js';

interface IFloatingEditorToolbarOptions extends Omit<IFloatingToolbarOptions, 'position'> {
	readonly widgetId: string;
	readonly position: OverlayWidgetPositionPreference;
}

/** Hosts the shared floating toolbar in a code editor's overlay layer. */
export class FloatingEditorToolbarWidget extends FloatingToolbar implements IOverlayWidget {
	private readonly widgetId: string;
	private readonly position: IOverlayWidgetPosition;

	constructor(
		editor: ICodeEditor,
		options: IFloatingEditorToolbarOptions,
		@IInstantiationService instantiation: IInstantiationService,
		@IContextKeyService contextKeys: IContextKeyService,
	) {
		const { widgetId, position, responsiveBehavior, ...toolbar } = options;
		const host = editor.getContainerDomNode();
		super(host, {
			...toolbar,
			responsiveBehavior: {
				getAvailableWidth: () => {
					const layout = editor.getLayoutInfo();
					return position === OverlayWidgetPositionPreference.TOP_CENTER
						? layout.width
						: layout.width - layout.verticalScrollbarWidth - layout.minimap.minimapWidth;
				},
				...responsiveBehavior,
			},
		}, instantiation, contextKeys.getContextKeyService(host));
		this.widgetId = widgetId;
		this.position = { preference: position };
		this.element.classList.add('ash-floating-editor-toolbar');
		editor.addOverlayWidget(this);
		this._register(toDisposable(() => editor.removeOverlayWidget(this)));
		this._register(editor.onDidDispose(() => this.dispose()));
		this._register(editor.onDidLayoutChange(() => this.actions.relayout()));
		this._register(observeResize(this.element, () => editor.layoutOverlayWidget(this)));
		this._register(addDisposableListener(this.element, 'keydown', event => {
			if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
			event.stopPropagation();
			editor.focus();
		}));
	}

	getId(): string { return this.widgetId; }
	getDomNode(): HTMLElement { return this.element; }
	getPosition(): IOverlayWidgetPosition { return this.position; }
}
