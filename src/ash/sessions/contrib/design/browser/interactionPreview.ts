import { ArtifactPresentation } from '../../artifact/browser/artifactPresentation.js';
import { ArtifactPresentationToolbar } from '../../artifact/browser/artifactPresentationToolbar.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { interactionScrollRange, type InteractionScrollPositions } from '../common/interactionScroll.js';
import { canvasBounds, type CanvasPoint } from '../../canvas/common/canvasGeometry.js';
import { addDisposableListener, h, svg } from '../../../../base/browser/dom.js';
import { isReducedMotion } from '../../../../base/browser/ui/animations/animations.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type { Icon } from '../../../../base/common/icon.js';
import { frameOnCanvas, playbackStart, positionFrameControls } from './artboardPlayButton.js';
import { localize } from '../../../../nls.js';
import type { CanvasImageSource } from '../../canvas/browser/rendering/canvasMedia.js';
import { CanvasStillView, hasCanvasLinks } from '../../canvas/browser/rendering/still/canvasStillView.js';
import { renderCanvasShape } from '../../canvas/browser/rendering/svg/canvasSvgRenderer.js';
import type { ICanvasEditor } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import { canvasLinkAction, canvasLinkFrames, defaultInteractionTransition, type InteractionFrame, type CanvasInteraction, type InteractionTransition, type InteractionTrigger } from '../../canvas/common/model/canvasInteractions.js';
import { InteractionPlayback, sampleInteractionTransition, interactionTransitionDuration, transitionProgress, type InteractionEffect, type InteractionSnapshot } from '../common/interactionPlayback.js';
import { actionLabels, triggerLabels } from './interactionLabels.js';

export interface InteractionPreviewOptions {
	readonly frameId: string;
	readonly onCanvas?: boolean;
}

function hotspotLabel(shape: CanvasShape): string {
	const label = shape.kind === 'text' ? shape : shape.kind === 'frame' || shape.kind === 'group'
		? shape.children.find(child => child.kind === 'text' && child.visible !== false && child.opacity !== 0) : undefined;
	return shape.name || (label?.kind === 'text' && label.text) || localize('sessions.design.interactions.hotspot', 'Hotspot');
}

function hotspotDescription(shape: CanvasShape): string {
	return `${hotspotLabel(shape)}: ${shape.interactions!.map(item => `${triggerLabels()[item.trigger]} · ${item.actions.map(action => actionLabels()[action.action]).join(' → ')}`).join(', ')}`;
}

