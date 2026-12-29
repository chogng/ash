import { addDisposableListener, getActiveElement, getWindow, h, isHTMLElement, scheduleAtNextAnimationFrame } from '../../../../base/browser/dom.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { MouseTargetType, type ICodeEditor, type IGlyphMarginWidget } from '../../../../editor/browser/editorBrowser.js';
import { Range } from '../../../../editor/common/core/range.js';
import { GlyphMarginLane } from '../../../../editor/common/model.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { Action } from '../../../../base/common/actions.js';
import { CommentCommandId } from '../common/commentCommandIds.js';
import './media/review.css';

const submitters = new WeakMap<HTMLElement, () => void>();
export function bindCommentSubmit(input: HTMLElement, submit: () => void): void { submitters.set(input, submit); }

const widgets = new WeakMap<ICodeEditor, CommentThreadEditorWidget>();
export function commentWidget(editor: ICodeEditor): CommentThreadEditorWidget | undefined { return widgets.get(editor); }

export interface ICommentThreadEditorWidgetOptions {
	readonly multiple?: boolean;
	readonly ranges?: () => readonly Range[];
	readonly resolved?: (line: number) => boolean;
	readonly hasDraft?: (line: number) => boolean;
	readonly onClose?: (line: number) => void;
	readonly addSelection?: () => void;
	readonly onNavigate?: (delta: number) => void;
	readonly canAdd: (line: number) => boolean;
	readonly getTitle?: (line: number) => string | undefined;
	readonly render: (line: number, body: HTMLElement, resources: DisposableStore) => HTMLElement | undefined;
	readonly onOpen: (line: number) => void;
}

interface ReviewGlyph extends IDisposable {
	readonly button: HTMLButtonElement;
}

export interface ICommentThreadPresentation {
	readonly closeLabel: string;
	revealLine(line: number): void;
	mount(line: number, panel: HTMLElement, resources: DisposableStore, host: ICommentThreadPresentationHost): boolean;
}

export interface ICommentThreadPresentationHost {
	dismiss(restoreFocus: boolean): void;
}

interface ActiveCommentThread {
	readonly line: number;
	readonly lifetime: DisposableStore;
	readonly placement: MutableDisposable<DisposableStore>;
	readonly panel: HTMLElement;
	readonly body: HTMLElement;
	readonly closeButton: HTMLButtonElement;
	readonly content: DisposableStore;
	composer?: HTMLElement;
}

/** Owns editor gutter controls and the active thread. Each presentation owns its placement. */
export class CommentThreadEditorWidget extends Disposable {
	private readonly markers = this._register(new DisposableMap<number, ReviewGlyph>());
	private readonly addMarker = this._register(new MutableDisposable<ReviewGlyph>());
	private readonly panels = new Map<number, ActiveCommentThread>();
	private lines = new Set<number>();
	private visible = true;
	get activeLine(): number | undefined { return this.active?.line; }
	openRange?: (start: number, end: number, initial?: string, focus?: boolean) => boolean;
	private hoverLine: number | undefined;
	private active: ActiveCommentThread | undefined;

	constructor(private readonly editor: ICodeEditor, private readonly options: ICommentThreadEditorWidgetOptions, private presentation: ICommentThreadPresentation, private readonly services?: IInstantiationService) {
		super();
		widgets.set(editor, this);
		const scope = editor.invokeWithinContext(accessor => accessor.getOptional(IContextKeyService));
		const available = scope?.createKey<boolean>('activeEditorHasCommentingRange', false);
		available?.set(true);
		this._register(toDisposable(() => {
			this.close();
			if (widgets.get(editor) === this) {
				widgets.delete(editor);
				available?.reset();
			}
		}));
		const configuration = services?.getOptional(IConfigurationService);
		if (configuration) {
			this.visible = configuration.getValue('comments.visible') !== false;
			this._register(configuration.onDidChangeConfiguration(event => {
				if (event.affectsConfiguration('comments.visible')) {
					this.visible = configuration.getValue('comments.visible') !== false;
					if (!this.visible) this.close();
					this.update(this.lines);
				}
				if (event.affectsConfiguration('comments.maxHeight')) {
					for (const active of this.panels.values()) this.style(active.panel);
				}
			}));
		}
		this._register(editor.onMouseMove(({ target }) => {
			if (target.element?.closest('.ash-review-glyph')) return;
			const margin = target.type === MouseTargetType.GUTTER_GLYPH_MARGIN || target.type === MouseTargetType.GUTTER_LINE_NUMBERS;
			this.setHoverLine(margin && !target.detail.isAfterLines ? target.position.lineNumber : undefined);
		}));
		this._register(editor.onMouseLeave(() => this.setHoverLine(undefined)));
	}

