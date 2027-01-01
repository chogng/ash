import { defaultButtonStyles, defaultProgressBarStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ProgressBar } from '../../../../base/browser/ui/progressbar/progressbar.js';
import './canvasFrameNavigator.css';
import { addDisposableListener, h, svg } from '../../../../base/browser/dom.js';
import { isAncestorOfActiveElement } from '../../../../base/browser/focus.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { CanvasStillView, hasCanvasLinks } from '../../canvas/browser/rendering/still/canvasStillView.js';
import { canvasTreeSome, getCanvasImage } from '../../canvas/common/model/canvasShapes.js';
import { renderCanvasShape } from '../../canvas/browser/rendering/svg/canvasSvgRenderer.js';
import type { CanvasWorkingCopy } from './workingCopy/canvasWorkingCopy.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { ArtifactPresentation } from '../../artifact/browser/artifactPresentation.js';
import { ArtifactLinkTargetRegistry } from '../../artifact/common/artifactLinkTargets.js';
import type { CanvasKind } from '../../canvas/common/canvasKinds.js';
import { type InteractionFrame, canvasLinkFrames, frameHref, resolveCanvasPage } from '../../canvas/common/model/canvasInteractions.js';
import type { CanvasEditorWidget } from './widget/canvasEditorWidget.js';

/** Frame selection and read-only presentation belong to one editor instance. */
export class CanvasFrameNavigator extends Disposable {
	public readonly presentation: ArtifactPresentation;
	public readonly presentationControls: HTMLElement;
	private readonly sceneDomNode: SVGSVGElement;
	private readonly still: CanvasStillView;
	private readonly previous: Button;
	private readonly next: Button;
	private readonly counterDomNode: HTMLElement;
	private readonly pageNumber: HTMLElement;
	private readonly selectionChange = this._register(new Emitter<void>());
	public readonly onDidChangeSelection = this.selectionChange.event;
	private readonly frameRender = this._register(new Emitter<{ frame: CanvasShape; scene: SVGSVGElement; backwards: boolean; }>());
	public readonly onDidRenderFrame = this.frameRender.event;
	public get onDidChangePresentation() { return this.presentation.onDidChangeOpen; }
	private frameId: string | undefined;
	private pending?: { id: string; };
	private readonly progress: ProgressBar;
	private steps?: { current: number; count: number; render: (step: number, animate: boolean) => void; };

