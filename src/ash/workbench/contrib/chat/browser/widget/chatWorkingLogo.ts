import { observeWindowActivity, WindowActivity } from '../../../../services/userActivity/browser/domActivityTracker.js';
import { h } from '../../../../../base/browser/dom.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { observeIntersection, observeResize } from '../../../../../base/browser/observer.js';
import { PixelRatio, type IPixelRatioMonitor } from '../../../../../base/browser/pixelRatio.js';
import { disposableWindowTimeout } from '../../../../../base/browser/scheduler.js';
import { raceCancellationError } from '../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { scheduleChatAnimationFrame } from './chatProgressAnimation.js';
import { acquireChatWorkingLogoAtlas, getChatWorkingLogoAtlasKeyframes } from './chatWorkingLogoAtlas.js';
import { ashTitlebarMark } from '../../../../browser/parts/titlebar/titlebarMark.js';
import { alignChatDotAnimation, captureChatWorkingLogoDraw, chatDotColumns, chatDotExitIteration, chatDotFrameDuration, chatDotFrames, chatDotGrow, chatDotRows, chatWorkingLogoDrawDuration, startChatWorkingLogoDraw, type ChatDotActivity } from './chatWorkingLogoDraw.js';
import './media/chatWorkingLogo.css';

type DotPhase = 'grow' | 'enter' | 'loop' | 'exit';

/** Decorative working indicator; the caller remains responsible for the accompanying status text. */
export class ChatWorkingLogo extends Disposable {
	/** Hosts may mount this stable root. Content and animation belong to this component until disposal. */
	readonly domNode: HTMLElement;
	private readonly mark: HTMLElement;
	private animations: Animation[] = [];
	private readonly atlasRequest = this._register(new MutableDisposable<DisposableStore>());
	private readonly atlasPreparation = this._register(new MutableDisposable());
	private readonly pixelRatio: IPixelRatioMonitor | undefined;
	private atlasSheet: HTMLElement | undefined;
	private atlasFailed = false;
	private size = '';
	private active = false;
	private inViewport = true;
	private activity = WindowActivity.Active;
	private dots: ChatDotActivity | undefined;
	private segment: { activity: ChatDotActivity; phase: DotPhase; } | undefined;

	constructor(ownerDocument: Document, @IAccessibilityService private readonly accessibilityService: IAccessibilityService) {
		super();
		this.domNode = h(ownerDocument, 'span');
		this.domNode.className = 'ash-chat-working-logo';
		this.domNode.setAttribute('aria-hidden', 'true');
		this.pixelRatio = ownerDocument.defaultView ? PixelRatio.getInstance(ownerDocument.defaultView) : undefined;
		if (this.pixelRatio) this._register(this.pixelRatio.onDidChange(() => this.invalidateAtlas()));
		this.mark = appendIcon(ashTitlebarMark, this.domNode);
		this._register(toDisposable(() => {
			for (const animation of this.animations) animation.cancel();
			this.animations = [];
			this.domNode.remove();
		}));
		this._register(accessibilityService.onDidChangeReducedMotion(() => this.updateAnimation()));
		this._register(observeWindowActivity(ownerDocument, state => {
			this.activity = state;
			this.updateAnimation();
		}));
		this._register(observeIntersection(this.domNode, entry => {
			this.inViewport = entry.isIntersecting;
			this.updateAnimation();
		}));
		this._register(observeResize(this.domNode, ([entry]) => {
			// Hiding the host reports a zero box; keep its paused sheet for the next reveal.
			if (!entry.contentRect.width || !entry.contentRect.height) return;
			const size = `${entry.contentRect.width},${entry.contentRect.height}`;
			if (this.size === size) return;
			this.size = size;
			this.invalidateAtlas();
		}));
	}

	setActive(active: boolean, dots?: ChatDotActivity): void {
		this.dots = dots;
		this.active = active;
		this.updateAnimation();
	}

	setVisible(visible: boolean): void {
		this.domNode.hidden = !visible;
		this.updateAnimation();
	}