	public update(lines: ReadonlySet<number>): void {
		this.lines = new Set(lines);
		if (!this.visible) lines = new Set();
		for (const line of this.markers.keys()) {
			if (!lines.has(line)) this.markers.deleteAndDispose(line);
		}
		for (const line of lines) {
			if (!this.markers.has(line) && this.hasLine(line)) this.markers.set(line, this.createGlyph(line, true));
		}
		this.updateAddMarker();
		for (const active of this.panels.values()) {
			if (!this.hasLine(active.line)) this.closeLine(active.line);
			else this.renderBody(active);
		}
	}

	public show(line: number, focus: boolean | ((body: HTMLElement) => HTMLElement | undefined) = false, background = false): boolean {
		if (!this.visible || !this.hasLine(line) || (!this.markers.has(line) && !this.options.canAdd(line))) return false;
		let active = this.panels.get(line);
		if (!active) {
			if (!background) {
				this.options.onOpen(line);
				if (!this.options.multiple) this.close();
			}
			active = this.createThread(line);
			if (!active) return false;
			this.markers.get(line)?.button.setAttribute('aria-expanded', 'true');
		}
		if (!background) {
			this.presentation.revealLine(line);
			this.active = active;
			const target = typeof focus === 'function' ? focus(active.body) : focus ? active.composer : undefined;
			this.focus(active, target ?? active.panel);
		}
		return true;
	}

	private focus(active: ActiveCommentThread, target: HTMLElement): void {
		target.focus({ preventScroll: true });
		if (target.ownerDocument.activeElement !== target) {
			active.placement.value?.add(scheduleAtNextAnimationFrame(getWindow(target), () => {
				if (this.active === active && active.panel.contains(target)) target.focus({ preventScroll: true });
			}));
		}
	}

	public close(): void {
		for (const line of [...this.panels.keys()]) this.closeLine(line);
	}

	public closeLine(line: number): void {
		const active = this.panels.get(line);
		if (!active) return;
		this.panels.delete(line);
		if (this.active === active) this.active = undefined;
		this.markers.get(line)?.button.setAttribute('aria-expanded', 'false');
		active.lifetime.dispose();
		this.options.onClose?.(line);
	}

	private async dismiss(active: ActiveCommentThread, restoreFocus: boolean): Promise<void> {
		const dialogs = this.services?.getOptional(IDialogService);
		if (dialogs && this.options.hasDraft?.(active.line) && this.services?.getOptional(IConfigurationService)?.getValue('comments.thread.confirmOnCollapse') !== 'never') {
			const result = await dialogs.confirm({ message: localize('comments.confirm', 'Collapse this discussion and keep the draft?'), primaryButton: localize('comments.collapseThread', 'Collapse') });
			if (!result.confirmed) return;
		}
		if (this.panels.get(active.line) !== active) return;
		this.closeLine(active.line);
		if (restoreFocus) this.editor.focus();
	}

	private style(panel: HTMLElement): void {
		panel.classList.toggle('ash-comments-expand', this.services?.getOptional(IConfigurationService)?.getValue('comments.maxHeight') === false);
	}

	protected setPresentation(presentation: ICommentThreadPresentation): void {
		if (this.presentation === presentation) return;
		this.presentation = presentation;
		for (const active of this.panels.values()) {
			const focused = getActiveElement(active.panel.ownerDocument);
			const restoreFocus = isHTMLElement(focused) && active.panel.contains(focused);
			active.placement.clear();
			if (!this.mount(active)) {
				this.closeLine(active.line);
				if (restoreFocus) this.editor.focus();
			} else if (restoreFocus) this.focus(active, focused);
		}
	}

