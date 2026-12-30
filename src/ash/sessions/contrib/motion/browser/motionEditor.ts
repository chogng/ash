import './motionEditor.css';
import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { ProgressBar } from '../../../../base/browser/ui/progressbar/progressbar.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import type { Icon } from '../../../../base/common/icon.js';
import { MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { ArtifactCommentPin } from '../../artifact/browser/artifactCommentPin.js';
import { defaultButtonStyles, defaultProgressBarStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { EditorFooterControl } from '../../../../workbench/browser/parts/editor/editorFooterControl.js';
import { appendArtifactToChatDraft } from '../../artifact/browser/artifactConversationActions.js';
import { ArtifactContextMenu } from '../../artifact/browser/artifactContextMenu.js';
import type { ICanvasEditor } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { CanvasMediaPreview, type CanvasImageSource } from '../../canvasEditor/browser/rendering/canvasMedia.js';
import { getCanvasRenderBounds } from '../../canvasEditor/browser/rendering/canvasSvgRenderer.js';
import { CanvasEditorMode } from '../../canvasEditor/common/canvasKinds.js';
import { type CanvasShape, minSceneDuration, shapeCommentThread } from '../../canvasEditor/common/model/canvasDocument.js';
import { flattenCanvasShapes } from '../../canvasEditor/common/model/canvasShapes.js';
import { isMotionFrame, motionFps, MotionTimeline, motionVideos, scenePreviewProgress, visibleMotionLayers, type MotionFrame, type MotionShot } from '../common/motion.js';
import { MotionCommands, sceneLabel } from '../common/motionCommands.js';
import { DesignMotionWidget } from './designMotionWidget.js';
import { motionExportActions } from './motionExport.js';
import { MotionInspector } from './motionInspector.js';
import { MotionPlaybackToolbar, motionClock } from './motionPlaybackToolbar.js';
import { MotionRenderer } from './motionRenderer.js';
import { MotionStrip, sceneLength } from './motionStrip.js';
import { MotionStarter } from './motionStarter.js';
import { hasMotionDraft } from './motionDraft.js';
import { createMotionTemplate } from '../common/motionTemplates.js';

/** The canvas keeps its editing tools. This mode owns the finite playback clock and an inspector per pane. */
export class MotionEditor extends DesignMotionWidget {
	readonly overlay: HTMLElement;
	private readonly stage: HTMLElement;
	private commentPin?: ArtifactCommentPin;
	private readonly stageContent: HTMLElement;
	private readonly panel: MotionInspector;
	private readonly filmstrip: MotionStrip;
	private readonly starter = this._register(new MutableDisposable<MotionStarter>());
	private readonly media = this._register(new CanvasMediaPreview());
	private readonly renderer = this._register(new MutableDisposable<MotionRenderer>());
	private readonly contextMenu: ArtifactContextMenu;
	private readonly edits: MotionCommands;
	private readonly playback: MotionPlaybackToolbar;
	private readonly back: Button;
	private readonly preview: HTMLElement;
	private images: ReadonlyMap<string, CanvasImageSource> = new Map();
	private film = new MotionTimeline([]);
	private cursor = 0;
	private active = false;
	private editing = false;
	private playing: number | undefined;
	private lastShot: MotionShot | undefined;
	private previewTime: number | undefined;
	private viewGeneration = 0;

	constructor(context: ICanvasEditor, @IInstantiationService private readonly services: IInstantiationService) {
		const { ownerDocument: owner, workingCopy, commands } = context;
		super(context);
		this.edits = new MotionCommands(workingCopy.model, commands);
		this.contextMenu = this._register(services.createInstance(ArtifactContextMenu, { getActionsContext: () => this }));
		this.overlay = h(owner, 'section', {
			className: 'ash-motion-editor', attributes: {
				'aria-label': localize('sessions.motion.editor', 'Motion editor'), tabindex: '-1',
			}
		});
		this.overlay.hidden = true;
		const main = h(owner, 'div', { className: 'ash-motion-main' });
		this.stageContent = h(owner, 'div', { className: 'ash-motion-picture' });
		this.stage = h(owner, 'div', {
			className: 'ash-motion-stage', attributes: {
				role: 'group', tabindex: '0', 'aria-label': localize('sessions.motion.preview', 'Motion preview'),
				'aria-description': localize('sessions.motion.help', 'Space plays or pauses. Left and Right step one frame. Shift with Left or Right changes scene. Home restarts. Escape closes settings or presentation.'),
			}
		}, this.stageContent);
		this.preview = h(owner, 'span', { className: 'ash-motion-hover-time' });
		this.preview.hidden = true;
		this.stage.append(this.preview);
		this._register(addDisposableListener(this.stage, 'click', event => {
			if ((event.target as Element).closest('.ash-motion-starter, .ash-motion-comment-pin')) return;
			this.stage.focus();
			this.togglePlay();
		}));
		this.playback = this._register(services.createInstance(MotionPlaybackToolbar, owner, {
			togglePlay: () => this.togglePlay(),
			restart: () => {
				const resume = this.playing !== undefined;
				this.seek(0);
				if (resume) this.togglePlay();
			},
			updateVolume: () => this.paint(),
			present: () => this.setPresenting(!this.presenting),
			tweaks: () => this.togglePanel(),
			comment: (anchor: HTMLElement) => {
				this.pause();
				if (this.current) context.comments.open(this.current.frame.id, anchor);
			},
			chat: () => this.chat(),
			addActions: () => this.addActions(),
			exportActions: () => this.exportActions(),
		}));
		this.panel = this._register(new MotionInspector(context, services, this.edits, {
			close: () => { this.togglePanel(); this.playback.focusTweaks(); },
			navigate: delta => this.navigate(delta),
			addText: () => this.addText(),
			pause: () => this.pause(),
		}));
		const progressLabel = h(owner, 'span', { attributes: { role: 'status' } });
		const output = h(owner, 'div', { className: 'ash-motion-export', properties: { hidden: true } }, progressLabel);
		const progress = this._register(new ProgressBar(output, defaultProgressBarStyles));
		progress.element.setAttribute('aria-label', localize('sessions.motion.export', 'Export motion'));
		this._register(new Button(output, {
			...defaultButtonStyles, presentation: 'secondary', size: 'small', label: localize('sessions.motion.cancel', 'Cancel export'),
			onClick: () => workingCopy.cancelExport(),
		}));
		this._register(workingCopy.onDidChangeExportProgress(value => {
			output.hidden = value === undefined;
			progress.value = value;
			progressLabel.textContent = value === undefined ? '' : localize('sessions.motion.exporting', 'Exporting {0}%', Math.round(value * 100));
		}));
		main.append(this.stage);
		const footer = this._register(new EditorFooterControl(main, output, this.playback.element));
		this.filmstrip = this._register(new MotionStrip(footer.domNode, {
			seek: time => this.seek(time),
			preview: time => this.hover(time),
			menu: (shot, anchor) => this.sceneMenu(shot, anchor),
			resize: (frame, duration) => { if (this.canEdit(frame)) { this.pause(); this.edits.retime(frame, duration); } },
			move: (frame, target, side) => { if (this.canEdit(frame)) { this.pause(); this.edits.move(frame, target, side); } },
		}));
		this.overlay.append(main, this.panel.element);
		this.back = this._register(new Button(this.domNode, {
			...defaultButtonStyles, presentation: 'secondary', size: 'small', icon: Lxicon.motionLarge,
			label: localize('sessions.motion.return', 'Back to film'), onClick: () => this.returnToFilm(),
		}));
		this.domNode.prepend(this.back.element);
		this._register(addDisposableListener(this.overlay, 'keydown', event => this.keyDown(event)));
		this._register(addDisposableListener(owner, 'fullscreenchange', () => {
			if (this.presenting && !owner.fullscreenElement) this.setPresenting(false);
		}));
		this._register(addDisposableListener(owner, 'visibilitychange', () => { if (owner.hidden) this.pause(); }));
		this._register(workingCopy.model.onDidChange(kind => this.readDocument(kind === 'replace')));
		this._register(workingCopy.onDidChange(event => { if (!event.autoSave) this.updateControls(); }));
		this._register(toDisposable(() => {
			this.cancelAnimation();
			context.domNode.classList.remove('ash-motion-showing');
		}));
		this.readDocument(true);
	}

	private get current(): MotionShot | undefined { return this.film.at(this.cursor)?.shot; }
	private get legacy(): boolean {
		const { shapes } = this.context.workingCopy.model.value;
		return shapes.length > 0 && !shapes.some(isMotionFrame);
	}

	get presentedFrame() {
		if (!this.active || this.editing) return undefined;
		return {
			id: this.current?.frame.id,
			surface: this.stage,
			reviewArea: this.renderer.value?.element,
			pause: () => this.pause(),
			insertionPoint: (event?: DragEvent) => {
				const frame = this.current?.frame;
				if (!frame || frame.locked || frame.instance || frame.component?.kind === 'set' || !this.canEdit(frame)) return undefined;
				if (!event) return { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
				const matrix = this.renderer.value?.element.querySelector<SVGSVGElement>('svg[data-shape-id]')?.getScreenCTM();
				if (!matrix || this.previewTime !== undefined || !this.stage.contains(event.target as Node)) return undefined;
				const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
				if (point.x >= 0 && point.y >= 0 && point.x <= frame.width && point.y <= frame.height) {
					return { x: frame.x + point.x, y: frame.y + point.y };
				}
				return undefined;
			},
			reveal: (id: string) => {
				const shot = this.film.shots.find(item => flattenCanvasShapes([item.frame]).some(shape => shape.id === id));
				if (!shot) return undefined;
				this.seek(shot.start);
				return this.playback.commentAnchor;
			},
		};
	}

	override setActive(active: boolean): void {
		this.active = active;
		this.viewGeneration++;
		if (!active) {
			this.pause();
			this.contextMenu.hide();
			this.playback.hideDropdown();
			this.filmstrip.cancel();
			this.renderer.clear();
			this.lastShot = undefined;
			this.stageContent.replaceChildren();
			this.setPresenting(false);
			this.starter.clear();
		}
		this.syncMode();
	}

	private syncMode(): void {
		const showing = this.active && !this.editing;
		this.context.domNode.classList.toggle('ash-motion-showing', showing);
		this.overlay.hidden = !showing;
		this.back.label = this.legacy ? localize('sessions.motion.convert', 'Make a film from this canvas') : localize('sessions.motion.return', 'Back to film');
		super.setActive(this.active && this.editing);
		if (showing) this.renderFilm();
	}

	private readDocument(replace: boolean): void {
		const { shapes } = this.context.workingCopy.model.value;
		const wasLegacy = !this.film.shots.length && this.editing;
		const previous = replace ? undefined : this.film.at(this.cursor);
		this.pause();
		this.film = new MotionTimeline(shapes);
		this.stageContent.style.setProperty('--ash-motion-aspect-ratio', String(this.film.width / this.film.height));
		this.cursor = this.film.restore(previous);
		this.previewTime = undefined;
		if (replace || this.legacy || wasLegacy || !shapes.length) this.editing = this.legacy;
		if (this.active) this.syncMode();
	}

	private renderFilm(): void {
		const { workingCopy, ownerDocument } = this.context;
		const snapshot = workingCopy.model.value;
		this.images = this.media.getSources(snapshot, version => workingCopy.readMedia(version));
		this.filmstrip.update(this.film, this.images);
		this.playback.duration = this.film.duration;
		this.lastShot = undefined;
		this.renderer.clear();
		this.stageContent.replaceChildren();
		if (this.commentPin) this.commentPin.hidden = true;
		this.overlay.classList.toggle('empty', !this.film.duration);
		if (!this.film.duration) {
			this.panel.hide();
			this.playback.position = 0;
			if (!this.starter.value && !workingCopy.isRestoring && !hasMotionDraft(workingCopy)) {
				const starter = this.starter.value = new MotionStarter(ownerDocument, this.services, {
					create: brief => {
						if (!this.canEdit() || this.film.duration) return;
						const frames = createMotionTemplate(brief);
						workingCopy.model.applyEdit([...workingCopy.model.value.shapes, ...frames]);
					},
				});
				this.stage.append(starter.element);
			}
		} else {
			this.starter.clear();
			this.paint();
		}
		this.updateControls();
	}

	private updateControls(): void {
		if (!this.active || this.editing) return;
		const busy = this.context.workingCopy.isBusy;
		this.filmstrip.element.inert = busy;
		this.stage.inert = busy;
		this.playback.tweaksVisible = !this.panel.element.hidden;
		this.panel.element.inert = busy;
		const hasVideo = this.film.shots.some(shot => motionVideos(shot.frame, this.context.workingCopy.model.value.assets).length > 0);
		this.playback.update(busy, this.film.duration > 0, hasVideo);
		if (busy) this.pause();
	}

	private paint(): void {
		const pos = this.film.at(this.previewTime ?? this.cursor);
		if (!pos || !this.active || this.editing) return;
		const { shot, sourceTime } = pos;
		if (this.renderer.value?.frame !== shot.frame) {
			const renderer = this.renderer.value = new MotionRenderer(this.context.ownerDocument, shot.frame, this.film, this.images);
			if (this.previewTime === undefined) renderer.attachVideos(this.context.workingCopy, 'preview');
			this.stageContent.replaceChildren(renderer.element);
		}
		this.renderer.value.sample(sourceTime);
		this.renderer.value.syncVideos(sourceTime, this.playing !== undefined, this.playback.volume);
		this.preview.hidden = this.previewTime === undefined;
		if (this.previewTime !== undefined) {
			this.preview.textContent = motionClock(this.previewTime);
			return;
		}
		if (this.lastShot !== shot) {
			this.lastShot = shot;
			const thread = shapeCommentThread(shot.frame);
			if (thread && !thread.resolved) {
				if (!this.commentPin) {
					this.commentPin = this._register(this.context.comments.view.createPin(this.stage, anchor => {
						this.pause();
						if (this.current) this.context.comments.open(this.current.frame.id, anchor);
					}));
					this.commentPin.element.classList.add('ash-motion-comment-pin');
				}
				this.commentPin.update(shot.frame.id, localize('sessions.motion.comment', 'Comment on scene'), thread);
				this.commentPin.hidden = false;
			} else if (this.commentPin) this.commentPin.hidden = true;
			this.stage.setAttribute('aria-label', localize('sessions.motion.stageLabel', 'Preview, {0}', shot.frame.name || sceneLabel(shot.index)));
			this.panel.update(shot, this.film);
		}
		this.filmstrip.position(pos, true);
		this.playback.position = this.cursor;
	}

	private hover(time: number | undefined): void {
		if (this.playing !== undefined || time === this.previewTime || this.context.workingCopy.isBusy || !this.active) return;
		if (time === undefined && this.previewTime !== undefined) this.renderer.clear();
		this.previewTime = time;
		this.paint();
	}

	private togglePlay(): void {
		if (!this.playback.canPlay || this.editing || !this.active) return;
		if (this.playing !== undefined) { this.pause(); return; }
		this.hover(undefined);
		if (this.cursor >= this.film.duration) this.cursor = 0;
		const win = getWindow(this.overlay);
		const start = win.performance.now() - this.cursor;
		const tick = (now: number) => {
			if (!this.active || this.isDisposed || !this.overlay.checkVisibility()) { this.pause(); return; }
			const elapsed = Math.max(0, now - start);
			this.cursor = this.playback.looping ? elapsed % this.film.duration : Math.min(this.film.duration, elapsed);
			this.paint();
			if (this.cursor >= this.film.duration) { this.pause(); return; }
			this.playing = win.requestAnimationFrame(tick);
		};
		this.playback.playing = true;
		this.playing = win.requestAnimationFrame(tick);
		this.paint();
	}

	private cancelAnimation(): void {
		if (this.playing !== undefined) getWindow(this.overlay).cancelAnimationFrame(this.playing);
		this.playing = undefined;
	}

	private pause(): void {
		if (this.playing === undefined) return;
		this.cancelAnimation();
		this.playback.playing = false;
		this.paint();
	}

	private seek(time: number): void {
		this.pause();
		this.hover(undefined);
		this.cursor = Math.max(0, Math.min(time, this.film.duration));
		this.paint();
	}

	private navigate(delta: number): void {
		const target = this.film.shots[(this.current?.index ?? 0) + delta];
		if (target) this.seek(target.start + (this.panel.element.hidden ? 0 : target.frame.scene.duration * scenePreviewProgress));
	}

	private selectFrame(id: string | undefined): void {
		const target = this.film.shots.find(shot => shot.frame.id === id);
		if (target) this.seek(target.start);
	}

	private get presenting(): boolean { return this.overlay.classList.contains('presenting'); }
	private setPresenting(value: boolean): void {
		if (value === this.presenting) return;
		this.overlay.classList.toggle('presenting', value);
		this.playback.setPresenting(value);
		if (value) {
			this.panel.hide();
			this.playback.tweaksVisible = false;
			this.stage.focus();
			if (this.playing === undefined) this.togglePlay();
			if (this.overlay.requestFullscreen) void this.overlay.requestFullscreen().catch(() => { /* The in-pane presentation is still usable. */ });
		} else {
			if (this.context.ownerDocument.fullscreenElement === this.overlay) void this.context.ownerDocument.exitFullscreen();
			this.pause();
		}
	}

	private togglePanel(field?: string): void {
		this.pause();
		const shot = this.current;
		if (!shot) return;
		if (field || this.panel.element.hidden) {
			this.panel.showTab('tweaks');
			this.panel.update(shot, this.film);
			if (field) this.panel.focusField(field);
		} else {
			this.panel.hide();
		}
		this.playback.tweaksVisible = !this.panel.element.hidden;
	}

	private canEdit(frame?: MotionFrame): boolean {
		const { workingCopy } = this.context;
		return !this.isDisposed && this.active && !workingCopy.isDisposed && !workingCopy.isBusy
			&& (!frame || !frame.locked && workingCopy.model.value.shapes.includes(frame));
	}

	private addText(): void {
		const frame = this.current?.frame;
		if (!frame || !this.canEdit(frame)) return;
		this.togglePanel(this.edits.addText(frame));
	}

	private addShot(): void {
		if (!this.canEdit()) return;
		const id = this.edits.add(this.current?.frame, { width: this.film.width, height: this.film.height });
		this.selectFrame(id);
		this.togglePanel('name');
	}

	private describeShot(shot: MotionShot): string {
		const time = this.current === shot ? this.cursor : shot.start;
		return localize('sessions.motion.draft', 'Scene {0} “{1}” at {2} ({3})', shot.index + 1, shot.frame.name || sceneLabel(shot.index), motionClock(time), sceneLength(shot.frame.scene.duration));
	}

	describeSelection(selected: readonly CanvasShape[]): string | undefined {
		if (!selected.length) return this.current && this.describeShot(this.current);
		const ids = new Set(selected.map(shape => shape.id));
		return this.film.shots.filter(shot => flattenCanvasShapes([shot.frame]).some(shape => ids.has(shape.id)))
			.map(shot => this.describeShot(shot)).join('\n');
	}

	private chat(): void {
		this.pause();
		const shot = this.current;
		if (!shot) return;
		const generation = this.viewGeneration;
		const text = this.describeShot(shot);
		const copy = this.context.workingCopy;
		const current = () => !this.isDisposed && this.active && this.current === shot && this.viewGeneration === generation;
		void this.services.invokeFunction(appendArtifactToChatDraft, text + '\n', current, {
			kind: 'motion', documentId: copy.model.value.documentId, resource: copy.resource,
		}).catch(onUnexpectedError);
	}

	private keyDown(event: KeyboardEvent): void {
		if (event.defaultPrevented || !this.active) return;
		if (event.key === 'Escape') {
			if (this.presenting) this.setPresenting(false);
			else if (!this.panel.element.hidden) { this.panel.hide(); this.playback.tweaksVisible = false; this.playback.focusTweaks(); }
			else if (this.playing !== undefined) this.pause();
			else return;
		} else {
			const element = event.target as HTMLElement;
			if (element.closest('input, textarea, select, [contenteditable], .ash-motion-starter') || event.altKey) return;
			if (event.metaKey || event.ctrlKey || element.closest('button')) return;
			if (event.key === ' ') this.togglePlay();
			else if (event.key === 'Home') this.seek(0);
			else if (event.key === 'End') this.seek(this.film.duration);
			else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
				const delta = event.key === 'ArrowLeft' ? -1 : 1;
				if (event.shiftKey) this.navigate(delta);
				else this.seek(this.cursor + delta * 1000 / motionFps);
			} else return;
		}
		event.stopPropagation();
		event.preventDefault();
	}

	/** Keep the selected artwork layer when entering the keyframe editor from the canvas. */
	editSelectedKeyframes(): void {
		this.editing = true;
		this.context.setMode(CanvasEditorMode.Motion);
		this.context.focus();
	}

	private editArtwork(frame: MotionFrame, keyframes: boolean): void {
		this.pause();
		this.hover(undefined);
		this.panel.hide();
		if (keyframes) {
			this.editing = true;
			this.renderer.clear();
			this.syncMode();
		} else {
			this.context.setMode(CanvasEditorMode.Design);
		}
		this.context.revealShape(frame.id);
		if (keyframes) this.context.selectShape(flattenCanvasShapes(frame.children).find(shape => shape.motion)?.id ?? frame.children[0]?.id ?? frame.id);
		this.context.focus();
	}

	private returnToFilm(): void {
		if (!this.canEdit()) return;
		if (this.legacy) {
			const { shapes } = this.context.workingCopy.model.value;
			this.edits.convert(getCanvasRenderBounds(shapes.flatMap(shape => [shape, ...(shape.motion?.keyframes.map(key => ({ ...shape, ...key })) ?? [])])));
		}
		this.editing = false;
		this.syncMode();
		this.focus();
	}

	focus(): boolean {
		if (this.overlay.hidden) return false;
		this.stage.focus({ preventScroll: true });
		return true;
	}

	getAccessibleContent(): string | undefined {
		if (!this.active || this.editing) return undefined;
		return this.film.shots.map(shot => [
			shot.frame.name || sceneLabel(shot.index), sceneLength(shot.frame.scene.duration),
			...visibleMotionLayers(shot.frame.children).filter(child => child.kind === 'text').map(child => child.text),
			shot.frame.scene.caption,
		].filter(Boolean).join(' · ')).join('\n');
	}

	private action(id: string, label: string, run: () => unknown, enabled = true, icon?: Icon): IAction {
		const revision = this.context.workingCopy.model.version;
		const generation = this.viewGeneration;
		return {
			id: 'sessions.motion.' + id, label, tooltip: '', icon, enabled,
			run: () => {
				if (enabled && this.canEdit() && revision === this.context.workingCopy.model.version && generation === this.viewGeneration) return run();
				return undefined;
			},
		};
	}

	private showMenu(anchor: HTMLElement, actions: readonly IAction[]): void {
		this.pause();
		this.hover(undefined);
		this.contextMenu.show({ anchor, actions, restoreFocus: () => anchor.focus() });
	}

	private sceneMenu(shot: MotionShot, anchor: HTMLElement): void {
		if (this.current !== shot) this.seek(shot.start);
		const { frame, index } = shot;
		const cut = Math.round(this.cursor - shot.start);
		const canSplit = cut >= minSceneDuration && cut <= frame.scene.duration - minSceneDuration;
		const previous = this.film.shots[index - 1];
		const next = this.film.shots[index + 1];
		const editable = !frame.locked;
		const { model } = this.context.workingCopy;
		this.showMenu(anchor, [
			this.action('rename', localize('sessions.motion.rename', 'Rename scene'), () => this.togglePanel('name'), editable, Lxicon.edit),
			this.action('length', localize('sessions.motion.changeLength', 'Change length'), () => this.togglePanel('length'), editable, Lxicon.clockface),
			this.action('caption', localize('sessions.motion.caption', 'Caption'), () => this.togglePanel('caption'), editable),
			this.action('split', localize('sessions.motion.split', 'Split at playhead'), () => this.selectFrame(this.edits.copy(frame, cut)), editable && !frame.component && canSplit),
			this.action('duplicate', localize('sessions.motion.duplicate', 'Duplicate scene'), () => this.selectFrame(this.edits.copy(frame)), editable && !frame.component, Lxicon.copy),
			this.action('earlier', localize('sessions.motion.earlier', 'Move earlier'), () => this.edits.move(frame, previous.frame, 'before'), editable && !!previous, Lxicon.arrowLeft),
			this.action('later', localize('sessions.motion.later', 'Move later'), () => this.edits.move(frame, next.frame, 'after'), editable && !!next, Lxicon.arrowRight),
			new Separator(),
			this.action('canvas', localize('sessions.motion.artwork', 'Edit on canvas'), () => this.editArtwork(frame, false), true, Lxicon.layout),
			this.action('keyframes', localize('sessions.motion.keyframes', 'Edit keyframes'), () => this.editArtwork(frame, true), true, Lxicon.motionLarge),
			this.action('comment', localize('sessions.motion.comment', 'Comment on scene'), () => this.context.comments.open(frame.id, anchor), true, Lxicon.comment),
			this.action('chat', localize('sessions.motion.chat', 'Chat'), () => this.chat(), true, Lxicon.chat),
			new SubmenuAction('sessions.motion.exportScene', localize('sessions.motion.exportScene', 'Export scene'), this.exports(frame), Lxicon.download),
			new Separator(),
			this.action('undo', localize('sessions.motion.undo', 'Undo'), () => model.undo(), model.canUndo),
			this.action('redo', localize('sessions.motion.redo', 'Redo'), () => model.redo(), model.canRedo),
			this.action('delete', localize('sessions.motion.delete', 'Delete scene'), () => this.context.commands.removeShapes(new Set([frame.id])), editable, Lxicon.trash),
		]);
	}

	private addActions(): readonly IAction[] {
		this.pause();
		this.hover(undefined);
		const frame = this.current?.frame;
		const editable = !!frame && !frame.locked;
		const { model } = this.context.workingCopy;
		const actions = [this.action('addScene', localize('sessions.motion.addScene', 'Add scene'), () => this.addShot(), true, Lxicon.add)];
		if (frame) actions.push(
			this.action('text', localize('sessions.motion.addText', 'Add text'), () => this.addText(), editable, Lxicon.text),
			this.action('photo', localize('sessions.motion.photo', 'Insert image'), () => this.insertMedia(frame, 'image'), editable, Lxicon.image),
			this.action('video', localize('sessions.motion.video', 'Insert video'), () => this.insertMedia(frame, 'video'), editable, Lxicon.play),
			new Separator(),
			this.action('canvas', localize('sessions.motion.artwork', 'Edit on canvas'), () => this.editArtwork(frame, false), true, Lxicon.layout),
			this.action('keyframes', localize('sessions.motion.keyframes', 'Edit keyframes'), () => this.editArtwork(frame, true), true, Lxicon.motionLarge),
		);
		actions.push(new Separator(), this.action('undo', localize('sessions.motion.undo', 'Undo'), () => model.undo(), model.canUndo),
			this.action('redo', localize('sessions.motion.redo', 'Redo'), () => model.redo(), model.canRedo));
		return actions;
	}

	private async insertMedia(frame: MotionFrame, kind: 'image' | 'video'): Promise<void> {
		const generation = this.viewGeneration;
		const isCurrent = () => !this.isDisposed && this.active && this.viewGeneration === generation && this.current?.frame === frame;
		await this.context.workingCopy.importMedia({
			frameId: frame.id, x: frame.x + frame.width / 2, y: frame.y + frame.height / 2, fitEmptyScene: true, isCurrent,
		}, kind);
	}

	private exports(frame?: MotionFrame): readonly IAction[] {
		const generation = this.viewGeneration;
		const snapshot = this.context.workingCopy.model.value;
		const valid = () => !this.isDisposed && this.active && generation === this.viewGeneration && snapshot === this.context.workingCopy.model.value;
		return motionExportActions(this.context.workingCopy, { frameId: frame?.id, time: this.cursor, isCurrent: valid });
	}

	private exportActions(): readonly IAction[] {
		this.pause();
		this.hover(undefined);
		const frame = this.current?.frame;
		if (!frame) return [];
		return [
			...this.exports(),
			new Separator(),
			new SubmenuAction('sessions.motion.exportScene', localize('sessions.motion.exportScene', 'Export scene'), this.exports(frame)),
		];
	}
}
