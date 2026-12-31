import { throwIfCancelled, CancellationTokenSource, CancellationToken } from '../../../../base/common/cancellation.js';
import { getWindowId } from '../../../../base/browser/window.js';
import './links.css';
import { EditorAction, registerEditorAction, registerEditorContribution, type ServicesAccessor } from '../../../browser/editorFeatureRegistration.js';
import { addDisposableListener, stopEvent, ModifierKeyEmitter, type IModifierKeyStatus } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ILanguageFeaturesService } from '../../../common/services/languageFeatures.js';
import type { ICodeEditor } from '../../../browser/editorBrowser.js';
import { EditorOption } from '../../../common/config/editorOptions.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { Range } from '../../../common/core/range.js';
import { computeLinks } from '../../../common/languages/linkComputer.js';
import { createLanguageFeatureRequest, isLanguageFeatureRequestCurrent } from '../../../common/languages.js';
import type { ILinksList } from '../../../common/languages.js';
import { Position } from '../../../common/core/position.js';
import { type View } from '../../../browser/view.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { localize2 } from '../../../../nls.js';
import { ILanguageFeatureDebounceService, type IFeatureDebounceInformation } from '../../../common/services/languageFeatureDebounce.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';

/** Resolves document links and opens them through the editor's service scope. */
interface LinkOccurrence {
	readonly range: Range;
	readonly target: string;
	readonly tooltip?: string;
}

export class LinkDetector extends Disposable {
	public static readonly ID = 'editor.linkDetector';

	public static get(editor: ICodeEditor): LinkDetector | null {
		return editor.getContribution<LinkDetector>(LinkDetector.ID);
	}

	private builtinLinks: readonly LinkOccurrence[] | undefined;
	private readonly dirtyBuiltinLines = new Set<number>();
	private readonly modifierKeys: ModifierKeyEmitter;
	private readonly recompute: RunOnceScheduler;
	private readonly debounceInformation: IFeatureDebounceInformation;
	private request: CancellationTokenSource | undefined;
	private links: readonly LinkOccurrence[] | undefined;
	private activeLink: LinkOccurrence | undefined;
	private hoverPosition: Position | undefined;

	constructor(
		private readonly viewport: View,
		private readonly editor: ICodeEditor,
		private readonly onError: (error: unknown) => void,
		@ILanguageFeaturesService private readonly languageFeatures: ILanguageFeaturesService,
		@IOpenerService private readonly openerService: IOpenerService,
		@ILanguageFeatureDebounceService languageFeatureDebounceService: ILanguageFeatureDebounceService,
	) {
		super();
		this.debounceInformation = languageFeatureDebounceService.for(languageFeatures.linkProvider, 'Links');
		this.recompute = this._register(new RunOnceScheduler(() => this.computeLinksNow(), 0));
		this.modifierKeys = ModifierKeyEmitter.getInstance(viewport.domNode.domNode.ownerDocument.defaultView!);
		this._register(this.modifierKeys.event(() => this.updateLinkClass()));
		this._register(editor.onDidChangeConfiguration(event => {
			if (event.hasChanged(EditorOption.links) || event.hasChanged(EditorOption.multiCursorModifier)) this.invalidate();
		}));
		this._register(toDisposable(() => {
			this.clear();
			this.builtinLinks = undefined;
			this.dirtyBuiltinLines.clear();
		}));
		this._register(addDisposableListener<PointerEvent>(viewport.domNode.domNode, 'pointermove', event => this.update(event)));
		this._register(addDisposableListener(viewport.domNode.domNode, 'pointerleave', () => this.clearHover()));
		this._register(addDisposableListener<PointerEvent>(viewport.domNode.domNode, 'pointerdown', event => {
			if (event.button !== 0 || !this.editor.getOption(EditorOption.links) || !this.isTrigger(event) || event.getModifierState('AltGraph')) return;
			const target = viewport.getNearestTargetAtClientPoint({ clientX: event.clientX, clientY: event.clientY });
			const link = target?.kind === 'text' ? this.links?.find(link => link.range.containsPosition(target.position)) : undefined;
			if (!link) return;
			stopEvent(event);
			const openToSide = this.editor.getOption(EditorOption.multiCursorModifier) === 'altKey'
				? event.altKey
				: (isMacintosh ? event.metaKey : event.ctrlKey);
			this.openLinkOccurrence(link, openToSide, true);
		}));
		this._register(viewport.textModel.onDidChangeContent(change => {
			if (change.changes.some(edit => edit.range.startLineNumber !== edit.range.endLineNumber || /[\r\n]/u.test(edit.text))) {
				this.builtinLinks = undefined;
				this.dirtyBuiltinLines.clear();
			} else {
				for (const edit of change.changes) this.dirtyBuiltinLines.add(edit.range.startLineNumber);
			}
			this.invalidate(this.debounceInformation.get(viewport.textModel));
		}));
		this._register(viewport.textModel.onDidChangeLanguage(() => this.invalidate()));
		this._register(languageFeatures.linkProvider.onDidChange(() => this.invalidate()));
		// Keyboard opening needs the same provider results without a preceding pointer hover.
		this.recompute.schedule();
	}