	public run(id: CommentCommandId): void {
		const selection = this.editor.getSelection();
		if (!selection) return;
		const line = selection.positionLineNumber;
		const active = this.active;
		switch (id) {
			case CommentCommandId.Add: {
				if (this.options.addSelection) return this.options.addSelection();
				const end = Math.max(selection.startLineNumber, selection.endLineNumber - Number(selection.endColumn === 1));
				if (this.openRange) this.openRange(selection.startLineNumber, end, '', true);
				else this.show(end, true);
				break;
			}
			case CommentCommandId.FocusCommentOnCurrentLine: this.show(line); break;
			case CommentCommandId.Submit: if (active) this.submit(active); break;
			case CommentCommandId.Hide: if (active) void this.dismiss(active, true); break;
			case CommentCommandId.CollapseVisible:
			case CommentCommandId.CollapseAll:
				for (const item of this.panels.values()) {
					if (id === CommentCommandId.CollapseAll || this.editor.getVisibleRanges().some(r => r.startLineNumber <= item.line && item.line <= r.endLineNumber)) void this.dismiss(item, false);
				}
				break;
			case CommentCommandId.ExpandAll:
			case CommentCommandId.ExpandUnresolved:
				for (const target of this.lines) {
					if (id === CommentCommandId.ExpandAll || !this.options.resolved?.(target)) this.show(target, false, true);
				}
				break;
			default: {
				const previous = id === CommentCommandId.PreviousThread || id === CommentCommandId.PreviousRange || id === CommentCommandId.PreviousCommentedRange;
				const threads = id === CommentCommandId.NextThread || id === CommentCommandId.PreviousThread;
				if (threads && this.options.onNavigate) return this.options.onNavigate(previous ? -1 : 1);
				const ranges = id === CommentCommandId.NextRange || id === CommentCommandId.PreviousRange;
				const targets = ranges ? [...(this.options.ranges?.() ?? [])] : [...this.lines].map(n => new Range(n, 1, n, 1));
				targets.sort(Range.compareRangesUsingStarts);
				const current = this.editor.hasTextFocus() ? line : active?.line ?? line;
				const target = previous ? targets.filter(r => r.endLineNumber < current).at(-1) ?? targets.at(-1)
					: targets.find(r => r.startLineNumber > current) ?? targets[0];
				if (target) {
					this.editor.setSelection(target);
					this.editor.revealRange(target);
					if (threads) this.show(target.endLineNumber);
					else this.editor.focus();
				}
			}
		}
	}

	private submit(active: ActiveCommentThread): void {
		const focused = getActiveElement(active.body.ownerDocument);
		const submit = isHTMLElement(focused) && submitters.get(focused);
		if (submit) return submit();
		const local = focused?.closest('.ash-comment-form');
		(local ?? active.body).querySelector<HTMLElement>('[data-comment-submit]')?.click();
	}

	private hasLine(line: number): boolean {
		return line >= 1 && line <= (this.editor.getModel()?.getLineCount() ?? 0);
	}

	private setHoverLine(line: number | undefined): void {
		if (this.hoverLine === line) return;
		this.hoverLine = line;
		this.updateAddMarker();
	}

	private updateAddMarker(): void {
		this.addMarker.clear();
		const line = this.hoverLine;
		if (this.visible && line !== undefined && this.hasLine(line) && !this.markers.has(line) && this.options.canAdd(line)) {
			this.addMarker.value = this.createGlyph(line, false);
		}
	}

