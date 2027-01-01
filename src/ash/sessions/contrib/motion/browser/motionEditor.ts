import './motionEditor.css';
import { addDisposableListener, getWindow, h, isElement } from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { ProgressBar } from '../../../../base/browser/ui/progressbar/progressbar.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import type { Icon } from '../../../../base/common/icon.js';
import type { IRectangle } from '../../../../base/common/layout.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles, defaultProgressBarStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { CommentTarget } from '../../../../workbench/contrib/comments/common/resourceComments.js';
import { EditorFooterControl } from '../../../../workbench/browser/parts/editor/editorFooterControl.js';
import { appendArtifactToChatDraft } from '../../artifact/browser/artifactChatInput.js';
import type { ArtifactCommentPin } from '../../artifact/browser/artifactCommentPin.js';
import { ArtifactComments } from '../../artifact/browser/artifactComments.js';
import { ArtifactContextMenu } from '../../artifact/browser/artifactContextMenu.js';
import { ArtifactPresentation } from '../../artifact/browser/artifactPresentation.js';
import type { CanvasPoint } from '../../canvas/common/canvasGeometry.js';
import { DocumentCommands } from '../../canvas/common/commands/documentCommands.js';
import { type CanvasShape, shapeCommentThread } from '../../canvas/common/model/canvasDocument.js';
import { canvasShapeLabel, describeCanvasShape, flattenCanvasShapes } from '../../canvas/common/model/canvasShapes.js';
import { CanvasMediaPreview } from '../../canvas/browser/rendering/canvasMedia.js';
import type { CanvasImageCopy } from '../../canvasEditor/browser/canvasMediaImports.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/workingCopy/canvasWorkingCopy.js';
import { fillMotionScene, minSceneDuration, motionFps, MotionTimeline, motionVideos, scenePreviewProgress, visibleMotionLayers, type MotionFrame, type MotionShot } from '../common/motion.js';
import { MotionCommands, sceneLabel } from '../common/motionCommands.js';
import { createMotionTemplate } from '../common/motionTemplates.js';
import { hasMotionDraft } from './motionDraft.js';
import { MotionInspector } from './motionInspector.js';
import { MotionPlaybackToolbar, motionClock } from './motionPlaybackToolbar.js';
import { MotionRenderer } from './motionRenderer.js';
import { MotionStarter } from './motionStarter.js';
import { MotionStrip, sceneLength } from './motionStrip.js';

type MotionAsset = { readonly kind: 'text'; readonly text: string; } | (CanvasImageCopy & { readonly kind: 'image'; });

/** Each editor plays and edits one Motion film at its own playhead. */
export class MotionEditor extends Disposable {
	readonly domNode: HTMLElement;
	readonly commands: DocumentCommands;
	readonly comments: ArtifactComments;
	private readonly stage: HTMLElement;
	private commentPin?: ArtifactCommentPin;
	private readonly stageContent: HTMLElement;
	private readonly panel: MotionInspector;
	private readonly filmstrip: MotionStrip;
	private readonly starter = this._register(new MutableDisposable<MotionStarter>());
	private readonly renderer = this._register(new MutableDisposable<MotionRenderer>());
	private readonly mediaPreview: CanvasMediaPreview;
	private readonly contextMenu: ArtifactContextMenu;
	private readonly edits: MotionCommands;
	private readonly playback: MotionPlaybackToolbar;
	private readonly presentation: ArtifactPresentation;
	private readonly hoverTime: HTMLElement;
	private readonly retryWriter: RunOnceScheduler;
	private readonly historyActive: IContextKey<boolean>;
	private film = new MotionTimeline([]);
	private cursor = 0;
	private visible = false;
	private playing: number | undefined;
	private lastShot: MotionShot | undefined;
	private readonly shotChanged = this._register(new Emitter<void>());
	readonly onDidChangeShot = this.shotChanged.event;
	private previewTime: number | undefined;
	private videosRequested = false;
	private viewGeneration = 0;

