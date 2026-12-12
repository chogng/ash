import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { Range } from '../core/range.js';
import { IEditorConfiguration } from '../config/editorConfiguration.js';
import { IModelDecoration, ITextModel } from '../model.js';
import { IViewModelLines } from './viewModelLines.js';
import { ViewModelDecoration } from './viewModelDecoration.js';
import { IViewDecorationsCollection, IInlineModelDecorationsComputerContext, InlineModelDecorationsComputer } from './inlineDecorations.js';
import { ICoordinatesConverter } from '../coordinatesConverter.js';
import { EditorOption, filterFontDecorations, filterValidationDecorations } from '../config/editorOptions.js';

export class ViewModelDecorations extends Disposable {

	private readonly editorId: number;
	private readonly configuration: IEditorConfiguration;
	private readonly _linesCollection: IViewModelLines;

	private readonly _inlineDecorationsComputer: InlineModelDecorationsComputer;

	private _cachedModelDecorationsResolver: IViewDecorationsCollection | null;
	private _cachedModelDecorationsResolverViewRange: Range | null;
	private modelVersion = -1;
	private scrollWindow: { range: Range; entries: IModelDecoration[]; } | undefined;

	constructor(editorId: number, private readonly model: ITextModel, configuration: IEditorConfiguration, linesCollection: IViewModelLines, private readonly coordinatesConverter: ICoordinatesConverter) {
		super();
		this.editorId = editorId;
		this.configuration = configuration;
		this._linesCollection = linesCollection;
		const context: IInlineModelDecorationsComputerContext = {
			getModelDecorations: (viewRange: Range, onlyMinimapDecorations: boolean, onlyMarginDecorations: boolean) => {
				const read = (range: Range) => this._linesCollection.getDecorationsInRange(range, this.editorId, filterValidationDecorations(this.configuration.options), filterFontDecorations(this.configuration.options), onlyMinimapDecorations, onlyMarginDecorations);
				const decorations = onlyMinimapDecorations || onlyMarginDecorations || viewRange.startLineNumber === viewRange.endLineNumber
					? read(viewRange) : this.readViewport(viewRange, read);
				return this.configuration.options.get(EditorOption.bracketPairColorization).enabled
					? decorations
					: decorations.filter(decoration => decoration.options.description !== 'BracketPairColorization');
			},
		};
		this._inlineDecorationsComputer = new InlineModelDecorationsComputer(context, model, coordinatesConverter);
		this._cachedModelDecorationsResolver = null;
		this._cachedModelDecorationsResolverViewRange = null;
		this._register(toDisposable(() => this.reset()));
		this._register(configuration.onDidChangeFast(event => {
			if (event.hasChanged(EditorOption.bracketPairColorization)
				|| event.hasChanged(EditorOption.readOnly)
				|| event.hasChanged(EditorOption.renderValidationDecorations)
				|| event.hasChanged(EditorOption.effectiveAllowVariableFonts)) {
				this.reset();
			}
		}));
	}

	private _clearCachedModelDecorationsResolver(): void {
		this.scrollWindow = undefined;
		this._cachedModelDecorationsResolver = null;
		this._cachedModelDecorationsResolverViewRange = null;
	}

	private readViewport(view: Range, read: (range: Range) => IModelDecoration[]): IModelDecoration[] {
		// Only speculate during overlapping scrolls. Edits, folds and jumps pay for exactly one viewport.
		const previous = this._cachedModelDecorationsResolverViewRange;
		if (!previous || !Range.areIntersectingOrTouching(previous, view) || this._linesCollection.getHiddenAreas().length) {
			this.scrollWindow = undefined;
			return read(view);
		}
		const modelRange = this.coordinatesConverter.convertViewRangeToModelRange(view);
		// Bracket colors are computed for whole logical lines, including wrapped fragments.
		if (modelRange.startColumn !== 1 || modelRange.endColumn !== this.model.getLineMaxColumn(modelRange.endLineNumber)) return read(view);
		if (!this.scrollWindow?.range.containsRange(modelRange)) {
			const height = view.endLineNumber - view.startLineNumber + 1;
			const first = Math.max(1, view.startLineNumber - height);
			const last = Math.min(this._linesCollection.getViewLineCount(), view.endLineNumber + height);
			const expanded = new Range(first, this._linesCollection.getViewLineMinColumn(first), last, this._linesCollection.getViewLineMaxColumn(last));
			const range = this.coordinatesConverter.convertViewRangeToModelRange(expanded);
			if (!range.containsRange(modelRange)) return read(view);
			this.scrollWindow = { range, entries: read(expanded) };
		}
		return this.scrollWindow.entries.filter(entry => Range.areIntersectingOrTouching(entry.range, modelRange));
	}

	public reset(): void {
		this._inlineDecorationsComputer.reset();
		this._clearCachedModelDecorationsResolver();
	}

	public onModelDecorationsChanged(): void {
		this._inlineDecorationsComputer.onModelDecorationsChanged();
		this._clearCachedModelDecorationsResolver();
	}

	public onLineMappingChanged(): void {
		this._inlineDecorationsComputer.onLineMappingChanged();

		this._clearCachedModelDecorationsResolver();
	}

	public getMinimapDecorationsInRange(range: Range): ViewModelDecoration[] {
		return this._inlineDecorationsComputer.getMinimapDecorations(range);
	}

	public getDecorationsViewportData(viewRange: Range): IViewDecorationsCollection {
		const version = this.model.getVersionId();
		if (this.modelVersion !== version) {
			this.modelVersion = version;
			this.reset();
		}
		let cacheIsValid = (this._cachedModelDecorationsResolver !== null);
		cacheIsValid = cacheIsValid && (viewRange.equalsRange(this._cachedModelDecorationsResolverViewRange));
		if (!cacheIsValid) {
			this._cachedModelDecorationsResolver = this._inlineDecorationsComputer.getDecorations(viewRange, false, false);
			this._cachedModelDecorationsResolverViewRange = viewRange;
		}
		return this._cachedModelDecorationsResolver!;
	}

	public getDecorationsOnLine(lineNumber: number, onlyMinimapDecorations: boolean = false, onlyMarginDecorations: boolean = false): IViewDecorationsCollection {
		const range = new Range(lineNumber, this._linesCollection.getViewLineMinColumn(lineNumber), lineNumber, this._linesCollection.getViewLineMaxColumn(lineNumber));
		return this._inlineDecorationsComputer.getDecorations(range, onlyMinimapDecorations, onlyMarginDecorations);
	}
}
