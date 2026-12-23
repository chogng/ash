import { h } from '../../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import {
	alignChatDotAnimation, chatDotExitIteration, chatDotFrameDuration, chatDotFrames, chatDotGrow,
	chatDotRows, chatDotUrl, isChatArtifactDotActivity, type ChatDotActivity,
} from './chatWorkingLogoDraw.js';

type DotPhase = 'grow' | 'enter' | 'loop' | 'exit';

interface DotStrip {
	readonly url: string;
	state: 'loading' | 'ready' | 'failed';
}

/** Decode each activity on demand and hand off at the shared center dot. */
export class ChatWorkingDotsController extends Disposable {
	private readonly strips = new Map<ChatDotActivity, DotStrip>();
	private sheet: HTMLElement | undefined;
	private mounted: ChatDotActivity | undefined;
	private animation: Animation | undefined;
	private segment: { activity: ChatDotActivity; phase: DotPhase; } | undefined;
	private wanted: ChatDotActivity | undefined;
	private reducedMotion = false;
	private paused = false;

	constructor(private readonly host: HTMLElement) {
		super();
		this._register(toDisposable(() => this.reset()));
	}

	update(wanted: ChatDotActivity, reducedMotion: boolean, paused: boolean): void {
		this.wanted = wanted;
		this.reducedMotion = reducedMotion;
		this.paused = paused;
		if (paused) this.animation?.pause();
		else this.advance();
	}

	/** Stop playback and invalidate pending decodes when the turn finishes or the window sleeps. */
	reset(): void {
		this.wanted = undefined;
		this.strips.clear();
		this.clearPlayback();
	}

	private clearPlayback(): void {
		if (!this.sheet) return;
		this.segment = undefined;
		this.animation?.cancel();
		this.animation = undefined;
		this.sheet.remove();
		this.sheet = undefined;
		this.mounted = undefined;
		this.host.classList.remove('atlas', 'still');
	}

	private loadStrip(kind: ChatDotActivity): DotStrip {
		const existing = this.strips.get(kind);
		if (existing) return existing;

		const strip: DotStrip = { url: chatDotUrl(kind), state: 'loading' };
		this.strips.set(kind, strip);
		const image = h(this.host.ownerDocument, 'img');
		if (!image.decode || !this.host.animate) {
			strip.state = 'failed';
			return strip;
		}

		const complete = (state: 'ready' | 'failed') => {
			if (this.strips.get(kind) !== strip) return;
			strip.state = state;
			this.advance();
		};
		// Match the CSS mask request so it can reuse the decoded image.
		image.crossOrigin = 'anonymous';
		image.src = strip.url;
		void image.decode().then(() => complete('ready'), () => complete('failed'));
		return strip;
	}

	/** Only the latest requested activity survives a transition. Loops run on the compositor. */
	private advance(): void {
		if (!this.wanted || this.paused) return;
		let wanted = this.wanted;
		let strip = this.loadStrip(wanted);
		if (strip.state === 'failed' && isChatArtifactDotActivity(wanted)) {
			wanted = 'writing';
			strip = this.loadStrip(wanted);
		}
		const current = this.segment;
		const animation = this.animation;
		if (strip.state === 'failed' || (this.reducedMotion && strip.state === 'loading')) {
			// The CSS dot and progress label remain visible without a usable strip.
			this.clearPlayback();
		} else if (this.reducedMotion) {
			this.play(wanted, 'loop', true);
		} else if (!current) {
			const opening = this.loadStrip('blocked');
			if (opening.state === 'ready') this.play(wanted, 'grow');
			else if (opening.state === 'failed' && strip.state === 'ready') this.play(wanted, 'enter');
		} else if (!animation) {
			if (current.activity !== wanted) this.play(current.activity, 'exit');
			else if (wanted !== 'blocked') this.play(wanted, 'loop');
		} else if (current.phase === 'loop' && current.activity !== wanted && wanted === 'blocked') {
			this.play(current.activity, 'exit');
		} else if (animation.playState === 'finished') {
			if (current.phase === 'grow' || current.phase === 'exit') {
				// Hold the last center frame if the next strip is still decoding.
				if (strip.state === 'ready') this.play(wanted, 'enter');
			} else if (current.phase === 'loop' && current.activity !== wanted) {
				this.play(current.activity, 'exit');
			} else {
				this.play(current.activity, 'loop');
				if (current.activity !== wanted) this.advance();
			}
		} else {
			if (current.phase === 'loop') {
				const iterations = animation.effect?.getTiming().iterations;
				if (current.activity === wanted && iterations !== Infinity) {
					animation.effect?.updateTiming({ iterations: Infinity });
				} else if (current.activity !== wanted && iterations === Infinity) {
					animation.effect?.updateTiming({ iterations: chatDotExitIteration(current.activity, Number(animation.currentTime)) });
				}
			}
			if (animation.playState === 'paused') {
				const time = Math.max(0, Number(animation.currentTime));
				animation.startTime = this.host.ownerDocument.timeline.currentTime;
				animation.currentTime = time;
				alignChatDotAnimation(animation, this.host.ownerDocument);
			}
		}
	}

	private mountStrip(kind: ChatDotActivity): HTMLElement {
		if (!this.sheet) {
			this.sheet = h(this.host.ownerDocument, 'span', { className: 'ash-chat-working-logo-atlas' });
			this.sheet.style.width = '100%';
			this.host.append(this.sheet);
			this.host.classList.add('atlas');
		}
		if (this.mounted !== kind) {
			this.mounted = kind;
			// Keep the outgoing strip's tint until its exit finishes.
			if (isChatArtifactDotActivity(kind)) this.sheet.dataset.artifactKind = kind;
			else delete this.sheet.dataset.artifactKind;
			this.sheet.style.maskImage = `url("${this.strips.get(kind)!.url}")`;
			this.sheet.style.height = `${chatDotRows(kind) * 100}%`;
		}
		return this.sheet;
	}

	private play(activity: ChatDotActivity, phase: DotPhase, still = false): void {
		this.animation?.cancel();
		this.animation = undefined;
		this.segment = { activity, phase };

		const kind = phase === 'grow' ? 'blocked' : activity;
		const sheet = this.mountStrip(kind);
		const rows = chatDotRows(kind);
		const timing = chatDotFrames[kind];
		const pose = (frame: number) => `translateY(${-100 * frame / rows}%)`;
		sheet.classList.toggle('blocked', activity === 'blocked' && phase !== 'grow' && phase !== 'exit');
		this.host.classList.toggle('still', still);
		sheet.style.transform = pose(timing.enter + timing.rest);
		const frames = phase === 'grow' ? chatDotGrow : timing[phase];
		if (still || frames === 1) return;

		const start = phase === 'enter' ? 0 : phase === 'loop' ? timing.enter : phase === 'exit' ? timing.enter + timing.loop : rows - chatDotGrow;
		const animation = sheet.animate({ transform: [pose(start), pose(start + frames - 1)] }, {
			id: `${activity}.${phase}`, duration: frames * chatDotFrameDuration, fill: 'forwards',
			easing: `steps(${frames}, jump-none)`, iterations: phase === 'loop' ? Infinity : 1,
		});
		animation.currentTime = 0;
		alignChatDotAnimation(animation, sheet.ownerDocument);
		this.animation = animation;
		animation.onfinish = () => {
			if (animation === this.animation) this.advance();
		};
	}
}
