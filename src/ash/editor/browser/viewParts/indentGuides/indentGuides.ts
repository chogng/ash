import './indentGuides.css';
import { htmlAttributeEncodeValue } from '../../../../base/common/strings.js';
import { EditorOption, type InternalGuidesOptions } from '../../../common/config/editorOptions.js';
import { Position } from '../../../common/core/position.js';
import { HorizontalGuidesState, type IndentGuide } from '../../../common/textModelGuides.js';
import { type IViewModel, type TextMeasurer } from '../../../common/viewModel.js';
import { type EditorVisualLine, type EditorVisualLineProjection } from '../../../common/viewModel/modelLineProjection.js';
import { DynamicViewOverlay } from '../../view/dynamicViewOverlay.js';
import { type RenderingContext } from '../../view/renderingContext.js';
import { type ViewContext } from '../../../common/viewModel/viewContext.js';
import * as viewEvents from '../../../common/viewEvents.js';

interface IndentGuidesOptions {
	readonly viewModel: IViewModel;
	readonly readVisualProjection: () => EditorVisualLineProjection;
	readonly readTextLeft: () => number;
	readonly textMeasurer: TextMeasurer;
}

/** Owns and projects the visible indentation-guide rows. */
export class IndentGuidesOverlay extends DynamicViewOverlay {
	private _renderResult: string[] = [];
	private guides: InternalGuidesOptions;
	private primaryPosition: Position | undefined;
	private readonly viewModel: IViewModel;
	private readonly readVisualProjection: () => EditorVisualLineProjection;
	private readonly readTextLeft: () => number;
	private readonly textMeasurer: TextMeasurer;
	constructor(private readonly context: ViewContext, options: IndentGuidesOptions) {
		super();
		this.context.addEventHandler(this);
		this.guides = this.context.configuration.options.get(EditorOption.guides);
		this.primaryPosition = options.viewModel.getPrimaryCursorState().modelState.position;
		this.viewModel = options.viewModel;
		this.readVisualProjection = options.readVisualProjection;
		this.readTextLeft = options.readTextLeft;
		this.textMeasurer = options.textMeasurer;
	}

	public override dispose(): void {
		this.context.removeEventHandler(this);
		this._renderResult = [];
		super.dispose();
	}

	public override onConfigurationChanged(_event: viewEvents.ViewConfigurationChangedEvent): boolean {
		this.guides = this.context.configuration.options.get(EditorOption.guides);
		return true;
	}

	public override onCursorStateChanged(event: viewEvents.ViewCursorStateChangedEvent): boolean {
		const position = event.modelSelections[0]?.getPosition();
		if (!position || this.primaryPosition?.equals(position)) return false;
		this.primaryPosition = position;
		return true;
	}

	public override onDecorationsChanged(_event: viewEvents.ViewDecorationsChangedEvent): boolean { return true; }
	public override onFlushed(_event: viewEvents.ViewFlushedEvent): boolean { return true; }
	public override onLineMappingChanged(_event: viewEvents.ViewLineMappingChangedEvent): boolean { return true; }
	public override onLinesChanged(_event: viewEvents.ViewLinesChangedEvent): boolean { return true; }
	public override onLinesDeleted(_event: viewEvents.ViewLinesDeletedEvent): boolean { return true; }
	public override onLinesInserted(_event: viewEvents.ViewLinesInsertedEvent): boolean { return true; }
	public override onScrollChanged(event: viewEvents.ViewScrollChangedEvent): boolean { return event.scrollTopChanged; }
	public override onZonesChanged(_event: viewEvents.ViewZonesChangedEvent): boolean { return true; }
	public override onLanguageConfigurationChanged(_event: viewEvents.ViewLanguageConfigurationEvent): boolean { return true; }

	public prepareRender(context: RenderingContext): void {
		const bracketGuides = this.resolveBracketGuides(context);
		const { startLineNumber, endLineNumber } = context.viewportData;
		const indentation = this.guides.indentation ? this.viewModel.getLinesIndentGuides(startLineNumber, endLineNumber) : [];
		if (!indentation.some(depth => depth > 0) && !bracketGuides.some(guides => guides.length > 0)) {
			this._renderResult = [];
			return;
		}
		const activeIndentation = this.guides.indentation && this.guides.highlightActiveIndentation !== false
			? this.viewModel.getActiveIndentGuide(this.viewModel.getPrimaryCursorState().viewState.position.lineNumber, startLineNumber, endLineNumber)
			: undefined;
		const { indentSize } = this.viewModel.model.getOptions();
		const projection = this.readVisualProjection();
		const textLeft = this.readTextLeft();
		const measureLineWidth = this.textMeasurer.measureLineWidth.bind(this.textMeasurer);
		// ViewOverlays consumes HTML. Share repeated indentation levels for this
		// pass without creating and serializing a second, detached viewport.
		const offsets: number[] = [];
		const guides: string[] = [];
		const activeGuides: string[] = [];
		const plainRows: string[] = [];
		const output: string[] = [];
		for (let lineNumber = startLineNumber; lineNumber <= endLineNumber; lineNumber++) {
			const index = lineNumber - startLineNumber;
			const visualLine = projection.lineAt(lineNumber - 1);
			if (!visualLine) continue;
			let content = '';
			let bracketColumns: Set<number> | undefined;
			for (const guide of bracketGuides[index] ?? []) {
				const html = this.renderBracketGuide(visualLine, context.getLineHeightForLineNumber(lineNumber), guide, textLeft, measureLineWidth);
				if (!html) continue;
				content += html;
				if (!guide.horizontalLine) (bracketColumns ??= new Set()).add(guide.visibleColumn);
			}
			const highlight = this.guides.highlightActiveIndentation === 'always' || !content;
			const depth = indentation[index] ?? 0;
			const activeLevel = highlight && activeIndentation && activeIndentation.startLineNumber <= lineNumber && lineNumber <= activeIndentation.endLineNumber
				? activeIndentation.indent : undefined;
			const plain = !content && visualLine.firstForLogicalLine && activeLevel === undefined;
			if (plain && plainRows[depth] !== undefined) {
				output[index] = plainRows[depth];
				continue;
			}
			for (let level = 1; level <= depth; level++) {
				const spaces = (level - 1) * indentSize;
				const offset = offsets[level] ??= measureLineWidth(' '.repeat(spaces));
				if (!visualLine.firstForLogicalLine && offset >= (visualLine.wrappedTextIndentWidth ?? 0)) break;
				if (bracketColumns?.has(spaces + 1)) continue;
				const active = activeLevel === level;
				const cache = active ? activeGuides : guides;
				content += cache[level] ??= `<span class="core-guide stanza-editor-indent-guide${active ? ' active' : ''}" data-indent-level="${level}" style="left:${textLeft + offset}px"></span>`;
			}
			if (plain) plainRows[depth] = content;
			output[index] = content;
		}
		this._renderResult = output;
	}