	constructor(
		readonly ownerDocument: Document,
		readonly workingCopy: CanvasWorkingCopy,
		@IInstantiationService private readonly services: IInstantiationService,
		@INotificationService private readonly notifications: INotificationService,
		@IContextKeyService contextKeys: IContextKeyService,
	) {
		super();
		this.commands = new DocumentCommands(workingCopy.model, () => this.currentFrame?.id);
		this.edits = new MotionCommands(workingCopy.model, this.commands);
		this.mediaPreview = this._register(new CanvasMediaPreview(version => workingCopy.readMedia(version)));
		this.contextMenu = this._register(services.createInstance(ArtifactContextMenu, { getActionsContext: () => this }));
		this.domNode = h(ownerDocument, 'section', {
			className: 'ash-motion-editor', attributes: {
				role: 'region', 'aria-label': localize('sessions.motion.editor', 'Motion editor'), tabindex: '-1',
			}
		});
		const main = h(ownerDocument, 'div', { className: 'ash-motion-main' });
		this.stageContent = h(ownerDocument, 'div', { className: 'ash-motion-picture' });
		this.stage = h(ownerDocument, 'div', {
			className: 'ash-motion-stage', attributes: {
				role: 'group', tabindex: '0', 'aria-label': localize('sessions.motion.preview', 'Motion preview'),
				'aria-description': localize('sessions.motion.help', 'Space plays or pauses. Left and Right step one frame. Shift with Left or Right changes scene. Home restarts. Escape closes settings or presentation.'),
			}
		}, this.stageContent);
		this.hoverTime = h(ownerDocument, 'span', { className: 'ash-motion-hover-time' });
		this.hoverTime.hidden = true;
		this.stage.append(this.hoverTime);
		this.presentation = this._register(new ArtifactPresentation(ownerDocument, {
			host: this.domNode, focusTarget: this.stage, fullscreenOnOpen: true,
			focusEditor: () => this.focus(),
		}));
		this._register(addDisposableListener(this.stage, 'click', event => {
			if ((event.target as Element).closest('.ash-motion-starter, .ash-motion-comment-pin')) return;
			this.stage.focus();
			this.togglePlay();
		}));
		this.comments = this._register(new ArtifactComments(this.domNode, {
			title: () => workingCopy.name,
			list: () => workingCopy.model.commentedLayers().map(({ entry, index }) => this.commentTarget(entry.shape, index)),
			reveal: target => {
				const shot = this.film.shots.find(item => flattenCanvasShapes([item.frame]).some(shape => shape.id === target.id));
				if (!shot) return undefined;
				this.seek(shot.start);
				return this.playback.commentAnchor;
			},
			surface: () => this.stage,
			reviewArea: () => this.renderer.value?.element,
			onReviewChange: active => { if (active) this.pause(); },
			commentAt: event => this.commentAt(event),
			write: (target, thread) => {
				const shape = workingCopy.model.getShapeEntry(target.id)?.shape;
				if (!shape || workingCopy.isBusy) throw new Error(localize('comments.unavailable', 'The comment target is no longer available.'));
				const { comments: _old, commentsResolved: _resolved, commentsStartedBy: _original, ...rest } = shape;
				this.commands.updateShape({
					...rest,
					...(thread && { comments: thread.messages }),
					...(thread?.resolved && { commentsResolved: true }),
					...(thread?.startedBy !== undefined && { commentsStartedBy: thread.startedBy }),
				});
			},
			togglePins: visible => { this.domNode.classList.toggle('hide-comment-pins', !visible); },
			focus: () => this.focus(),
		}, services));
		const transport = h(ownerDocument, 'div', { className: 'ash-motion-transport' });
		this.playback = this._register(services.createInstance(MotionPlaybackToolbar, transport, {
			togglePlay: () => this.togglePlay(),
			restart: () => {
				const resume = this.playing !== undefined;
				this.seek(0);
				if (resume) this.togglePlay();
			},
			updateVolume: () => this.paint(),
			present: () => {
				if (this.presentation.isOpen) this.presentation.close();
				else if (this.visible && this.playback.canPlay) this.presentation.open();
			},
			tweaks: () => this.togglePanel(),
			comment: (anchor: HTMLElement) => {
				this.pause();
				if (this.current) this.openComment(this.current.frame.id, anchor);
			},
			chat: () => this.chat(),
			addActions: () => this.addActions(),
		}));
		this.panel = this._register(new MotionInspector(this, services, this.edits, {
			close: () => { this.togglePanel(); this.playback.focusTweaks(); },
			navigate: delta => this.navigate(delta),
			addText: () => this.addText(),
			pause: () => this.pause(),
		}));
		const progressLabel = h(ownerDocument, 'span', { attributes: { role: 'status' } });
		const output = h(ownerDocument, 'div', { className: 'ash-motion-export', properties: { hidden: true } }, progressLabel);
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
		const footer = this._register(new EditorFooterControl(main, output, transport));
		this.filmstrip = this._register(new MotionStrip(footer.domNode, {
			seek: time => this.seek(time),
			preview: time => this.hover(time),
			menu: (shot, anchor) => this.sceneMenu(shot, anchor),
			resize: (frame, duration) => { if (this.canEdit(frame)) { this.pause(); this.edits.retime(frame, duration); } },
			move: (frame, target, side) => { if (this.canEdit(frame)) { this.pause(); this.edits.move(frame, target, side); } },
		}));
		this.domNode.append(main, this.panel.element);
		this.historyActive = contextKeys.createKey('sessionsMotionHistoryActive', false);
		this._register(addDisposableListener(this.domNode, 'focusin', event => this.updateHistoryFocus(event.target)));
		this._register(addDisposableListener(this.domNode, 'focusout', event => this.updateHistoryFocus(event.relatedTarget)));
		this._register(addDisposableListener(this.domNode, 'keydown', event => this.keyDown(event)));
		this._register(this.presentation.onDidChangeOpen(open => this.setPresenting(open)));
		this._register(addDisposableListener(ownerDocument, 'visibilitychange', () => { if (ownerDocument.hidden) this.pause(); }));

		let retryDelay = 250;
		const canRetry = () => !this.isDisposed && this.visible && workingCopy.isReadOnly && !workingCopy.isDirty && !workingCopy.isFileBusy;
		this.retryWriter = this._register(new RunOnceScheduler(async () => {
			if (!canRetry() || !ownerDocument.hasFocus()) return;
			await workingCopy.retryWriteAccess();
			if (canRetry()) {
				retryDelay = Math.min(5000, retryDelay * 2);
				this.retryWriter.schedule(retryDelay);
			}
		}, retryDelay));
		const updateRestoring = () => {
			if (canRetry()) {
				if (!this.retryWriter.isScheduled()) this.retryWriter.schedule(retryDelay);
			} else {
				this.retryWriter.cancel();
				retryDelay = 250;
			}
			this.domNode.inert = workingCopy.isRestoring || workingCopy.isReadOnly;
			this.domNode.setAttribute('aria-busy', String(workingCopy.isRestoring));
		};
		updateRestoring();
		if (ownerDocument.defaultView) this._register(addDisposableListener(ownerDocument.defaultView, 'focus', () => {
			if (canRetry()) this.retryWriter.schedule(0);
			else if (this.visible && workingCopy.isReadOnly) void workingCopy.retryWriteAccess();
		}));

		this._register(workingCopy.model.onDidChange(kind => {
			if (kind === 'replace') this.comments.reset();
			else this.comments.hide();
			this.readDocument(kind === 'replace');
		}));
		this._register(workingCopy.onDidChange(event => {
			updateRestoring();
			if (event.message !== undefined && workingCopy.needsSaveRetry) this.notifications.error(event.message);
			if (!event.autoSave) this.updateControls();
		}));
		this._register(toDisposable(() => this.cancelAnimation()));
		this.readDocument(true);
	}