	private updateAnimation(): void {
		if (this.isDisposed) return;
		if (!this.active || this.activity === WindowActivity.Asleep || (!this.dots && this.accessibilityService.isMotionReduced())) {
			this.clearAtlas();
			this.atlasFailed = false;
			for (const animation of this.animations) animation.cancel();
			this.animations = [];
			this.domNode.classList.remove('working');
			return;
		}
		if (this.activity !== WindowActivity.Active || this.domNode.hidden || !this.inViewport || this.domNode.ownerDocument.hidden) {
			for (const animation of this.animations) animation.pause();
			if (!this.atlasSheet) this.clearAtlas();
			return;
		}
		if (this.dots) {
			if (!this.atlasRequest.value && !this.atlasFailed) this.loadDots();
			if (this.atlasSheet) this.updateDots(this.atlasSheet, this.dots);
			return;
		}
		if (!this.animations.length && typeof this.mark.getAnimations === 'function') {
			this.domNode.classList.remove('working');
			this.mark.getAnimations({ subtree: true });
			this.domNode.classList.add('working');
			this.animations = startChatWorkingLogoDraw(this.mark);
		}
		for (const animation of this.animations) if (animation.playState === 'paused') animation.play();
		this.scheduleAtlas();
	}

	/** The Agent Window uses a single decoded mask so switching tools never waits for another image. */
	private loadDots(): void {
		const image = h(this.domNode.ownerDocument, 'img');
		if (!image.decode || !this.domNode.animate) {
			this.atlasFailed = true;
			return;
		}
		const request = new DisposableStore();
		this.atlasRequest.value = request;
		image.src = new URL('./media/chatWorkingDots.webp', import.meta.url).href;
		void image.decode().then(() => {
			if (request.isDisposed || !this.dots) return;
			const sheet = this.atlasSheet = h(this.domNode.ownerDocument, 'span', { className: 'ash-chat-working-logo-atlas' });
			sheet.style.maskImage = `url("${image.src}")`;
			sheet.style.width = `${chatDotColumns.length * 100}%`;
			sheet.style.height = `${chatDotRows * 100}%`;
			this.domNode.append(sheet);
			this.updateDots(sheet, this.dots);
			this.domNode.classList.add('atlas');
		}).catch(() => {
			if (request.isDisposed) return;
			this.clearAtlas();
			this.atlasFailed = true;
		});
	}

	/** Only the latest requested activity survives a transition. Loops run on the compositor. */
	private updateDots(sheet: HTMLElement, wanted: ChatDotActivity): void {
		const current = this.segment;
		const animation = this.animations[0];
		if (this.accessibilityService.isMotionReduced()) {
			this.playDots(sheet, wanted, 'loop', true);
		} else if (!current) {
			this.playDots(sheet, wanted, 'grow');
		} else if (!animation) {
			if (current.activity !== wanted) this.playDots(sheet, current.activity, 'exit');
			else if (wanted !== 'blocked') this.playDots(sheet, wanted, 'loop');
		} else if (current.phase === 'loop' && current.activity !== wanted && wanted === 'blocked') {
			this.playDots(sheet, current.activity, 'exit');
		} else if (animation.playState === 'finished') {
			if (current.phase === 'grow' || current.phase === 'exit') this.playDots(sheet, wanted, 'enter');
			else if (current.phase === 'loop' && current.activity !== wanted) this.playDots(sheet, current.activity, 'exit');
			else this.playDots(sheet, current.activity, 'loop');
		} else {
			if (current.phase === 'loop') {
				const iterations = current.activity === wanted ? Infinity : chatDotExitIteration(current.activity, Number(animation.currentTime));
				if (animation.effect?.getTiming().iterations !== iterations) animation.effect?.updateTiming({ iterations });
			}
			if (animation.playState === 'paused') {
				const time = Math.max(0, Number(animation.currentTime));
				animation.startTime = sheet.ownerDocument.timeline.currentTime;
				animation.currentTime = time;
				alignChatDotAnimation(animation, sheet.ownerDocument);
			}
		}
	}