	constructor(content: HTMLElement, private readonly editor: CanvasEditorWidget, private readonly document: CanvasWorkingCopy) {
		super();
		const ownerDocument = content.ownerDocument;
		this.presentation = this._register(new ArtifactPresentation(ownerDocument, {
			className: 'ash-artifacts-frame-preview',
			label: localize('sessions.artifacts.preview', 'Presentation preview'),
			focusEditor: () => this.editor.focus(),
		}));
		this.presentationControls = h(ownerDocument, 'div', { className: 'ash-artifacts-preview-controls' });
		const step = (offset: number, label: string) => this._register(new Button(this.presentationControls, {
			...defaultButtonStyles, iconOnly: true, size: 'small', label, title: label,
			icon: offset < 0 ? Lxicon.chevronLeft : Lxicon.chevronRight, onClick: () => this.move(offset),
		}));
		this.previous = step(-1, localize('sessions.artifacts.previousPage', 'Previous page'));
		this.pageNumber = h(ownerDocument, 'span', { attributes: { 'aria-hidden': 'true' } });
		this.counterDomNode = h(ownerDocument, 'span', { attributes: { role: 'status', 'aria-live': 'polite' } });
		this.presentationControls.append(this.pageNumber, this.counterDomNode);
		this.next = step(1, localize('sessions.artifacts.nextPage', 'Next page'));
		this.sceneDomNode = svg(ownerDocument, 'svg', { className: 'ash-artifacts-preview-scene' });
		this.still = this._register(new CanvasStillView(this.sceneDomNode));
		this.presentation.domNode.append(this.sceneDomNode);
		content.append(this.presentation.domNode);
		this.progress = this._register(new ProgressBar(content, defaultProgressBarStyles));
		this.progress.element.classList.add('thin', 'ash-artifacts-page-progress');
		this.progress.element.hidden = true;
		this._register(addDisposableListener(this.sceneDomNode, 'click', event => {
			if (this.steps && !event.defaultPrevented) this.move(1);
		}));
		this._register(addDisposableListener(this.presentation.domNode, 'keydown', event => {
			if (event.target === this.presentation.domNode && (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || (this.steps && (event.key === ' ' || event.key === 'Enter')))) {
				event.preventDefault();
				this.move(event.key === 'ArrowLeft' ? -1 : 1);
			}
		}));
		this._register(this.onDidChangePresentation(open => {
			this.steps = undefined;
			if (!open) this.still.clear();
		}));
		this._register(document.model.onDidChange(() => this.update()));
		this.update();
	}
	public get frames(): readonly CanvasShape[] { return this.document.model.value.shapes.filter(shape => shape.kind === 'frame'); }
	public get presentationFrames() { return canvasLinkFrames(this.document.model.value.shapes); }
	private get navigableFrames(): readonly CanvasShape[] { return this.isPresenting ? this.presentationFrames : this.frames; }
	public get selectedFrame() {
		const frame = this.document.model.value.shapes.find(shape => shape.id === this.frameId);
		return frame?.kind === 'frame' && frame.sourcePage === undefined ? frame : undefined;
	}
	public get selectedId(): string | undefined { return this.frameId; }
	public get isPresenting(): boolean { return this.presentation.isOpen; }
	public focus(): void { this.presentation.focus(); }
	public select(id: string, backwards = false): void {
		const frame = this.navigableFrames.find(frame => frame.id === id);
		if (!frame) return;
		if (frame.kind === 'frame' && frame.sourcePage !== undefined) {
			if (this.pending?.id === id) return;
			// Keep the previous page visible until the requested page can be edited.
			const request = this.pending = { id };
			this.progress.element.hidden = false;
			this.progress.element.setAttribute('aria-label', localize('sessions.artifacts.pageLoading', 'Loading page {0}', this.navigableFrames.indexOf(frame) + 1));
			const current = () => !this.isDisposed && this.pending === request;
			void this.document.loadPage(id, current).then(loaded => {
				if (!current()) return;
				this.pending = undefined;
				this.progress.element.hidden = true;
				if (loaded) this.select(id, backwards);
				else this.updateNavigation();
			});
			this.updateNavigation();
			return;
		}
		this.pending = undefined;
		this.progress.element.hidden = true;
		this.setSelectedId(id);
		this.renderFrame(backwards);
	}
	public present(): void {
		if (this.isPresenting) { this.focus(); return; }
		this.presentation.open();
		this.update();
	}
	private setSelectedId(id: string | undefined): void {
		if (this.frameId === id) return;
		this.frameId = id;
		this.selectionChange.fire();
	}
	/** Presentation content can consume navigation before advancing to another page. */
	public setPresentationSteps(count: number, render: (step: number, animate: boolean) => void, backwards: boolean): void {
		this.steps = { current: backwards ? count : 0, count, render };
		render(this.steps.current, !backwards);
		this.updateNavigation();
	}
	private updateNavigation(frames = this.navigableFrames, index = frames.findIndex(frame => frame.id === (this.pending?.id ?? this.frameId))): void {
		const canGoBack = index > 0 || !!this.steps?.current;
		const canAdvance = index >= 0 && (index < frames.length - 1 || !!this.steps && this.steps.current < this.steps.count);
		// Disabling the focused button would send subsequent keystrokes to the document.
		if ((!canGoBack && this.previous.hasFocus()) || (!canAdvance && this.next.hasFocus())) this.focus();
		this.previous.enabled = canGoBack;
		this.next.enabled = canAdvance;
	}
	public move(offset: number): void {
		if (this.isPresenting && this.steps && !this.pending) {
			const next = this.steps.current + offset;
			if (next >= 0 && next <= this.steps.count) {
				this.steps.current = next;
				this.steps.render(next, offset > 0);
				this.updateNavigation();
				return;
			}
		}
		const frames = this.navigableFrames;
		const index = frames.findIndex(frame => frame.id === (this.pending?.id ?? this.frameId));
		const frame = frames[index + offset];
		if (frame) this.select(frame.id, offset < 0);
	}
	private update(): void {
		const frames = this.navigableFrames;
		const frame = frames.find(frame => frame.id === this.frameId);
		if (this.pending && frames.some(page => page.id === this.pending?.id)) {
			if (!frame) this.setSelectedId(undefined);
			return;
		}
		if (!frame || frame.kind === 'frame' && frame.sourcePage !== undefined) {
			this.setSelectedId(undefined);
			if (frames.length) return this.select((frame ?? frames[0]).id);
		}
		this.renderFrame();
	}
	private renderFrame(backwards = false): void {
		const frames = this.navigableFrames;
		const index = frames.findIndex(frame => frame.id === this.frameId);
		this.steps = undefined;
		this.updateNavigation(frames, index);
		this.pageNumber.textContent = `${index + 1} / ${frames.length}`;
		this.counterDomNode.textContent = localize('sessions.artifacts.pageCount', '{0} of {1}', index + 1, frames.length);
		const frame = frames[index];
		if (!frame) {
			// Another pane may have removed the last visible frame.
			if (this.isPresenting) this.presentation.close(isAncestorOfActiveElement(this.presentation.domNode));
			return;
		}
		if (!this.isPresenting) { return; }
		// Links, playable media and slide cues need individual, focusable DOM targets.
		const interactive = canvasTreeSome(shape => !!shape.motion || !!getCanvasImage(this.document.model.value, shape)?.version.video);
		if (hasCanvasLinks([frame]) || interactive([frame])) {
			this.still.clear();
			this.sceneDomNode.setAttribute('viewBox', `0 0 ${frame.width} ${frame.height}`);
			this.sceneDomNode.append(renderCanvasShape({ ...frame, x: 0, y: 0, rotation: 0 }, undefined, this.editor.imageSources));
		} else {
			this.still.showFrame(frame, this.editor.imageSources);
		}
		this.frameRender.fire({ frame, scene: this.sceneDomNode, backwards });
	}
}

export const canvasLinkTargets = new ArtifactLinkTargetRegistry<CanvasEditorWidget>();

export function openCanvasPage(editor: CanvasEditorWidget, href: string): void {
	const frames = canvasLinkFrames(editor.workingCopy.model.value.shapes);
	const page = resolveCanvasPage(frames, editor.currentPage?.id, href);
	if (!page) return status(localize('sessions.artifacts.links.missing', 'Destination unavailable'));
	editor.text.finish();
	if (editor.workingCopy.isPageBased) editor.revealPage(page.id);
	else editor.revealShape(page.id);
	editor.focus();
}

/** Page-based editors reveal a page. Free canvases select and fit the destination artboard. */
export function registerCanvasFrameLinks(
	kind: CanvasKind, label: string, describe: (frame: InteractionFrame, index: number) => { label: string; description?: string; },
): void {
	canvasLinkTargets.register({
		id: kind + '.frames', label, order: 20, when: editor => editor.workingCopy.kind === kind,
		provide: editor => canvasLinkFrames(editor.workingCopy.model.value.shapes).map((frame, index) => {
			const href = frameHref(frame.id);
			return { ...describe(frame, index), href, icon: Lxicon.frame, open: () => openCanvasPage(editor, href) };
		}),
	});
}