	private get imageSources() { return this.mediaPreview.sources.get(this.workingCopy.model.value); }
	private get current(): MotionShot | undefined { return this.film.at(this.cursor)?.shot; }
	get currentFrame(): MotionFrame | undefined { return this.current?.frame; }

	setVisible(visible: boolean): void {
		const changed = this.visible !== visible;
		this.visible = visible;
		this.presentation.setVisible(visible);
		if (visible && changed && this.workingCopy.isReadOnly) this.retryWriter.schedule(0);
		if (!visible) {
			this.historyActive.set(false);
			this.viewGeneration++;
			this.pause();
			this.hideMenus();
			this.comments.setReviewing(false);
			this.comments.setVisible(false);
			this.renderer.clear();
			this.lastShot = undefined;
			this.stageContent.replaceChildren();
			this.starter.clear();
			return;
		}
		this.updateHistoryFocus(this.ownerDocument.activeElement);
		this.renderFilm();
	}

	private updateHistoryFocus(target: EventTarget | null): void {
		const element = isElement(target) ? target : null;
		this.historyActive.set(this.visible && !!element && this.domNode.contains(element) && !element.closest('input, textarea, select, [contenteditable]'));
	}

	undo(): void {
		if (this.canEdit()) this.workingCopy.model.undo();
	}