	public getLinkOccurrence(position: Position | null): LinkOccurrence | null {
		if (!position || !this.editor.getOption(EditorOption.links)) return null;
		return this.links?.find(link => link.range.containsPosition(position)) ?? null;
	}

	public openLinkOccurrence(occurrence: LinkOccurrence, openToSide: boolean, fromUserGesture = false): void {
		void this.openerService.open(occurrence.target, {
			openToSide,
			sourceWindowId: getWindowId(this.viewport.domNode.domNode.ownerDocument.defaultView!),
			fromUserGesture,
			allowContributedOpeners: true,
		}).catch(this.onError);
	}

	private isTrigger(event: IModifierKeyStatus): boolean {
		return this.editor.getOption(EditorOption.multiCursorModifier) === 'altKey'
			? (isMacintosh ? event.metaKey : event.ctrlKey)
			: event.altKey;
	}

	private updateLinkClass(): void {
		this.viewport.domNode.domNode.classList.toggle('stanza-editor-link-target', this.activeLink !== undefined && this.isTrigger(this.modifierKeys.keyStatus));
	}

	private update(event: PointerEvent): void {
		if (!this.editor.getOption(EditorOption.links) || this.links?.length === 0) return;
		const target = this.viewport.getNearestTargetAtClientPoint({ clientX: event.clientX, clientY: event.clientY });
		if (!target || target.kind !== 'text') {
			this.clearHover();
			return;
		}
		this.hoverPosition = target.position;
		this.activeLink = this.links?.find(link => link.range.containsPosition(target.position));
		this.updateLinkClass();
		this.computeLinksNow();
	}

	private computeLinksNow(): void {
		if (!this.editor.getOption(EditorOption.links) || this.links !== undefined || this.request) return;
		const request = this.request = new CancellationTokenSource();
		void this.load(request);
	}

	private async load(request: CancellationTokenSource): Promise<void> {
		try {
			const stopwatch = new StopWatch(false);
			const links = await this.provideLinks(request.token);
			if (request.token.isCancellationRequested) return;
			this.debounceInformation.update(this.viewport.textModel, stopwatch.elapsed());
			this.links = links;
			this.activeLink = this.hoverPosition
				? this.links.find(link => link.range.containsPosition(this.hoverPosition!))
				: undefined;
			this.updateLinkClass();
		} catch (error) {
			if (!request.token.isCancellationRequested) this.onError(error);
		} finally {
			if (this.request === request) {
				this.request = undefined;
			}
		}
	}

	private async provideLinks(token: CancellationToken): Promise<readonly LinkOccurrence[]> {
		const model = this.viewport.textModel;
		const request = { ...createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri };
		const links: LinkOccurrence[] = [];
		const seen = new Set<string>();
		for (const provider of this.languageFeatures.linkProvider.ordered(model)) {
			if (!isLanguageFeatureRequestCurrent(request)) return Object.freeze([]);
			let result: ILinksList | null | undefined;
			try {
				result = await provider.provideLinks(model, token);
				if (!isLanguageFeatureRequestCurrent(request)) return [];
				for (const link of result?.links ?? []) {
					const target = link.url?.toString();
					if (!target) continue;
					const range = Range.lift(link.range);
					const key = `${model.offsetAt(range.getStartPosition())}:${model.offsetAt(range.getEndPosition())}:${target}`;
					if (seen.has(key)) continue;
					seen.add(key);
					links.push(Object.freeze({ range, target, tooltip: link.tooltip }));
				}
			} catch (error) {
				if (isLanguageFeatureRequestCurrent(request)) this.onError(error);
			} finally {
				result?.dispose?.();
			}
		}
		if (!isLanguageFeatureRequestCurrent(request) || this.isDisposed) return Object.freeze([]);
		const detected = await this.computeBuiltinLinks(token);
		if (!isLanguageFeatureRequestCurrent(request) || this.isDisposed) return Object.freeze([]);
		// Both lists are ordered by start. A sweep preserves provider precedence
		// without comparing every detected URL against every provider range.
		const providerRanges = links.map(link => link.range).sort(Range.compareRangesUsingStarts);
		let providerIndex = 0;
		for (const link of detected) {
			while (providerIndex < providerRanges.length && Position.compare(providerRanges[providerIndex].getEndPosition(), link.range.getStartPosition()) <= 0) providerIndex++;
			const candidate = providerRanges[providerIndex];
			if (!candidate || !Range.areIntersecting(candidate, link.range)) links.push(link);
		}
		return Object.freeze(links);
	}