	private playDots(sheet: HTMLElement, activity: ChatDotActivity, phase: DotPhase, still = false): void {
		this.animations[0]?.cancel();
		this.animations = [];
		this.segment = { activity, phase };
		const column = phase === 'grow' ? 'blocked' : activity;
		const { enter, loop, exit, rest } = chatDotFrames[column];
		const start = phase === 'enter' ? 0 : phase === 'loop' ? enter : phase === 'exit' ? enter + loop : enter + loop + exit;
		const frames = phase === 'grow' ? chatDotGrow : chatDotFrames[activity][phase];
		const x = -100 * chatDotColumns.indexOf(column) / chatDotColumns.length;
		const pose = (frame: number) => `translate(${x}%, ${-100 * frame / chatDotRows}%)`;
		sheet.classList.toggle('blocked', activity === 'blocked' && phase !== 'grow' && phase !== 'exit');
		this.domNode.classList.toggle('still', still);
		sheet.style.transform = pose(enter + rest);
		if (still) return;
		if (frames === 1) {
			if (activity !== this.dots) this.updateAnimation();
			return;
		}
		const animation = sheet.animate({ transform: [pose(start), pose(start + frames - 1)] }, {
			id: `${activity}.${phase}`, duration: frames * chatDotFrameDuration, fill: 'forwards',
			easing: `steps(${frames}, jump-none)`, iterations: phase === 'loop' ? Infinity : 1,
		});
		animation.currentTime = 0;
		alignChatDotAnimation(animation, sheet.ownerDocument);
		this.animations = [animation];
		animation.onfinish = () => {
			if (animation === this.animations[0]) this.updateAnimation();
		};
		if (phase === 'loop' && activity !== this.dots) this.updateAnimation();
	}

	private scheduleAtlas(): void {
		const targetWindow = this.domNode.ownerDocument.defaultView;
		if (!targetWindow || this.atlasRequest.value || this.atlasFailed || this.atlasPreparation.value) return;
		// Give font playback a head start, then batch geometry reads with other progress indicators.
		this.atlasPreparation.value = disposableWindowTimeout(targetWindow, () => {
			this.atlasPreparation.value = scheduleChatAnimationFrame(targetWindow, () => {
				this.atlasPreparation.clear();
				void this.prepareAtlas();
			});
		}, 150);
	}

	private invalidateAtlas(): void {
		if (this.dots) return;
		this.clearAtlas();
		this.atlasFailed = false;
		this.updateAnimation();
	}

	private clearAtlas(): void {
		this.atlasPreparation.clear();
		this.atlasRequest.clear();
		this.segment = undefined;
		if (!this.atlasSheet) return;
		for (const animation of this.animations) animation.cancel();
		this.animations = [];
		this.atlasSheet.remove();
		this.atlasSheet = undefined;
		this.domNode.classList.remove('atlas');
	}

	private async prepareAtlas(): Promise<void> {
		const targetWindow = this.domNode.ownerDocument.defaultView;
		if (!targetWindow || this.animations[0]?.playState !== 'running') return;
		const bounds = this.domNode.getBoundingClientRect();
		if (!bounds.width || !bounds.height) return;
		this.size = `${bounds.width},${bounds.height}`;
		const request = new DisposableStore();
		this.atlasRequest.value = request;
		const source = new CancellationTokenSource();
		request.add(toDisposable(() => source.dispose(true)));
		try {
			const ratio = this.pixelRatio?.value ?? 1;
			const reference = request.add(acquireChatWorkingLogoAtlas(targetWindow, {
				width: Math.ceil(bounds.width * ratio), height: Math.ceil(bounds.height * ratio), color: 'white',
				artwork: captureChatWorkingLogoDraw(this.mark, this.animations),
			}));
			const atlas = await raceCancellationError(reference.object, source.token);
			if (this.atlasRequest.value !== request) return;
			const sheet = h(this.domNode.ownerDocument, 'span');
			sheet.className = 'ash-chat-working-logo-atlas';
			// The sheet supplies alpha only; currentColor follows theme changes without rebaking frames.
			sheet.style.maskImage = `url("${atlas.url}")`;
			sheet.style.width = `${atlas.width * bounds.width / atlas.frameWidth}px`;
			sheet.style.height = `${atlas.height * bounds.height / atlas.frameHeight}px`;
			this.domNode.append(sheet);
			request.add(toDisposable(() => sheet.remove()));
			const animation = sheet.animate(getChatWorkingLogoAtlasKeyframes(atlas, bounds.width, bounds.height), {
				duration: chatWorkingLogoDrawDuration, iterations: Infinity,
			});
			animation.currentTime = this.animations[0]?.currentTime ?? 0;
			for (const previous of this.animations) previous.cancel();
			this.animations = [animation];
			this.atlasSheet = sheet;
			this.domNode.classList.add('atlas');
		} catch (error) {
			if (this.atlasRequest.value !== request) return;
			this.clearAtlas();
			if (!isCancellationError(error)) {
				this.atlasFailed = true;
				console.warn('Working logo atlas unavailable; keeping font playback', error);
			}
		}
	}
}