	redo(): void {
		if (this.canEdit()) this.workingCopy.model.redo();
	}

	async save(): Promise<void> {
		if (!this.canEdit()) return;
		if (this.workingCopy.automaticallySaves) await this.workingCopy.flushAutoSave();
		else await this.workingCopy.saveDocument();
	}

	hideMenus(): void {
		this.contextMenu.hide();
		this.playback.hideDropdown();
		this.filmstrip.cancel();
	}

	private readDocument(replace: boolean): void {
		const { shapes } = this.workingCopy.model.value;
		const previous = replace ? undefined : this.film.at(this.cursor);
		this.pause();
		this.film = new MotionTimeline(shapes);
		this.stageContent.style.setProperty('--ash-motion-aspect-ratio', String(this.film.width / this.film.height));
		this.cursor = this.film.restore(previous);
		this.previewTime = undefined;
		if (this.visible) this.renderFilm();
	}

	private renderFilm(): void {
		const { workingCopy, ownerDocument } = this;
		if (!this.film.duration) this.presentation.close(false);
		this.filmstrip.update(this.film, this.imageSources);
		this.playback.duration = this.film.duration;
		this.lastShot = undefined;
		this.renderer.clear();
		this.stageContent.replaceChildren();
		if (this.commentPin) this.commentPin.hidden = true;
		this.domNode.classList.toggle('empty', !this.film.duration);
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
		if (!this.visible) return;
		const busy = this.workingCopy.isBusy;
		this.filmstrip.element.inert = busy;
		this.stage.inert = busy;
		this.playback.tweaksVisible = !this.panel.element.hidden;
		this.panel.element.inert = busy;
		const hasVideo = this.film.shots.some(shot => motionVideos(shot.frame, this.workingCopy.model.value.assets).length > 0);
		this.playback.update(busy, this.film.duration > 0, hasVideo);
		this.comments.setVisible(!busy && !this.presentation.isOpen);
		this.comments.layout();
		if (busy) this.pause();
	}