	private async computeBuiltinLinks(token: CancellationToken): Promise<readonly LinkOccurrence[]> {
		const model = this.viewport.textModel, version = model.version;
		if (this.builtinLinks && this.dirtyBuiltinLines.size === 0) return this.builtinLinks;
		const previous = this.builtinLinks;
		const dirty = new Set(this.dirtyBuiltinLines);
		const result: LinkOccurrence[] = previous ? previous.filter(link => !dirty.has(link.range.startLineNumber)) : [];
		const scan = (start: number, end: number): void => {
			for (const link of computeLinks({ getLineCount: () => end - start + 1, getLineContent: line => model.getLineContent(start + line - 1) })) {
				const range = Range.lift(link.range).delta(start - 1);
				result.push(Object.freeze({ range, target: String(link.url) }));
			}
		};
		if (previous) {
			for (const line of dirty) scan(line, line);
			result.sort((left, right) => Range.compareRangesUsingStarts(left.range, right.range));
		} else {
			for (let start = 1; start <= model.getLineCount(); start += 8192) {
				if (start > 1) await new Promise<void>(resolve => setTimeout(resolve, 0));
				throwIfCancelled(token);
				if (this.isDisposed || model.isDisposed() || model.version !== version) return [];
				scan(start, Math.min(model.getLineCount(), start + 8191));
			}
		}
		throwIfCancelled(token);
		if (this.isDisposed || model.isDisposed() || model.version !== version) return [];
		this.builtinLinks = Object.freeze(result);
		this.dirtyBuiltinLines.clear();
		return this.builtinLinks;
	}

	private invalidate(delay = 0): void {
		this.clear();
		this.recompute.schedule(delay);
	}

	private clearHover(): void {
		this.activeLink = undefined;
		this.hoverPosition = undefined;
		this.viewport.domNode.domNode.classList.remove('stanza-editor-link-target');
	}

	private clear(): void {
		this.recompute.cancel();
		this.request?.dispose(true);
		this.request = undefined;
		this.links = undefined;
		this.clearHover();
	}
}

class OpenLinkAction extends EditorAction {
	constructor() {
		super({
			id: 'editor.action.openLink',
			label: localize2({ bundle: 'ash', key: 'editor.openLink' }, 'Open Link'),
			precondition: undefined,
		});
	}

	public run(_accessor: ServicesAccessor, editor: ICodeEditor): void {
		const detector = LinkDetector.get(editor);
		if (!detector) return;
		for (const selection of editor.getSelections() ?? []) {
			const link = detector.getLinkOccurrence(selection.getEndPosition());
			if (link) detector.openLinkOccurrence(link, false, true);
		}
	}
}

class CopyLinkAction extends EditorAction {
	constructor() {
		super({
			id: 'editor.action.copyLink',
			label: localize2({ bundle: 'ash', key: 'editor.copyLink' }, 'Copy Link Address'),
			precondition: undefined,
		});
	}

	public run(accessor: ServicesAccessor, editor: ICodeEditor): Promise<void> | undefined {
		const link = LinkDetector.get(editor)?.getLinkOccurrence(editor.getPosition());
		if (link) return accessor.get(IClipboardService).writeText(link.target);
	}
}

registerEditorContribution({
	id: LinkDetector.ID, install: context => {
		if (context.kind !== 'text') return;
		return context.instantiationService.createInstance(LinkDetector, context.view, context.editor, context.onLanguageError);
	}
});
registerEditorAction(OpenLinkAction);
registerEditorAction(CopyLinkAction);