	private createGlyph(line: number, discussion: boolean): ReviewGlyph {
		const resources = new DisposableStore();
		const button = h(this.editor.getContainerDomNode().ownerDocument, 'button', {
			className: 'ash-review-glyph',
			properties: { type: 'button', tabIndex: discussion ? 0 : -1 },
		});
		const label = discussion
			? localize('comments.review.openLine', 'Open comments on line {0}', line)
			: localize('comments.review.addLine', 'Add comment on line {0}', line);
		button.setAttribute('aria-label', label);
		if (discussion) button.setAttribute('aria-expanded', String(this.panels.has(line)));
		button.title = label;
		const icon = h(button.ownerDocument, 'span', { attributes: { 'aria-hidden': 'true' } });
		appendIcon(discussion ? Lxicon.comment : Lxicon.add, icon);
		button.append(icon);
		resources.add(addDisposableListener(button, 'mousedown', event => event.stopPropagation()));
		resources.add(addDisposableListener(button, 'click', () => {
			const active = this.panels.get(line);
			if (discussion && active) void this.dismiss(active, true);
			else this.show(line, !discussion);
		}));
		const menus = this.services?.getOptional(IContextMenuService);
		if (menus) resources.add(addDisposableListener(button, 'contextmenu', event => {
			event.preventDefault();
			event.stopPropagation();
			const action = new Action('comments.openLine', label, '', true, () => { this.show(line, !discussion); });
			menus.showContextMenu({
				menuId: MenuId.CommentGlyphContext, getAnchor: () => ({ x: event.clientX, y: event.clientY }),
				getActions: () => [action], onHide: () => action.dispose(),
			});
		}));
		const glyph: IGlyphMarginWidget = {
			getId: () => discussion ? `review-thread-${line}` : 'review-add-comment',
			getDomNode: () => button,
			getPosition: () => ({ lane: GlyphMarginLane.Center, range: new Range(line, 1, line, 1), zIndex: 1 }),
		};
		this.editor.addGlyphMarginWidget(glyph);
		resources.add(toDisposable(() => this.editor.removeGlyphMarginWidget(glyph)));
		return Object.assign(toDisposable(() => resources.dispose()), { button });
	}

	private createThread(line: number): ActiveCommentThread | undefined {
		const resources = new DisposableStore();
		const document = this.editor.getContainerDomNode().ownerDocument;
		const title = this.options.getTitle?.(line) ?? localize('comments.review.lineComments', 'Comments on line {0}', line);
		const panel = h(document, 'section', {
			className: 'ash-review-zone-panel',
			properties: { tabIndex: -1 },
			attributes: { 'aria-label': title },
		});
		const dismiss = () => { void this.dismiss(active, true); };
		this.style(panel);
		const context = this.services?.getOptional(IContextKeyService);
		if (context) resources.add(context.createScoped(panel)).createKey('commentFocused', true);
		const close = h(document, 'button', { className: 'ash-button ash-button-quiet', properties: { type: 'button' } });
		resources.add(addDisposableListener(close, 'click', dismiss));
		resources.add(addDisposableListener(panel, 'keydown', event => {
			if (!event.isComposing && !event.defaultPrevented && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
				event.preventDefault();
				event.stopPropagation();
				this.submit(active);
			}
			if (!event.isComposing && event.key === 'Escape' && !event.defaultPrevented) {
				event.stopPropagation();
				dismiss();
			}
		}));
		const body = h(document, 'div', { className: 'ash-review-zone-body' });
		panel.append(h(document, 'header', { className: 'ash-review-zone-header' }, h(document, 'strong', title), close), body);
		const active: ActiveCommentThread = {
			line, panel, body, closeButton: close, lifetime: resources,
			content: resources.add(new DisposableStore()), placement: resources.add(new MutableDisposable<DisposableStore>()),
		};
		this.panels.set(line, active);
		resources.add(addDisposableListener(panel, 'focusin', () => { this.active = active; }));
		this.renderBody(active);
		if (this.mount(active)) return active;
		this.closeLine(line);
		return undefined;
	}

	private mount(active: ActiveCommentThread): boolean {
		const resources = active.placement.value = new DisposableStore();
		active.closeButton.textContent = this.presentation.closeLabel;
		return this.presentation.mount(active.line, active.panel, resources, {
			dismiss: restoreFocus => {
				if (active.placement.value !== resources) return;
				this.closeLine(active.line);
				if (restoreFocus) this.editor.focus();
			},
		});
	}

	private renderBody(active: ActiveCommentThread): void {
		const focused = getActiveElement(active.body.ownerDocument);
		const input = isHTMLElement(focused) && active.body.contains(focused) && focused.dataset.commentKey !== undefined
			? focused as HTMLTextAreaElement : undefined;
		const selection = input && [input.selectionStart, input.selectionEnd] as const;
		active.content.clear();
		active.body.replaceChildren();
		active.composer = this.options.render(active.line, active.body, active.content);
		if (input && selection) {
			const replacement = Array.from(active.body.querySelectorAll('textarea')).find(item => item.dataset.commentKey === input.dataset.commentKey);
			replacement?.focus({ preventScroll: true });
			replacement?.setSelectionRange(...selection);
		}
	}
}
