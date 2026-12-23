/** Use the same rounded 30 fps interval in both directions. Multiplying time by fps can skip a seam. */
export const chatDotFrameDuration = 100 / 3;

/** Each column contains entry, loop and exit in order. Positions are zero-based frames. */
export const chatDotFrames = {
	working: { enter: 16, loop: 40, exit: 14, rest: 38, seams: [] },
	thinking: { enter: 16, loop: 110, exit: 15, rest: 95, seams: [54] },
	searching: { enter: 16, loop: 20, exit: 14, rest: 4, seams: [] },
	reading: { enter: 21, loop: 60, exit: 19, rest: 44, seams: [] },
	writing: { enter: 31, loop: 60, exit: 14, rest: 36, seams: [] },
	running: { enter: 16, loop: 75, exit: 9, rest: 74, seams: [18, 37, 56] },
	blocked: { enter: 16, loop: 1, exit: 16, rest: 0, seams: [] },
} as const;
export type ChatDotActivity = keyof typeof chatDotFrames;
export const chatDotColumns = Object.keys(chatDotFrames) as ChatDotActivity[];
export const chatDotGrow = 10;
export const chatDotRows = Math.max(...Object.values(chatDotFrames).map(({ enter, loop, exit }) => enter + loop + exit));

/** Change direction at a matching pose. Leave 1½ frames for the compositor to apply a new end time. */
export function chatDotExitIteration(activity: ChatDotActivity, time: number): number {
	const { loop, seams } = chatDotFrames[activity];
	const frame = Math.max(0, time) / chatDotFrameDuration;
	const end = seams.find(seam => seam > frame % loop + 1.5) ?? loop;
	return Math.floor(frame / loop) + end / loop;
}

/** Align starts and resumes to the same three frames per 100 ms, allowing half a millisecond of jitter. */
export function alignChatDotAnimation(animation: Animation, ownerDocument: Document): void {
	void animation.ready.then(() => {
		if (animation.playState !== 'running') return;
		const origin = ownerDocument.defaultView?.performance.timeOrigin ?? 0;
		const offset = (origin % 100 + Number(animation.startTime) + 0.5) % chatDotFrameDuration - 0.5;
		if (offset > 0.5) animation.currentTime = Number(animation.currentTime) + offset;
	}, () => { /* The segment was cancelled before playback started. */ });
}

/** One bloom followed by a quiet hold, shared by live font playback and raster sampling. */
export const chatWorkingLogoDrawDuration = 2400;

export interface IChatWorkingLogoDrawArtwork {
	readonly font: string;
	readonly fontSize: number;
	readonly width: number;
	readonly height: number;
	readonly layers: readonly {
		readonly character: string;
		readonly origin: string;
		readonly keyframes: Keyframe[];
	}[];
}

/** Extend the existing titlebar bloom's CSS animations into a synchronized working loop. */
export function startChatWorkingLogoDraw(mark: HTMLElement): Animation[] {
	const animations = mark.getAnimations({ subtree: true });
	for (const animation of animations) {
		const effect = animation.effect as KeyframeEffect;
		const layer = effect.target as HTMLElement;
		const style = layer.ownerDocument.defaultView!.getComputedStyle(layer);
		const timing = effect.getTiming();
		if (typeof timing.duration !== 'number') continue;
		const keyframes = effect.getKeyframes().map(({ computedOffset, ...frame }) => {
			// Resolve the titlebar's petal variables once, while preserving font-relative geometry.
			for (const [property, value] of Object.entries(frame)) {
				if (typeof value !== 'string') continue;
				frame[property] = value.replace(/var\((--[\w-]+)(?:,\s*([^)]*))?\)/g,
					(_, name: string, fallback: string | undefined) => style.getPropertyValue(name).trim() || fallback || '0');
			}
			return { ...frame, offset: ((timing.delay ?? 0) + computedOffset * Number(timing.duration)) / chatWorkingLogoDrawDuration };
		});
		if (!keyframes.length) continue;
		keyframes.unshift({ ...keyframes[0], offset: 0 });
		keyframes.push({ ...keyframes.at(-1)!, offset: 1 });
		effect.setKeyframes(keyframes);
		effect.updateTiming({ delay: 0, duration: chatWorkingLogoDrawDuration, iterations: Infinity, fill: 'both', easing: 'linear' });
		animation.currentTime = 0;
		animation.play();
	}
	return animations;
}

/** Capture resolved font glyphs and effects, without keeping a consumer's DOM in the shared cache. */
export function captureChatWorkingLogoDraw(mark: HTMLElement, animations: readonly Animation[]): IChatWorkingLogoDrawArtwork {
	const style = mark.ownerDocument.defaultView!.getComputedStyle(mark);
	return {
		font: `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`,
		fontSize: parseFloat(style.fontSize),
		width: parseFloat(style.width), height: parseFloat(style.height),
		layers: animations.map(animation => {
			const effect = animation.effect as KeyframeEffect;
			const layer = effect.target as HTMLElement;
			return {
				character: layer.dataset.ashIconCharacter!,
				origin: layer.style.transformOrigin,
				keyframes: effect.getKeyframes(),
			};
		}),
	};
}
