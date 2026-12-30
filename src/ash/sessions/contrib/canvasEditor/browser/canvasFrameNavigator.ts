import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import './canvasFrameNavigator.css';
import { addDisposableListener, h, svg } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { renderCanvasShape } from './rendering/canvasSvgRenderer.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import type { CanvasShape } from '../common/model/canvasDocument.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { ArtifactLinkTargetRegistry } from '../../artifact/common/artifactLinkTargets.js';
import type { CanvasKind } from '../common/canvasKinds.js';
import type { InteractionFrame } from '../common/model/canvasInteractions.js';
import { canvasLinkFrames, frameHref, resolveCanvasPage } from '../common/model/canvasPageLinks.js';
import type { CanvasEditorWidget } from './widget/canvasEditorWidget.js';

/** Frame selection and read-only presentation belong to one editor instance. */
export class CanvasFrameNavigator extends Disposable {
	public readonly previewDomNode: HTMLElement;
	private readonly sceneDomNode: SVGSVGElement;
	private readonly previous: Button;
	private readonly next: Button;
	private readonly counterDomNode: HTMLElement;
	private readonly editorDomNode: HTMLElement;
	private readonly selectionChange = this._register(new Emitter<void>());
	public readonly onDidChangeSelection = this.selectionChange.event;
	private readonly previewRender = this._register(new Emitter<{ frame: CanvasShape; scene: SVGSVGElement; backwards: boolean; }>());
	public readonly onDidRenderPreview = this.previewRender.event;
	private readonly presentationChange = this._register(new Emitter<boolean>());
	public readonly onDidChangePresentation = this.presentationChange.event;
	private frameId: string | undefined;
	private presenting = false;
	private steps?: { current: number; count: number; render: (step: number, animate: boolean) => void; };

	constructor(content: HTMLElement, private readonly document: CanvasWorkingCopy) {
		super();
		const ownerDocument = content.ownerDocument;
		this.editorDomNode = content.firstElementChild as HTMLElement;
		this.previewDomNode = h(ownerDocument, 'section', { className: 'ash-artifacts-frame-preview', attributes: { role: 'region', 'aria-label': localize('sessions.artifacts.preview', 'Presentation preview'), tabindex: '0' } });
		this.previewDomNode.hidden = true;
		const controls = h(ownerDocument, 'div', { className: 'ash-artifacts-preview-controls' });
		this.previous = this._register(new Button(controls, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: localize('sessions.artifacts.previousPage', 'Previous page'),
			onClick: () => this.move(-1),
		}));
		this.counterDomNode = h(ownerDocument, 'span', { attributes: { role: 'status', 'aria-live': 'polite' } });
		controls.append(this.counterDomNode);
		this.next = this._register(new Button(controls, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: localize('sessions.artifacts.nextPage', 'Next page'),
			onClick: () => this.move(1),
		}));
		this._register(new Button(controls, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: localize('sessions.artifacts.closePreview', 'Close preview'),
			onClick: () => this.showPreview(false),
		}));
		this.sceneDomNode = svg(ownerDocument, 'svg', { className: 'ash-artifacts-preview-scene' });
		this.previewDomNode.append(controls, this.sceneDomNode);
		content.append(this.previewDomNode);
		this._register(addDisposableListener(this.sceneDomNode, 'click', event => {
			if (this.steps && !event.defaultPrevented) this.move(1);
		}));
		this._register(addDisposableListener(this.previewDomNode, 'keydown', event => {
			if (event.key === 'Escape') { event.preventDefault(); this.showPreview(false); }
			else if (event.target === this.previewDomNode && (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || (this.steps && (event.key === ' ' || event.key === 'Enter')))) {
				event.preventDefault();
				this.move(event.key === 'ArrowLeft' ? -1 : 1);
			}
		}));
		this._register(document.model.onDidChange(() => this.update()));
		this.update();
	}
	public get frames(): readonly CanvasShape[] { return this.document.model.value.shapes.filter(shape => shape.kind === 'frame'); }
	public get presentationFrames() { return canvasLinkFrames(this.document.model.value.shapes); }
	private get navigableFrames(): readonly CanvasShape[] { return this.presenting ? this.presentationFrames : this.frames; }
	public get selectedFrame() {
		const frame = this.document.model.value.shapes.find(shape => shape.id === this.frameId);
		return frame?.kind === 'frame' ? frame : undefined;
	}
	public get selectedId(): string | undefined { return this.frameId; }
	public get isPresenting(): boolean { return this.presenting; }
	public focus(): void { this.previewDomNode.focus(); }
	public select(id: string): void {
		if (!this.navigableFrames.some(frame => frame.id === id)) return;
		this.setSelectedId(id);
		this.renderPreview();
	}
	public showPreview(visible: boolean): void {
		this.presenting = visible;
		this.steps = undefined;
		this.editorDomNode.inert = visible;
		this.previewDomNode.hidden = !visible;
		this.presentationChange.fire(visible);
		if (visible) { this.update(); this.previewDomNode.focus(); }
		else { this.editorDomNode.focus(); }
	}
	public setVisible(visible: boolean): void { this.previewDomNode.hidden = !visible || !this.presenting; }
	private setSelectedId(id: string | undefined): void {
		if (this.frameId === id) return;
		this.frameId = id;
		this.selectionChange.fire();
	}
	/** Presentation content can consume navigation before advancing to another page. */
	public setPreviewSteps(count: number, render: (step: number, animate: boolean) => void, backwards: boolean): void {
		this.steps = { current: backwards ? count : 0, count, render };
		render(this.steps.current, !backwards);
		this.updateNavigation();
	}
	private updateNavigation(frames = this.navigableFrames, index = frames.findIndex(frame => frame.id === this.frameId)): void {
		this.previous.enabled = index > 0 || !!this.steps?.current;
		this.next.enabled = index >= 0 && (index < frames.length - 1 || !!this.steps && this.steps.current < this.steps.count);
	}
	public move(offset: number): void {
		if (this.presenting && this.steps) {
			const next = this.steps.current + offset;
			if (next >= 0 && next <= this.steps.count) {
				this.steps.current = next;
				this.steps.render(next, offset > 0);
				this.updateNavigation();
				return;
			}
		}
		const frames = this.navigableFrames;
		const index = frames.findIndex(frame => frame.id === this.frameId);
		const frame = frames[index + offset];
		if (frame) { this.setSelectedId(frame.id); this.renderPreview(offset < 0); }
	}
	private update(): void {
		const frames = this.navigableFrames;
		if (!frames.some(frame => frame.id === this.frameId)) { this.setSelectedId(frames[0]?.id); }
		this.renderPreview();
	}
	private renderPreview(backwards = false): void {
		const frames = this.navigableFrames;
		const index = frames.findIndex(frame => frame.id === this.frameId);
		this.steps = undefined;
		this.updateNavigation(frames, index);
		this.counterDomNode.textContent = localize('sessions.artifacts.pageCount', '{0} of {1}', index + 1, frames.length);
		const frame = frames[index];
		if (!frame) { this.sceneDomNode.replaceChildren(); return; }
		if (!this.presenting) { return; }
		this.sceneDomNode.setAttribute('viewBox', `0 0 ${frame.width} ${frame.height}`);
		this.sceneDomNode.replaceChildren(renderCanvasShape({ ...frame, x: 0, y: 0, rotation: 0 }, undefined, this.document.getEmbeddedImageSources()));
		this.previewRender.fire({ frame, scene: this.sceneDomNode, backwards });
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
