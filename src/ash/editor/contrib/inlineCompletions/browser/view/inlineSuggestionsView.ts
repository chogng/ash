import { basename } from '../../../../../base/common/resources.js';
import { InlineCompletionsHintsWidget } from '../hintsWidget/inlineCompletionsHintsWidget.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import type { ICodeEditor } from '../../../../browser/editorBrowser.js';
import type { View } from '../../../../browser/view.js';
import { EditorOption, type InternalInlineSuggestOptions } from '../../../../common/config/editorOptions.js';
import type { Position } from '../../../../common/core/position.js';
import type { IModelDeltaDecoration, ITextModel } from '../../../../common/model.js';
import type { LineTokens } from '../../../../common/tokens/lineTokens.js';
import { localize } from '../../../../../nls.js';
import type { InlineSuggestion } from '../model/inlineCompletionsModel.js';
import type { GhostText } from '../model/ghostText.js';
import { renderGhostText } from './ghostText/ghostTextView.js';
import { placeLongDistanceHint } from './inlineEdits/inlineEditsViews/longDistanceHint/inlineEditsLongDistanceHint.js';
import { GutterIndicatorView, type InlineEditAction } from './inlineEdits/components/gutterIndicatorView.js';
import { renderInlineEdit } from './inlineEdits/inlineEditsView.js';

export interface InlineProjection {
	readonly kind?: string;
	readonly decorations: IModelDeltaDecoration[];
	readonly zone?: { after: number; lines: string[]; className: string; tokens?: LineTokens[] | null; suffixLength: number; };
	readonly overlay?: { lines: string[]; position: Position; width: number; left?: number; tokens?: LineTokens[] | null; };
}

export class InlineSuggestionsView extends Disposable {
	kind = 'ghostText';
	private readonly preview = this._register(new DisposableStore());

	constructor(private readonly editor: ICodeEditor, private readonly view: View, private readonly model: ITextModel, private readonly getActions: () => InlineEditAction[]) {
		super();
	}

	clear(): void {
		this.preview.clear();
	}

	showToolbar(position: Position, index: number, count: number, cycle: (delta: number) => void, accept: () => void, dismiss: () => void): void {
		const mode = this.editor.getOption(EditorOption.inlineSuggest).showToolbar;
		if (mode !== 'never') this.preview.add(new InlineCompletionsHintsWidget(this.view, position, mode === 'always', index, count, cycle, accept, dismiss));
	}

	show(suggestion: InlineSuggestion, collapsed: boolean, jump: () => void, secondary: GhostText[] = []): void {
		this.clear();
		this.kind = suggestion.kind === 'ghostText' ? 'ghostText' : collapsed ? 'collapsed' : 'jumpTo';
		const options = this.editor.getOption(EditorOption.inlineSuggest);
		if (suggestion.kind === 'inlineEdit' && suggestion.otherDocument) {
			const root = this.view.domNode.domNode;
			const hint = root.ownerDocument.createElement('button');
			hint.className = 'inline-edit-hint';
			hint.type = 'button';
			hint.style.bottom = '8px';
			hint.title = suggestion.item.uri!.toString();
			hint.textContent = basename(suggestion.item.uri!) + ':' + suggestion.target.lineNumber + '\n' + suggestion.edit.text;
			hint.onmousedown = event => event.preventDefault();
			hint.onclick = jump;
			root.append(hint);
			this.preview.add(toDisposable(() => hint.remove()));
			return;
		}
		if (suggestion.item.lifetime.original.showInlineEditMenu ?? (suggestion.kind === 'inlineEdit')) {
			const target = suggestion.kind === 'inlineEdit' ? suggestion.target : suggestion.edit.range.getStartPosition();
			this.preview.add(new GutterIndicatorView(this.editor, this.view, target, this.getActions()));
		}
		const projection = suggestion.kind === 'ghostText'
			? renderGhostText(this.model, suggestion.ghostText, options.syntaxHighlightingEnabled)
			: renderInlineEdit(this.editor, this.view, this.model, suggestion, collapsed);
		this.kind = projection.kind ?? 'ghostText';
		this.renderProjection(projection, options);
		for (const ghost of secondary) this.renderProjection(renderGhostText(this.model, ghost, options.syntaxHighlightingEnabled), options);
		if (suggestion.kind === 'inlineEdit') this.renderHint(suggestion, projection, collapsed, jump);
	}

