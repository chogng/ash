import './lineNumbers.css';
import { htmlAttributeEncodeValue } from '../../../../base/common/strings.js';
import { EditorOption, type InternalEditorRenderLineNumbersOptions, RenderLineNumbersType } from '../../../common/config/editorOptions.js';
import { type EditorVisualLineProjection } from '../../../common/viewModel/modelLineProjection.js';
import { type IViewModel } from '../../../common/viewModel.js';
import { type RenderingContext } from '../../view/renderingContext.js';
import { type ViewContext } from '../../../common/viewModel/viewContext.js';
import { DynamicViewOverlay } from '../../view/dynamicViewOverlay.js';
import * as viewEvents from '../../../common/viewEvents.js';

interface LineNumbersOverlayOptions {
	readonly viewModel: IViewModel;
	readonly readVisualProjection: () => EditorVisualLineProjection;
}

// Most recycled margin rows only change their number. Keep the existing
// text node when both projections consist of exactly one plain numeric label.
const plainNumber = /^<span class="line-numbers">(\d+)<\/span>$/;

export function updatePlainLineNumber(row: HTMLElement, previous: string, content: string): boolean {
	if (!plainNumber.test(previous)) return false;
	const label = plainNumber.exec(content);
	const text = row.firstChild?.firstChild;
	if (!label || text?.nodeType !== 3) return false;
	text.nodeValue = label[1]!;
	return true;
}

/** Projects line numbers into virtual rows. */
export class LineNumbersOverlay extends DynamicViewOverlay {
	public static readonly CLASS_NAME = 'line-numbers';
	private _renderResult: string[] = [];
	private lineNumbers: InternalEditorRenderLineNumbersOptions;
	private activeLineNumber: number;
	private readonly viewModel: IViewModel;
	private readonly readVisualProjection: () => EditorVisualLineProjection;

	constructor(private readonly context: ViewContext, options: LineNumbersOverlayOptions) {
		super();
		this.context.addEventHandler(this);
		this.lineNumbers = this.context.configuration.options.get(EditorOption.lineNumbers);
		this.viewModel = options.viewModel;
		this.activeLineNumber = this.viewModel.getPrimaryCursorState().modelState.position.lineNumber;
		this.readVisualProjection = options.readVisualProjection;
	}

	public override dispose(): void {
		this.context.removeEventHandler(this);
		this._renderResult = [];
		super.dispose();
	}

	public override onConfigurationChanged(_event: viewEvents.ViewConfigurationChangedEvent): boolean {
		this.lineNumbers = this.context.configuration.options.get(EditorOption.lineNumbers);
		return true;
	}

	public override onCursorStateChanged(event: viewEvents.ViewCursorStateChangedEvent): boolean {
		const activeLineNumber = event.modelSelections[0]?.positionLineNumber ?? this.activeLineNumber;
		const activeLineChanged = activeLineNumber !== this.activeLineNumber;
		this.activeLineNumber = activeLineNumber;
		return activeLineChanged;
	}

	public override onDecorationsChanged(event: viewEvents.ViewDecorationsChangedEvent): boolean { return event.affectsLineNumber; }
	public override onFlushed(_event: viewEvents.ViewFlushedEvent): boolean { return true; }
	public override onLinesChanged(_event: viewEvents.ViewLinesChangedEvent): boolean { return true; }
	public override onLinesDeleted(_event: viewEvents.ViewLinesDeletedEvent): boolean { return true; }
	public override onLinesInserted(_event: viewEvents.ViewLinesInsertedEvent): boolean { return true; }
	public override onScrollChanged(event: viewEvents.ViewScrollChangedEvent): boolean { return event.scrollTopChanged; }
	public override onZonesChanged(_event: viewEvents.ViewZonesChangedEvent): boolean { return true; }

	public prepareRender(context: RenderingContext): void {
		this._renderResult = [];
		if (this.lineNumbers.renderType === RenderLineNumbersType.Off) {
			return;
		}
		const visualProjection = this.readVisualProjection();
		const activeLineNumber = this.viewModel.getPrimaryCursorState().modelState.position.lineNumber;
		for (let lineNumber = context.viewportData.startLineNumber; lineNumber <= context.viewportData.endLineNumber; lineNumber++) {
			const visualLine = visualProjection.lineAt(lineNumber - 1);
			if (!visualLine) {
				this._renderResult.push('');
				continue;
			}
			const modelLineNumber = visualLine.logicalLineIndex + 1;
			const isActive = modelLineNumber === activeLineNumber;
			const active = isActive ? ' active active-line-number' : '';
			const relativeCurrent = isActive && this.lineNumbers.renderType === RenderLineNumbersType.Relative ? ' relative-current-line-number' : '';
			const label = visualLine.firstForLogicalLine
				? renderLineNumber(this.lineNumbers, modelLineNumber, activeLineNumber, visualProjection.visualLineCount)
				: '';
			this._renderResult.push(`<span class="${LineNumbersOverlay.CLASS_NAME}${active}${relativeCurrent}">${htmlAttributeEncodeValue(String(label))}</span>`);
		}
	}

	public render(startLineNumber: number, lineNumber: number): string {
		return this._renderResult[lineNumber - startLineNumber] ?? '';
	}
}

function renderLineNumber(options: InternalEditorRenderLineNumbersOptions, lineNumber: number, activeLineNumber: number, viewLineCount: number): string {
	switch (options.renderType) {
		case RenderLineNumbersType.Off: return '';
		case RenderLineNumbersType.On: return String(lineNumber);
		case RenderLineNumbersType.Relative:
			return String(lineNumber === activeLineNumber ? lineNumber : Math.abs(lineNumber - activeLineNumber));
		case RenderLineNumbersType.Interval:
			return lineNumber === activeLineNumber || lineNumber === viewLineCount || lineNumber % 10 === 0 ? String(lineNumber) : '';
		case RenderLineNumbersType.Custom: return options.renderFn?.(lineNumber) ?? '';
	}
}