/** Playback input, timers and animation frames have the lifetime of one preview, never of the file. */
export class InteractionPreview extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly scene: SVGSVGElement;
	private readonly still: CanvasStillView;
	private images?: ReadonlyMap<string, CanvasImageSource>;
	private readonly status: HTMLElement;
	private readonly controls: HTMLElement;
	private readonly buttons = this._register(new DisposableStore());
	private back!: Button;
	private readonly flow: HTMLSelectElement;
	private readonly pending = this._register(new DisposableStore());
	private playback: InteractionPlayback | undefined;
	private readonly presentation: ArtifactPresentation;
	private start = '';
	private animating = false;
	private chain: Generator<InteractionEffect> | undefined;
	private failure = '';
	private delayFrame = '';
	private readonly firedDelays = new Set<string>();
	private temporary: { snapshot: InteractionSnapshot; trigger: 'hover' | 'press'; bounds: DOMRect; transition: InteractionTransition; } | undefined;
	private pointer: { id: string; sourceId: string; x: number; y: number; pointerId: number; } | undefined;
	private suppressClick = false;
	private pan: { id: string; pointerId: number; x: number; y: number; moved: boolean; } | undefined;
	constructor(private readonly context: ICanvasEditor, private readonly openExternal: (url: string) => void, @IInstantiationService private readonly instantiation: IInstantiationService) {
		super();
		const doc = context.ownerDocument;
		this.presentation = this._register(new ArtifactPresentation(doc, {
			className: 'ash-interaction-preview',
			label: localize('sessions.design.interactions.preview', 'Play preview'),
			handleEscape: () => {
				if (!this.playback?.state.overlays.length) return false;
				this.perform({ id: '', trigger: 'click', actions: [{ action: 'close', transition: defaultInteractionTransition }] });
				return true;
			},
		}));
		this.domNode = this.presentation.domNode;
		this._register(this.presentation.onDidChangeOpen(open => { if (!open) this.stopPlayback(); }));
		this.controls = h(doc, 'div', { className: 'ash-interaction-preview-controls' });
		this.flow = h(doc, 'select', { attributes: { 'aria-label': localize('sessions.design.interactions.flow', 'Flow starting point') } });
		this.status = h(doc, 'span', { attributes: { role: 'status', 'aria-live': 'polite' } });
		this.scene = svg(doc, 'svg', { className: 'ash-interaction-preview-scene' });
		this.still = this._register(new CanvasStillView(this.scene));
		this.domNode.append(this.scene);
		this._register(addDisposableListener(this.domNode, 'click', event => {
			if (event.target === this.domNode && this.domNode.classList.contains('on-canvas')) this.close();
		}));
		this._register(addDisposableListener(this.flow, 'change', () => this.restart(this.flow.value)));
		this._register(addDisposableListener(this.domNode, 'keydown', event => {
			if (event.defaultPrevented || event.key === 'Escape') return;
			if (event.target !== this.domNode && !this.scene.contains(event.target as Node)) { return; }
			const hot = this.playback?.hotspots.find(shape => shape.interactions?.some(item => item.trigger === 'key' && item.key?.toLowerCase() === event.key.toLowerCase()));
			const keyInteraction = hot?.interactions?.find(item => item.trigger === 'key' && item.key?.toLowerCase() === event.key.toLowerCase());
			if (keyInteraction && !event.repeat) { event.preventDefault(); this.perform(keyInteraction, hot?.id); return; }
			if (this.playback && !this.animating && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) {
				const id = this.scrollTarget(event.target), height = this.playback.scrollFrames.get(id)?.height ?? this.playback.activeFrame.height;
				const delta = { x: event.key === 'ArrowLeft' ? -40 : event.key === 'ArrowRight' ? 40 : 0, y: event.key === 'ArrowUp' ? -40 : event.key === 'ArrowDown' ? 40 : event.key === 'PageUp' ? -height * 0.9 : event.key === 'PageDown' ? height * 0.9 : 0 };
				const changed = event.key === 'Home' || event.key === 'End' ? this.playback.scrollEdge(id, event.key === 'End') : this.playback.scrollBy(id, delta);
				if (changed) { event.preventDefault(); event.stopPropagation(); this.finish(false); return; }
			}
			if ((event.key === 'Enter' || event.key === ' ') && !event.repeat) {
				const match = this.hotspot(event.target, 'click') ?? this.hotspot(event.target);
				if (match) { event.preventDefault(); this.activate(match.interaction, match.element); }
			}
		}));
		this._register(addDisposableListener(this.domNode, 'keyup', event => { if (this.temporary && (event.key === 'Enter' || event.key === ' ')) { this.revert(); } }));
		this._register(addDisposableListener(this.scene, 'wheel', event => {
			if (!this.playback || this.animating || event.ctrlKey) { return; }
			const id = this.scrollTarget(event.target), unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.playback.activeFrame.height : 1;
			const delta = this.designDelta((event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX) * unit, (event.shiftKey && !event.deltaX ? 0 : event.deltaY) * unit);
			if (this.playback.scrollBy(id, delta)) { event.preventDefault(); event.stopPropagation(); this.finish(false); }
		}, { passive: false }));
		this._register(addDisposableListener(this.scene, 'click', event => {
			if (this.suppressClick) { this.suppressClick = false; return; }
			const match = this.hotspot(event.target, 'click');
			if (match) { this.activate(match.interaction, match.element); return; }
			const overlay = this.playback?.state.overlays.at(-1);
			if (overlay?.settings.closeOutside && !(event.target as Element).closest(`[data-shape-id="${overlay.frame.id}"]`)) { this.perform({ id: '', trigger: 'click', actions: [{ action: 'close', transition: defaultInteractionTransition }] }); }
		}));
		this._register(addDisposableListener(this.scene, 'pointerdown', event => {
			if (event.button !== 0) { return; }
			this.suppressClick = false;
			const drag = this.hotspot(event.target, 'drag');
			if (drag) { this.pointer = { id: drag.interaction.id, sourceId: drag.element.getAttribute('data-shape-id')!, x: event.clientX, y: event.clientY, pointerId: event.pointerId }; }
			const match = this.hotspot(event.target, 'press') ?? this.hotspot(event.target, 'down');
			if (match) { event.preventDefault(); this.activate(match.interaction, match.element); }
			else if (!drag && this.playback?.scrollFrames.size && !this.animating) { this.pan = { id: this.scrollTarget(event.target), pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false }; this.scene.setPointerCapture?.(event.pointerId); }
		}));
		this._register(addDisposableListener(this.domNode, 'pointermove', event => {
			if (this.pan && event.pointerId === this.pan.pointerId) {
				const pan = this.pan, dx = pan.x - event.clientX, dy = pan.y - event.clientY;
				if (pan.moved || Math.hypot(dx, dy) > 8) { pan.moved = true; pan.x = event.clientX; pan.y = event.clientY; this.suppressClick = true; event.preventDefault(); if (this.playback?.scrollBy(pan.id, this.designDelta(dx, dy))) { this.finish(false); } }
			}
			if (this.temporary?.trigger === 'hover') {
				const rect = this.temporary.bounds;
				if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) { this.revert(); }
			}
			if (this.pointer && event.pointerId === this.pointer.pointerId && Math.hypot(event.clientX - this.pointer.x, event.clientY - this.pointer.y) > 8) {
				const interaction = this.playback?.hotspots.flatMap(shape => shape.interactions ?? []).find(item => item.id === this.pointer?.id && item.trigger === 'drag');
				const sourceId = this.pointer.sourceId; this.pointer = undefined; this.suppressClick = true; if (interaction) { this.perform(interaction, sourceId); }
			}
		}));
		this._register(addDisposableListener(doc, 'pointerup', event => {
			this.pointer = undefined;
			const panned = this.pan?.moved; this.cancelPan(); if (panned) { return; }
			if (this.temporary?.trigger === 'press') { this.suppressClick = true; this.revert(); return; }
			if (this.scene.contains(event.target as Node)) { const match = this.hotspot(event.target, 'up'); if (match) { this.perform(match.interaction, match.element.getAttribute('data-shape-id')!); } }
		}));
		this._register(addDisposableListener(doc, 'pointercancel', () => { this.pointer = undefined; this.cancelPan(); this.revert(); }));
		for (const [eventName, trigger] of [['pointerover', 'enter'], ['pointerout', 'leave']] as const) {
			this._register(addDisposableListener(this.scene, eventName, event => {
				if (this.temporary || this.animating) { return; }
				const match = this.hotspot(event.target, trigger) ?? (trigger === 'enter' ? this.hotspot(event.target, 'hover') : undefined);
				if (match && (!event.relatedTarget || !match.element.contains(event.relatedTarget as Node))) { this.activate(match.interaction, match.element); }
			}));
		}
		this._register(addDisposableListener(this.domNode, 'pointerleave', () => { if (this.temporary?.trigger === 'hover') { this.revert(); } }));
		this._register(addDisposableListener(doc.defaultView!, 'blur', () => { this.pointer = undefined; this.cancelPan(); this.revert(); }));
		this._register(context.workingCopy.model.onDidChange(() => { if (this.isOpen) { this.close(this.domNode.contains(this.context.ownerDocument.activeElement)); } }));
	}
	public get isOpen(): boolean { return this.presentation.isOpen; }
	private prepareControls(frame: InteractionFrame | undefined): void {
		this.buttons.clear();
		this.controls.replaceChildren();
		this.domNode.classList.toggle('on-canvas', !!frame);
		if (frame) {
			// Navigation changes the contents of this frame, never its place on the canvas.
			const box = frameOnCanvas(frame, this.context.viewport);
			this.scene.style.left = `${box.x}px`;
			this.scene.style.top = `${box.y}px`;
			this.scene.style.width = `${box.width}px`;
			this.scene.style.height = `${box.height}px`;
			this.scene.style.transform = `rotate(${box.rotation}deg)`;
			positionFrameControls(this.controls, canvasBounds([box]));
			this.domNode.prepend(this.controls);
		} else {
			this.scene.removeAttribute('style');
			this.controls.removeAttribute('style');
			this.controls.append(this.flow);
		}
		const button = (label: string, icon: Icon, onClick: () => void) => this.buttons.add(new Button(this.controls, {
			...defaultButtonStyles,
			iconOnly: true, size: 'small', title: label, icon,
			label, onClick,
		}));
		this.back = button(actionLabels().back, Lxicon.arrowLeft, () => this.perform({ id: '', trigger: 'click', actions: [{ action: 'back', transition: defaultInteractionTransition }] }));
		button(localize('sessions.design.interactions.restart', 'Restart flow'), Lxicon.refresh, () => this.restart(this.start));
		if (frame) {
			button(localize('sessions.design.interactions.stop', 'Stop playback'), Lxicon.stop, () => this.close());
			this.domNode.append(this.status);
		} else {
			this.controls.append(this.status);
			this.buttons.add(this.instantiation.createInstance(ArtifactPresentationToolbar, this.presentation, this.controls, []));
		}
	}

	public show(options?: InteractionPreviewOptions): void {
		if (this.isOpen && !options) { this.focus(); return; }
		const frames = canvasLinkFrames(this.context.workingCopy.model.value.shapes);
		const selected = options ? frames.find(item => item.id === options.frameId) : playbackStart(this.context, frames);
		if (!selected) return;
		if (this.isOpen) this.close(false);
		this.prepareControls(options?.onCanvas ? selected : undefined);
		this.presentation.open(this.domNode.parentElement?.children);
		this.flow.replaceChildren(...frames.filter(frame => frame.flowStart).map(frame => h(this.context.ownerDocument, 'option', { properties: { value: frame.id } }, frame.flowStart!)));
		this.restart(selected.id);
	}
	public focus(): void { this.presentation.focus(); }
	public close(restoreFocus = true): void { this.presentation.close(restoreFocus); }
	private stopPlayback(): void {
		this.still.clear();
		this.buttons.clear();
		this.cancelPan();
		this.chain = undefined;
		this.pending.clear();
		this.animating = false;
		this.temporary = undefined;
		this.pointer = undefined;
		this.playback = undefined;
		this.images = undefined;
	}
	private restart(id: string): void {
		this.cancelPan(); this.pointer = undefined;
		this.chain = undefined; this.failure = ''; this.firedDelays.clear(); this.pending.clear(); this.temporary = undefined; this.animating = false; this.start = id;
		this.playback = new InteractionPlayback(this.context.workingCopy.model.value.shapes, id, this.context.workingCopy.model.value.resources, this.context.workingCopy.model.measureText);
		if (![...this.flow.options].some(option => option.value === id)) { const frame = this.playback.state.frame; this.flow.append(h(this.context.ownerDocument, 'option', { properties: { value: id } }, frame.name || localize('sessions.design.interactions.selectedScreen', 'Selected screen'))); }
		this.flow.hidden = this.flow.options.length < 2;
		this.flow.value = id;
		this.finish();
	}
	private textLink(element: Element): CanvasInteraction | undefined {
		const href = element.getAttribute('data-canvas-text-link');
		const action = href && canvasLinkAction(href);
		if (!action || action.relative || action.destination && !this.playback?.hasLinkTarget(action.destination)) return;
		return { id: '', trigger: 'click', actions: [{ ...action, transition: defaultInteractionTransition }] };
	}
	private hotspot(target: EventTarget | null, trigger?: InteractionTrigger): { interaction: CanvasInteraction; element: Element; } | undefined {
		if (this.animating || !this.playback || !(target instanceof this.context.ownerDocument.defaultView!.Element)) { return; }
		for (let element: Element | null = target; element && element !== this.scene; element = element.parentElement) {
			if (trigger === 'click') {
				const interaction = this.textLink(element);
				if (interaction) return { interaction, element };
			}
			const shape = this.playback.hotspots.find(shape => shape.id === element!.getAttribute('data-shape-id'));
			const interaction = shape?.interactions?.find(item => trigger ? item.trigger === trigger : !['delay', 'key'].includes(item.trigger));
			if (interaction) { return { interaction, element }; }
		}
		return;
	}
	private activate(interaction: CanvasInteraction, element: Element): void {
		if (!this.playback || this.temporary) { return; }
		if (interaction.trigger === 'hover' || interaction.trigger === 'press') { this.temporary = { snapshot: this.playback.snapshot(), trigger: interaction.trigger, bounds: element.getBoundingClientRect(), transition: interaction.actions[0].transition }; }
		this.perform(interaction, element.getAttribute('data-shape-id')!);
	}
	private revert(): void {
		if (!this.temporary || !this.playback) { return; }
		const from = this.playback.scene, scrollFrom = this.playback.snapshot().scroll; const { snapshot, transition } = this.temporary;
		this.chain = undefined; this.temporary = undefined; this.playback.restore(snapshot); this.animate(from, transition, () => this.finish(), transition.type === 'scroll' ? { from: scrollFrom, to: snapshot.scroll } : undefined);
	}
	private perform(interaction: CanvasInteraction, sourceId?: string): void {
		if (!this.playback || this.animating || this.chain) { return; }
		this.pending.clear(); this.failure = '';
		this.chain = this.playback.run(interaction, sourceId);
		this.advance();
	}
	private advance(): void {
		while (this.chain && this.playback) {
			const next = this.chain.next();
			if (next.done) { this.chain = undefined; this.finish(); return; }
			const effect = next.value;
			if (effect.failed) { this.failure = localize('sessions.design.interactions.actionFailed', 'An action could not run. Check its variable references and expression values.'); continue; }
			if (effect.url) { this.openExternal(effect.url); continue; }
			if (effect.transition.type !== 'instant' && !isReducedMotion(this.domNode)) { this.animate(effect.from, effect.transition, () => this.advance(), effect.scroll); return; }
		}
	}
	private animate(from: InteractionFrame, transition: InteractionTransition, complete: () => void = () => this.finish(), scroll?: InteractionEffect['scroll']): void {
		this.pending.clear();
		const window = this.context.ownerDocument.defaultView!;
		if (transition.type === 'instant' || isReducedMotion(this.domNode)) { complete(); return; }
		this.animating = true;
		// Move focus before the transition removes the hotspot that received the click.
		if (this.scene.contains(this.context.ownerDocument.activeElement)) this.focus();
		this.still.clear();
		const to = this.playback!.scene;
		const start = window.performance.now();
		const duration = interactionTransitionDuration(transition);
		let frame = 0;
		this.pending.add(toDisposable(() => window.cancelAnimationFrame(frame)));
		const tick = (now: number): void => {
			const progress = Math.min(1, (now - start) / duration);
			this.scene.setAttribute('viewBox', `0 0 ${from.width + (to.width - from.width) * progress} ${from.height + (to.height - from.height) * progress}`);
			const t = scroll ? transitionProgress(transition, progress) : 0;
			const offsets: InteractionScrollPositions = scroll ? Object.fromEntries([...new Set([...Object.keys(scroll.from), ...Object.keys(scroll.to)])].map(id => { const a = scroll.from[id] ?? { x: 0, y: 0 }, b = scroll.to[id] ?? { x: 0, y: 0 }; return [id, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }]; })) : {};
			const layers = scroll ? [{ shape: this.playback!.sceneAtScroll(offsets), x: 0, y: 0, opacity: 1 }] : sampleInteractionTransition(from, to, transition, progress);
			this.scene.replaceChildren(...layers.map(layer => {
				const group = svg(this.context.ownerDocument, 'g', { attributes: { transform: `translate(${layer.x} ${layer.y})`, opacity: `${layer.opacity}`, 'aria-hidden': 'true' } }); group.append(this.renderShape(layer.shape)); return group;
			}));
			if (progress < 1) { frame = window.requestAnimationFrame(tick); } else { this.animating = false; complete(); }
		};
		frame = window.requestAnimationFrame(tick);
	}
	private cancelPan(): void { const pointer = this.pan?.pointerId; this.pan = undefined; if (pointer !== undefined && this.scene.hasPointerCapture?.(pointer)) { this.scene.releasePointerCapture(pointer); } }
	private scrollTarget(target: EventTarget | null): string {
		if (target instanceof this.context.ownerDocument.defaultView!.Element) { for (let element: Element | null = target; element && element !== this.scene; element = element.parentElement) { const id = element.getAttribute('data-shape-id'); if (id && this.playback?.scrollFrames.has(id)) { return id; } } }
		return this.playback?.activeFrame.id ?? '';
	}
	private designDelta(x: number, y: number): CanvasPoint {
		const element = this.scene.querySelector<SVGGraphicsElement>(`[data-shape-id="${this.playback?.activeFrame.id}"]`), matrix = element?.getScreenCTM?.()?.inverse();
		return matrix ? { x: matrix.a * x + matrix.c * y, y: matrix.b * x + matrix.d * y } : { x, y };
	}
	private renderShape(shape: CanvasShape): SVGGraphicsElement {
		const element = renderCanvasShape(shape, undefined, this.images ??= this.context.workingCopy.getEmbeddedImageSources());
		for (const guide of element.querySelectorAll('[data-layout-guide]')) { guide.remove(); }
		return element;
	}
	private finish(schedule = true): void {
		if (schedule) { this.pending.clear(); } this.animating = false;
		const playback = this.playback;
		if (!playback) { return; }
		const focused = this.context.ownerDocument.activeElement;
		const hadFocus = this.scene.contains(focused), focusId = hadFocus ? focused?.getAttribute('data-shape-id') : undefined;
		const scene = playback.scene;
		if (playback.scrollRegions.length || hasCanvasLinks([scene])) {
			this.still.clear();
			this.scene.setAttribute('viewBox', `0 0 ${scene.width} ${scene.height}`);
			this.scene.append(this.renderShape(scene));
		} else {
			this.still.showFrame(scene, this.context.imageSources);
		}
		const active = playback.activeFrame;
		this.scene.dataset.screenId = active.id;
		if (focused === this.back.element && !playback.canBack) this.focus();
		this.back.enabled = playback.canBack;
		this.status.textContent = active.name || localize('sessions.design.interactions.screenNumber', 'Screen {0}', playback.screenNumber);
		this.status.classList.toggle('ash-interaction-error', !!this.failure);
		if (this.failure) { this.status.textContent += ' — ' + this.failure; }
		if (this.delayFrame !== active.id) { this.delayFrame = active.id; this.firedDelays.clear(); }
		const { scrollRegions, hotspots } = playback;
		const elements = scrollRegions.length + hotspots.length > 1
			? new Map(Array.from(this.scene.querySelectorAll<SVGGraphicsElement>('[data-shape-id]'), element => [element.dataset.shapeId, element]))
			: undefined;
		const lookup = (id: string) => elements ? elements.get(id) : this.scene.querySelector<SVGGraphicsElement>(`[data-shape-id="${id}"]`);
		for (const frame of scrollRegions) {
			const element = lookup(frame.id);
			if (!element) { continue; }
			const offset = playback.scrollOffset(frame.id), range = interactionScrollRange(frame);
			element.dataset.scrollX = `${offset.x}`; element.dataset.scrollY = `${offset.y}`;
			element.setAttribute('tabindex', '0'); element.setAttribute('role', 'region');
			element.setAttribute('aria-label', localize('sessions.design.interactions.scrollRegion', '{0}. Scroll position {1} of {2} horizontally, {3} of {4} vertically. Use arrow keys, Page Up, Page Down, Home or End.', frame.name || localize('sessions.design.interactions.scrollableFrame', 'Scrollable frame'), Math.round(offset.x), Math.round(range.x), Math.round(offset.y), Math.round(range.y)));
		}
		for (const span of this.scene.querySelectorAll('[data-canvas-text-link]')) {
			if (!this.textLink(span)) continue;
			span.setAttribute('role', 'link');
			span.setAttribute('tabindex', '0');
			span.classList.add('ash-interaction-hotspot');
		}
		for (const shape of hotspots) {
			const element = lookup(shape.id);
			if (!element || !shape.interactions?.some(item => !['delay', 'key'].includes(item.trigger))) { continue; }
			element.setAttribute('tabindex', '0'); element.setAttribute('role', 'button'); element.setAttribute('aria-label', hotspotDescription(shape)); element.classList.add('ash-interaction-hotspot');
		}
		for (const shape of schedule ? playback.delayHotspots : []) {
			for (const interaction of shape.interactions ?? []) {
				const delayKey = `${shape.id}:${interaction.id}`;
				if (interaction.trigger !== 'delay' || this.firedDelays.has(delayKey)) { continue; }
				const window = this.context.ownerDocument.defaultView!;
				const timer = window.setTimeout(() => { this.firedDelays.add(delayKey); this.perform(interaction, shape.id); }, interaction.delay);
				this.pending.add(toDisposable(() => window.clearTimeout(timer)));
			}
		}
		if (hadFocus) { const target = focusId ? this.scene.querySelector<SVGGraphicsElement>(`[data-shape-id="${focusId}"][tabindex="0"]`) : undefined; if (target) { target.focus(); } else { this.focus(); } }
	}
	public getAccessibleContent(): string {
		const playback = this.playback;
		if (!playback) return '';
		const regions = playback.scrollRegions.map(frame => {
			const { x, y } = playback.scrollOffset(frame.id);
			return localize('sessions.design.interactions.scrollSummary', '{0}: scroll position {1}, {2}.', frame.name || localize('sessions.design.interactions.scrollableFrame', 'Scrollable frame'), Math.round(x), Math.round(y));
		});
		return [localize('sessions.design.interactions.currentScreen', 'Current screen: {0}', this.status.textContent ?? ''), ...regions, ...playback.hotspots.map(hotspotDescription)].join('\n');
	}
	protected override disposeCore(): void { this.close(false); super.disposeCore(); }
}