	private renderProjection(projection: InlineProjection, options: InternalInlineSuggestOptions): void {
		const collection = this.editor.createDecorationsCollection(projection.decorations);
		this.preview.add(toDisposable(() => collection.clear()));
		const root = this.view.domNode.domNode;
		const doc = root.ownerDocument;
		const zone = projection.zone;
		if (zone) {
			const node = doc.createElement('div');
			node.className = 'inline-suggestion-lines ' + zone.className;
			node.style.lineHeight = this.view.viewportLayout.lineHeight + 'px';
			node.style.tabSize = String(this.model.getOptions().tabSize);
			if (options.fontFamily !== 'default') node.style.fontFamily = options.fontFamily;
			for (const [index, line] of zone.lines.entries()) {
				const row = doc.createElement('div');
				const end = line.length - (index === zone.lines.length - 1 ? zone.suffixLength : 0);
				const tokens = zone.tokens?.[index];
				if (tokens) {
					for (let i = 0; i < tokens.getCount() && tokens.getStartOffset(i) < end; i++) {
						const span = doc.createElement('span');
						span.className = tokens.getClassName(i);
						span.textContent = line.slice(tokens.getStartOffset(i), Math.min(tokens.getEndOffset(i), end));
						row.append(span);
					}
				} else {
					row.textContent = line.slice(0, end);
				}
				if (end < line.length) {
					const suffix = doc.createElement('span');
					suffix.className = 'ghost-text-suffix';
					suffix.textContent = line.slice(end);
					row.append(suffix);
				}
				node.append(row);
			}
			let id: string;
			this.view.changeViewZones(accessor => {
				id = accessor.addZone({ afterLineNumber: zone.after, heightInLines: zone.lines.length, domNode: node, suppressMouseDown: true });
			});
			this.preview.add(toDisposable(() => {
				if (!this.view.isDisposed) this.view.changeViewZones(accessor => accessor.removeZone(id));
			}));
		}
	}

	private renderHint(suggestion: Extract<InlineSuggestion, { kind: 'inlineEdit'; }>, projection: InlineProjection, collapsed: boolean, jump: () => void): void {
		const root = this.view.domNode.domNode;
		const doc = root.ownerDocument;
		const options = this.editor.getOption(EditorOption.inlineSuggest);
		const { target, change } = suggestion;
		const overlay = projection.overlay;
		const panel = doc.createElement('div');
		panel.className = 'inline-edit-panel';
		if (overlay) {
			panel.style.width = overlay.width + 'px';
			panel.style.tabSize = String(this.model.getOptions().tabSize);
			for (const [i, line] of overlay.lines.entries()) {
				const row = doc.createElement('div');
				const tokens = overlay.tokens?.[i];
				if (tokens) {
					for (let j = 0; j < tokens.getCount(); j++) {
						const token = doc.createElement('span');
						token.className = tokens.getClassName(j);
						token.textContent = line.slice(tokens.getStartOffset(j), tokens.getEndOffset(j));
						row.append(token);
					}
				} else row.textContent = line;
				panel.append(row);
			}
			root.append(panel);
		}
		const hint = doc.createElement('button');
		hint.type = 'button';
		hint.className = 'inline-edit-hint';
		hint.onmousedown = event => event.preventDefault();
		hint.onclick = jump;
		root.append(hint);
		this.preview.add(toDisposable(() => { hint.remove(); panel.remove(); }));
		const layout = () => {
			const { scrollPosition, viewportSize, lineHeight } = this.view.viewportLayout;
			const top = this.view.getPositionContentCoordinates(target).top - scrollPosition.top;
			const distant = top < 0 || top + lineHeight > viewportSize.height;
			hint.hidden = !collapsed && (!distant || !options.edits.showLongDistanceHint);
			if (!hint.hidden) {
				const context = options.edits.longDistanceHintContextLineCount;
				const before = Math.max(1, change.range.startLineNumber - context);
				const after = Math.min(this.model.getLineCount(), change.range.endLineNumber + context);
				const lines = [];
				for (let i = before; i < change.range.startLineNumber; i++) lines.push(this.model.getLineContent(i));
				const original = this.model.getLineContent(change.range.startLineNumber);
				const modified = original.slice(0, change.range.startColumn - 1) + change.text + this.model.getLineContent(change.range.endLineNumber).slice(change.range.endColumn - 1);
				lines.push(...(change.text ? modified : original).split('\n'));
				for (let i = change.range.endLineNumber + 1; i <= after; i++) lines.push(this.model.getLineContent(i));
				hint.textContent = (top < 0 ? '↑ ' : '↓ ') + localize('inlineEdit.jump', 'Go to line {0}', target.lineNumber) + '\n' + lines.join('\n');
				const desiredWidth = lines.reduce((max, line) => Math.max(max, this.view.measureTextWidth(line) + 16), 0);
				const bounds = placeLongDistanceHint(this.editor, this.view, top, lines.length, desiredWidth);
				hint.style.top = bounds.top + 'px';
				hint.style.left = bounds.left + 'px';
				hint.style.width = bounds.width + 'px';
				hint.style.maxHeight = bounds.height + 'px';
			}
			if (overlay) {
				panel.hidden = distant;
				const anchor = this.view.getPositionContentCoordinates(overlay.position);
				panel.style.left = (this.editor.getLayoutInfo().contentLeft + (overlay.left ?? 0) - scrollPosition.left) + 'px';
				let y = anchor.top - scrollPosition.top;
				let height = viewportSize.height - y;
				if (overlay.left === undefined) {
					const below = height - lineHeight;
					const desired = overlay.lines.length * lineHeight + 2;
					if (below < desired && y > below) {
						height = Math.min(y, desired);
						y -= height;
					} else {
						y += lineHeight;
						height = below;
					}
				}
				panel.style.top = y + 'px';
				panel.style.maxHeight = Math.max(0, height) + 'px';
				panel.style.lineHeight = lineHeight + 'px';
			}
		};
		this.preview.add(this.view.onDidChangeLayout(layout));
		this.preview.add(this.editor.onDidLayoutChange(() => {
			this.show(suggestion, collapsed, jump);
			suggestion.item.lifetime.show(suggestion, this.kind);
		}));
		layout();
	}
}
