import { addDisposableListener, h, isHTMLElement } from '../../../../base/browser/dom.js';
import { observeResize } from '../../../../base/browser/observer.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Action } from '../../../../base/common/actions.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import type { URI } from '../../../../base/common/uri.js';
import { OverlayWidgetPositionPreference, type ICodeEditor, type IOverlayWidget } from '../../../../editor/browser/editorBrowser.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { EditorOption } from '../../../../editor/common/config/editorOptions.js';
import { Range } from '../../../../editor/common/core/range.js';
import { localize } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { FloatingToolbar } from '../../../../platform/actions/browser/floatingToolbar.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { CommentThreadEditorWidget } from './commentThreadEditorWidget.js';
import { ReviewFloatingWidget } from './commentThreadFloatingWidget.js';
import { IAgentEditorCommentsBridge, type IAgentEditorComment } from '../../../services/agentEditorComments/common/agentEditorComments.js';
import './media/agentEditorCommentsOverlayWidget.css';

export class AgentEditorCommentsEditorContribution extends Disposable {
	static readonly ID = 'workbench.contrib.agentEditorComments';
	private readonly editors = this._register(new DisposableMap<ICodeEditor, DisposableStore>());

	constructor(
		@ICodeEditorService editors: ICodeEditorService,
		@IAgentEditorCommentsBridge private readonly comments: IAgentEditorCommentsBridge,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		this._register(editors.onCodeEditorAdd(editor => this.attach(editor)));
		this._register(editors.onCodeEditorRemove(editor => this.editors.deleteAndDispose(editor)));
		for (const editor of editors.listCodeEditors()) this.attach(editor);
	}

	private attach(editor: ICodeEditor): void {
		if (editor.isSimpleWidget || this.editors.has(editor)) return;
		const resources = new DisposableStore();
		this.editors.set(editor, resources);
		const widget = resources.add(new MutableDisposable<AgentEditorCommentsOverlayWidget>());
		const update = () => {
			const resource = editor.getModel()?.uri;
			if (widget.value?.resource === resource) {
				if (resource && !this.comments.acceptsComments(resource)) widget.clear();
				return;
			}
			widget.clear();
			if (resource && this.comments.acceptsComments(resource)) {
				widget.value = this.instantiation.createInstance(AgentEditorCommentsOverlayWidget, editor, resource);
			}
		};
		resources.add(editor.onDidChangeModel(update));
		resources.add(this.comments.onDidChangeComments(resource => {
			if (resource.toString() === editor.getModel()?.uri.toString()) update();
		}));
		update();
	}
}

/** Shows controls for a single commentable editor model. The provider owns saved comments. */
class AgentEditorCommentsOverlayWidget extends Disposable implements IOverlayWidget {
	private readonly domNode: HTMLElement;
	private readonly previous: Action;
	private readonly next: Action;
	private readonly count: HTMLElement;
	private readonly thread: CommentThreadEditorWidget;
	private readonly drafts = new Map<number, { text: string; range: Range; }>();
	private selected: string | undefined;