	private paint(): void {
		const pos = this.film.at(this.previewTime ?? this.cursor);
		if (!pos || !this.visible) return;
		const { shot, sourceTime } = pos;
		if (this.renderer.value?.frame !== shot.frame) {
			const renderer = this.renderer.value = new MotionRenderer(this.ownerDocument, shot.frame, this.film, this.imageSources);
			this.videosRequested = false;
			this.stageContent.replaceChildren(renderer.element);
		}
		// The initial paused frame can use the poster until playback or a seek.
		if (!this.videosRequested && this.previewTime === undefined && (this.playing !== undefined || sourceTime > 0)) {
			this.videosRequested = true;
			const renderer = this.renderer.value;
			void renderer.attachVideos(this.workingCopy).then(() => {
				if (renderer === this.renderer.value && renderer.hasVideo) this.paint();
			}, error => { if (!renderer.isDisposed) onUnexpectedError(error); });
		}
		this.renderer.value.syncVideos(sourceTime, this.playing !== undefined, this.playback.volume);
		this.renderer.value.sample(sourceTime);
		this.hoverTime.hidden = this.previewTime === undefined;
		if (this.previewTime !== undefined) {
			this.hoverTime.textContent = motionClock(this.previewTime);
			return;
		}
		if (this.lastShot !== shot) {
			this.lastShot = shot;
			this.shotChanged.fire();
			const thread = shapeCommentThread(shot.frame);
			if (thread && !thread.resolved) {
				if (!this.commentPin) {
					this.commentPin = this._register(this.comments.createPin(this.stage, anchor => {
						this.pause();
						if (this.current) this.openComment(this.current.frame.id, anchor);
					}));
					this.commentPin.element.classList.add('ash-motion-comment-pin');
				}
				this.commentPin.update(shot.frame.id, localize('sessions.motion.comment', 'Comment on scene'), thread);
				this.commentPin.hidden = false;
			} else if (this.commentPin) this.commentPin.hidden = true;
			this.stage.setAttribute('aria-label', localize('sessions.motion.stageLabel', 'Preview, {0}', shot.frame.name || sceneLabel(shot.index)));
			this.panel.update(shot, this.film);
			this.comments.layout();
		}
		this.filmstrip.position(pos, true);
		this.playback.position = this.cursor;
	}

	private commentTarget(shape: CanvasShape, position: number): CommentTarget {
		return {
			id: shape.id,
			label: canvasShapeLabel(shape),
			detail: [describeCanvasShape(shape, position), shape.kind === 'text' ? shape.text : undefined, shape.id].filter(Boolean).join(' · '),
			thread: shapeCommentThread(shape),
		};
	}

	private openComment(id: string, anchor?: HTMLElement, getAnchor?: () => IRectangle): void {
		const { model } = this.workingCopy;
		const index = model.getShapeSlot(id);
		if (index === undefined || this.workingCopy.isBusy) return;
		this.comments.open(this.commentTarget(model.shapeEntries[index].shape, index), anchor, undefined, getAnchor);
	}

	private commentAt(event?: MouseEvent): void {
		this.pause();
		const frame = this.current?.frame;
		if (!frame || this.workingCopy.isBusy) return;
		const anchor = () => {
			const box = this.stage.getBoundingClientRect();
			return { left: event?.clientX ?? box.left + box.width / 2, top: event?.clientY ?? box.top + box.height / 2, width: 1, height: 1 };
		};
		this.openComment(frame.id, this.stage, anchor);
	}