	public render(startLineNumber: number, lineNumber: number): string {
		return this._renderResult[lineNumber - startLineNumber] ?? '';
	}

	private resolveBracketGuides(context: RenderingContext): IndentGuide[][] {
		if (this.guides.bracketPairs === false || this.viewModel.model.isTooLargeForTokenization()) {
			return [];
		}
		let horizontalGuides = HorizontalGuidesState.Disabled;
		if (this.guides.bracketPairsHorizontal === true) {
			horizontalGuides = HorizontalGuidesState.Enabled;
		} else if (this.guides.bracketPairsHorizontal === 'active') {
			horizontalGuides = HorizontalGuidesState.EnabledForActive;
		}
		return this.viewModel.getBracketGuidesInRangeByLine(
			context.viewportData.startLineNumber,
			context.viewportData.endLineNumber,
			this.viewModel.getPrimaryCursorState().modelState.position ?? null,
			{
				includeInactive: this.guides.bracketPairs === true,
				horizontalGuides,
				highlightActive: this.guides.highlightActiveBracketPair,
			},
		);
	}

	private renderBracketGuide(
		visualLine: EditorVisualLine,
		lineHeight: number,
		guide: IndentGuide,
		textLeft: number,
		measureLineWidth: (text: string) => number,
	): string {
		if (guide.visibleColumn < 1) {
			return '';
		}
		const offset = measureLineWidth(' '.repeat(guide.visibleColumn - 1));
		if (!visualLine.firstForLogicalLine && offset >= (visualLine.wrappedTextIndentWidth ?? 0)) {
			return '';
		}
		const left = textLeft + offset;
		const text = this.viewModel.model.getLineContent(visualLine.logicalLineIndex + 1);
		const bracketLeft = (column: number): number => textLeft + (visualLine.wrappedTextIndentWidth ?? 0) + measureLineWidth(text.slice(visualLine.startColumn, column));
		if (guide.horizontalLine) {
			const endColumn = guide.horizontalLine.endColumn - 1;
			if (endColumn < visualLine.startColumn || endColumn >= visualLine.endColumn) {
				return '';
			}
			const end = bracketLeft(endColumn);
			if (end <= left) {
				return '';
			}
			const position = guide.horizontalLine.top ? `top:${lineHeight / 2}px` : `top:${lineHeight}px;transform:translateY(-100%)`;
			return `<span class="stanza-editor-bracket-guide-horizontal ${htmlAttributeEncodeValue(guide.className)}" style="left:${left}px;width:${end - left}px;${position}"></span>`;
		}
		const openingColumnIndex = guide.forWrappedLinesAfterColumn - 1;
		const closingColumnIndex = guide.forWrappedLinesBeforeOrAtColumn - 1;
		if (openingColumnIndex >= 0 && visualLine.endColumn <= openingColumnIndex) {
			return '';
		}
		if (closingColumnIndex >= 0 && visualLine.startColumn > closingColumnIndex) {
			return '';
		}
		const openingVisualLine = openingColumnIndex >= visualLine.startColumn && openingColumnIndex < visualLine.endColumn;
		const closingVisualLine = closingColumnIndex >= visualLine.startColumn && closingColumnIndex < visualLine.endColumn;
		const openingLeft = openingVisualLine ? bracketLeft(openingColumnIndex) : left;
		const top = openingVisualLine ? (openingLeft > left ? lineHeight - 1 : lineHeight / 2) : 0;
		let bottom = 0;
		if (closingVisualLine) {
			bottom = text.slice(visualLine.startColumn, closingColumnIndex).trim() ? 1 : lineHeight / 2;
		}
		return `<span class="core-guide stanza-editor-bracket-guide ${htmlAttributeEncodeValue(guide.className)}" style="left:${left}px;top:${top}px;height:${lineHeight - top - bottom}px"></span>`;
	}
}