	constructor(
		private readonly editor: ICodeEditor,
		readonly resource: URI,
		@IAgentEditorCommentsBridge private readonly comments: IAgentEditorCommentsBridge,
		@IInstantiationService instantiation: IInstantiationService,
		@IAccessibleViewService accessibleViews: IAccessibleViewService,
	) {
		super();
		const document = editor.getContainerDomNode().ownerDocument;
		const toolbar = this._register(instantiation.createInstance(FloatingToolbar, editor.getContainerDomNode(), {
			menuId: MenuId.AgentEditorCommentsToolbar,
			ariaLabel: localize('agentEditorComments.label', 'Agent comments'),
			responsiveBehavior: {
				getAvailableWidth: () => {
					const layout = editor.getLayoutInfo();
					return layout.width - layout.verticalScrollbarWidth - layout.minimap.minimapWidth;
				},
			},
		}));
		this.domNode = toolbar.element;
		this.domNode.classList.add('ash-agent-editor-comments-overlay');
		this.count = h(document, 'span', { attributes: { role: 'status' } });
		toolbar.prependControl(this.count);
		const add = this._register(new Action('agentEditorComments.add', localize('agentEditorComments.add', 'Add comment'), '', true, () => this.addComment()));
		this.previous = this._register(new Action('agentEditorComments.previous', localize('agentEditorComments.previous', 'Previous comment'), '', false, () => this.navigate(-1)));
		this.next = this._register(new Action('agentEditorComments.next', localize('agentEditorComments.next', 'Next comment'), '', false, () => this.navigate(1)));
		add.icon = Lxicon.add;
		this.previous.icon = Lxicon.chevronUp;
		this.next.icon = Lxicon.chevronDown;
		for (const action of [add, this.previous, this.next]) action.tooltip = action.label;
		toolbar.setActions([add, this.previous, this.next]);

		const glyphMargin = editor.getOption(EditorOption.glyphMargin);
		editor.updateOptions({ glyphMargin: true });
		this.thread = this._register(new CommentThreadEditorWidget(editor, {
			canAdd: () => comments.acceptsComments(resource),
			addSelection: () => this.addComment(),
			onNavigate: delta => this.navigate(delta),
			onOpen: () => { this.selected = undefined; },
			render: (line, body, resources) => this.renderThread(line, body, resources),
		}, new ReviewFloatingWidget(editor), instantiation));
		editor.addOverlayWidget(this);
		this._register(editor.onDidLayoutChange(() => toolbar.actions.relayout()));
		this._register(observeResize(this.domNode, () => editor.layoutOverlayWidget(this)));
		this._register(toDisposable(() => {
			editor.removeOverlayWidget(this);
			if (!glyphMargin) editor.updateOptions({ glyphMargin });
		}));
		this._register(editor.onKeyDown(event => {
			if (event.isComposing || event.repeat || !event.matches({ code: 'KeyM', altKey: true, ctrlKey: !isMacintosh, metaKey: isMacintosh })) return;
			if (this.addComment()) event.stop({ preventDefault: true });
		}));
		this._register(addDisposableListener(this.domNode, 'keydown', event => {
			if (event.key === 'Escape') {
				event.stopPropagation();
				editor.focus();
			}
		}));
		this._register(addDisposableListener(this.domNode, 'focusin', () => {
			const hint = accessibleViews.getOpenAriaHint(AccessibilityVerbositySettingId.AgentEditorComments);
			if (hint) this.domNode.setAttribute('aria-description', hint);
			else this.domNode.removeAttribute('aria-description');
		}));
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 115, name: `agentEditorComments.${editor.getId()}.${type}`,
				getProvider: () => {
					const focused = document.activeElement;
					if (!isHTMLElement(focused) || !editor.getContainerDomNode().contains(focused)) return undefined;
					return new AccessibleContentProvider(
						AccessibleViewProviderId.AgentEditorComments, { type },
						() => this.accessibleContent(type),
						() => focused.isConnected ? focused.focus() : editor.focus(),
						AccessibilityVerbositySettingId.AgentEditorComments,
					);
				},
			}));
		}
		this._register(comments.onDidChangeComments(changed => {
			if (resource.toString() === changed.toString()) this.refresh();
		}));
		this.refresh();
	}

	getId(): string { return 'agentEditorComments'; }
	getDomNode(): HTMLElement { return this.domNode; }
	getPosition(): { preference: OverlayWidgetPositionPreference; } {
		return { preference: OverlayWidgetPositionPreference.TOP_RIGHT_CORNER };
	}

	private orderedComments(): readonly IAgentEditorComment[] {
		return [...this.comments.getComments(this.resource)].sort((first, second) => Range.compareRangesUsingEnds(first.range, second.range));
	}

	private location(comment: IAgentEditorComment): string {
		const { startLineNumber, endLineNumber } = comment.range;
		return startLineNumber === endLineNumber
			? localize('agentEditorComments.line', 'Line {0}', startLineNumber)
			: localize('agentEditorComments.lines', 'Lines {0}–{1}', startLineNumber, endLineNumber);
	}

	private accessibleContent(type: AccessibleViewType): string {
		if (type === AccessibleViewType.Help) {
			return localize('agentEditorComments.help', 'Select text or move to a line. Choose Add comment or press Control+Alt+M (Command+Option+M on macOS) to open the comment input by that line. Save the comment to add it to the review draft. Use Previous comment and Next comment to browse comments. Press Escape to return to the editor and keep the draft.');
		}
		return this.orderedComments().map(comment => localize('agentEditorComments.text', '{0}: {1}', this.location(comment), comment.body)).join('\n\n')
			|| localize('agentEditorComments.empty', 'No comments.');
	}

	private addComment(): boolean {
		const selection = this.editor.getSelection();
		if (!selection) return false;
		const model = this.editor.getModel();
		if (!model) return false;
		const endsAtNextLine = selection.endLineNumber > selection.startLineNumber && selection.endColumn === 1;
		const line = selection.endLineNumber - Number(endsAtNextLine);
		const range = new Range(selection.startLineNumber, selection.startColumn, line,
			endsAtNextLine ? model.getLineMaxColumn(line) : selection.endColumn);
		if (!this.drafts.get(line)?.text) {
			this.thread.close();
			this.drafts.set(line, { text: '', range });
		}
		return this.thread.show(line, true);
	}

	private navigate(delta: number): void {
		const comments = this.orderedComments();
		if (!comments.length) return;
		const current = comments.findIndex(comment => comment.id === this.selected);
		const index = current === -1 ? (delta < 0 ? comments.length - 1 : 0) : (current + delta + comments.length) % comments.length;
		const target = comments[index]!;
		this.thread.show(target.range.endLineNumber);
		this.selected = target.id;
		this.editor.setSelection(Range.lift(target.range));
		status(localize('agentEditorComments.text', '{0}: {1}', this.location(target), target.body));
	}

	private refresh(): void {
		const comments = this.orderedComments();
		this.count.textContent = localize('agentEditorComments.count', 'Comments: {0}', comments.length);
		this.previous.enabled = this.next.enabled = comments.length > 0;
		this.thread.update(new Set(comments.map(comment => comment.range.endLineNumber)));
	}

	private renderThread(line: number, body: HTMLElement, resources: DisposableStore): HTMLElement {
		const document = body.ownerDocument;
		for (const comment of this.orderedComments().filter(comment => comment.range.endLineNumber === line)) {
			const row = h(document, 'div', { className: 'ash-agent-editor-comment' }, h(document, 'strong', this.location(comment)), h(document, 'p', comment.body));
			body.append(row);
			resources.add(new Button(row, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize('agentEditorComments.delete', 'Delete comment'),
				ariaLabel: localize('agentEditorComments.deleteNamed', 'Delete comment: {0}', comment.body),
				onClick: () => {
					this.comments.deleteComment(this.resource, comment.id);
					this.thread.show(line, true);
				},
			}));
		}
		const draft = this.drafts.get(line) ?? { text: '', range: new Range(line, 1, line, 1) };
		const composer = resources.add(new InputBox(body, {
			flexibleHeight: true,
			presentation: 'field',
			inputBoxStyles: defaultInputBoxStyles,
			ariaLabel: localize('agentEditorComments.draft', 'Comment for the agent'),
		}));
		composer.value = draft.text;
		const save = resources.add(new Button(body, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: localize('agentEditorComments.save', 'Save comment'),
			enabled: !!draft.text.trim(),
			onClick: () => {
				const text = composer.value.trim();
				if (!text) return;
				this.drafts.delete(line);
				if (!this.comments.addComment(this.resource, draft.range, text)) {
					this.drafts.set(line, draft);
					return;
				}
				this.thread.show(line, true);
			},
		}));
		save.element.dataset.commentSubmit = '';
		resources.add(composer.onDidChange(value => {
			draft.text = value;
			this.drafts.set(line, draft);
			save.enabled = !!draft.text.trim();
		}));
		return composer.inputElement;
	}
}