	private insertionPoint(event?: DragEvent): CanvasPoint | undefined {
		const frame = this.current?.frame;
		if (!frame || frame.locked || frame.instance || frame.component?.kind === 'set' || !this.canEdit(frame)) return undefined;
		if (!event) return { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
		if (this.previewTime !== undefined || !this.stage.contains(event.target as Node)) return undefined;
		const point = this.renderer.value?.localPoint({ x: event.clientX, y: event.clientY });
		if (point && point.x >= 0 && point.y >= 0 && point.x <= frame.width && point.y <= frame.height) {
			return { x: frame.x + point.x, y: frame.y + point.y };
		}
		return undefined;
	}

	canInsertAsset(event?: DragEvent): boolean {
		return this.visible && !this.isDisposed && !this.workingCopy.isBusy && !this.presentation.isOpen && !!this.insertionPoint(event);
	}

	async insertAsset(asset: MotionAsset, event?: DragEvent): Promise<void> {
		const frame = this.current?.frame;
		const point = this.insertionPoint(event);
		if (!frame || !point) return;
		const generation = this.viewGeneration;
		const isCurrent = () => this.visible && !this.isDisposed && this.current?.frame.id === frame.id && this.viewGeneration === generation;
		if (asset.kind === 'image') {
			await this.workingCopy.imports.insertImageCopy(asset, { ...point, frameId: frame.id, isCurrent });
			if (!this.canInsertAsset() || !isCurrent()) return;
		} else {
			const width = Math.min(frame.width, 460);
			this.commands.insertShape({
				id: generateUuid(), kind: 'text', text: asset.text, width, height: 40, fontSize: 32, rotation: 0,
				x: Math.max(frame.x, Math.min(point.x - width / 2, frame.x + frame.width - width)),
				y: Math.max(frame.y, Math.min(point.y - 20, frame.y + frame.height - 40)),
				textAutoResize: 'height', fill: '#242424',
			});
		}
		this.focus();
	}

	private hover(time: number | undefined): void {
		if (this.playing !== undefined || time === this.previewTime || this.workingCopy.isBusy || !this.visible) return;
		if (time === undefined && this.previewTime !== undefined) this.renderer.clear();
		this.previewTime = time;
		this.paint();
	}

	private togglePlay(): void {
		if (!this.playback.canPlay || !this.visible) return;
		if (this.playing !== undefined) { this.pause(); return; }
		this.hover(undefined);
		if (this.cursor >= this.film.duration) this.cursor = 0;
		const win = getWindow(this.domNode);
		const start = win.performance.now() - this.cursor;
		const tick = (now: number) => {
			if (!this.visible || this.isDisposed || !this.domNode.checkVisibility()) { this.pause(); return; }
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
		if (this.playing !== undefined) getWindow(this.domNode).cancelAnimationFrame(this.playing);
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

	private setPresenting(value: boolean): void {
		this.domNode.classList.toggle('presenting', value);
		this.playback.setPresenting(value);
		if (value) {
			this.panel.hide();
			this.playback.tweaksVisible = false;
			this.comments.setReviewing(false);
			this.comments.setVisible(false);
			if (this.playing === undefined) this.togglePlay();
		} else {
			this.pause();
			this.comments.setVisible(this.visible && !this.workingCopy.isBusy);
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
		const { workingCopy } = this;
		return !this.isDisposed && this.visible && !workingCopy.isDisposed && !workingCopy.isBusy && !workingCopy.isReadOnly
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

	private chat(): void {
		this.pause();
		const shot = this.current;
		if (!shot) return;
		const generation = this.viewGeneration;
		const text = this.describeShot(shot);
		const current = () => !this.isDisposed && this.visible && this.current === shot && this.viewGeneration === generation;
		void this.services.invokeFunction(appendArtifactToChatDraft, text + '\n', current).catch(onUnexpectedError);
	}

	private keyDown(event: KeyboardEvent): void {
		if (event.defaultPrevented || !this.visible) return;
		const element = event.target as HTMLElement;
		const editingField = !!element.closest('input, textarea, select, [contenteditable]');
		if (event.key === 'Escape') {
			if (!this.panel.element.hidden) { this.panel.hide(); this.playback.tweaksVisible = false; this.playback.focusTweaks(); }
			else if (this.playing !== undefined) this.pause();
			else return;
		} else {
			if (editingField || element.closest('.ash-motion-starter') || event.metaKey || event.ctrlKey || event.altKey || element.closest('button')) return;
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

	focus(): void {
		this.stage.focus({ preventScroll: true });
	}

	getAccessibleContent(): string {
		const status = this.workingCopy.automaticallySaves ? this.workingCopy.saveStatus + '\n' : '';
		return status + this.film.shots.map(shot => [
			shot.frame.name || sceneLabel(shot.index), sceneLength(shot.frame.scene.duration),
			...visibleMotionLayers(shot.frame.children).filter(child => child.kind === 'text').map(child => child.text),
			shot.frame.scene.caption,
		].filter(Boolean).join(' · ')).join('\n');
	}

	getAccessibilityHelp(): string {
		return [
			localize('sessions.motion.toolsHelp', 'Space plays or pauses the film. The left and right arrow keys step one frame at a time. Drag the playhead to scrub, drag the selected scene’s right edge to change its length, or Shift-drag a scene to reorder it. Tweaks edits the words, timing and colors. The scene menu includes captions, comments and scene ordering.'),
			this.comments.help,
		].join('\n\n');
	}

	private action(id: string, label: string, run: () => unknown, enabled = true, icon?: Icon): IAction {
		const revision = this.workingCopy.model.version;
		const generation = this.viewGeneration;
		return {
			id: 'sessions.motion.' + id, label, tooltip: '', icon, enabled,
			run: () => {
				if (enabled && this.canEdit() && revision === this.workingCopy.model.version && generation === this.viewGeneration) return run();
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
		const { model } = this.workingCopy;
		this.showMenu(anchor, [
			this.action('rename', localize('sessions.motion.rename', 'Rename scene'), () => this.togglePanel('name'), editable, Lxicon.edit),
			this.action('length', localize('sessions.motion.changeLength', 'Change length'), () => this.togglePanel('length'), editable, Lxicon.clockface),
			this.action('caption', localize('sessions.motion.caption', 'Caption'), () => this.togglePanel('caption'), editable),
			this.action('split', localize('sessions.motion.split', 'Split at playhead'), () => this.selectFrame(this.edits.copy(frame, cut)), editable && !frame.component && canSplit),
			this.action('duplicate', localize('sessions.motion.duplicate', 'Duplicate scene'), () => this.selectFrame(this.edits.copy(frame)), editable && !frame.component, Lxicon.copy),
			this.action('earlier', localize('sessions.motion.earlier', 'Move earlier'), () => this.edits.move(frame, previous.frame, 'before'), editable && !!previous, Lxicon.arrowLeft),
			this.action('later', localize('sessions.motion.later', 'Move later'), () => this.edits.move(frame, next.frame, 'after'), editable && !!next, Lxicon.arrowRight),
			new Separator(),
			this.action('comment', localize('sessions.motion.comment', 'Comment on scene'), () => this.openComment(frame.id, anchor), true, Lxicon.comment),
			this.action('chat', localize('sessions.motion.chat', 'Chat'), () => this.chat(), true, Lxicon.chat),
			new Separator(),
			this.action('undo', localize('sessions.motion.undo', 'Undo'), () => model.undo(), model.canUndo),
			this.action('redo', localize('sessions.motion.redo', 'Redo'), () => model.redo(), model.canRedo),
			this.action('delete', localize('sessions.motion.delete', 'Delete scene'), () => this.commands.removeShapes(new Set([frame.id])), editable, Lxicon.trash),
		]);
	}

	private addActions(): readonly IAction[] {
		this.pause();
		this.hover(undefined);
		const frame = this.current?.frame;
		const editable = !!frame && !frame.locked;
		const { model } = this.workingCopy;
		const actions = [this.action('addScene', localize('sessions.motion.addScene', 'Add scene'), () => this.addShot(), true, Lxicon.add)];
		if (frame) actions.push(
			this.action('text', localize('sessions.motion.addText', 'Add text'), () => this.addText(), editable, Lxicon.text),
			this.action('photo', localize('sessions.motion.photo', 'Insert image'), () => this.insertMedia(frame, 'image'), editable, Lxicon.image),
			this.action('video', localize('sessions.motion.video', 'Insert video'), () => this.insertMedia(frame, 'video'), editable, Lxicon.play),
		);
		actions.push(new Separator(), this.action('undo', localize('sessions.motion.undo', 'Undo'), () => model.undo(), model.canUndo),
			this.action('redo', localize('sessions.motion.redo', 'Redo'), () => model.redo(), model.canRedo));
		return actions;
	}

	private async insertMedia(frame: MotionFrame, kind: 'image' | 'video'): Promise<void> {
		const generation = this.viewGeneration;
		const isCurrent = () => !this.isDisposed && this.visible && this.viewGeneration === generation && this.current?.frame === frame;
		await this.workingCopy.imports.fromFile({
			frameId: frame.id, x: frame.x + frame.width / 2, y: frame.y + frame.height / 2, isCurrent,
			fillFrame: !frame.locked && !frame.instance && !frame.children.length
				? (image, seconds) => fillMotionScene(frame, image, seconds) : undefined,
		}, kind);
	}

	/** Capture the playhead on submission, not when the user first opens Properties. */
	captureExport() {
		this.pause();
		const frame = this.current?.frame;
		if (!frame || !this.visible) return undefined;
		const generation = this.viewGeneration;
		return {
			frameId: frame.id, time: this.cursor,
			isCurrent: () => !this.isDisposed && this.visible && generation === this.viewGeneration,
		};
	}
}
