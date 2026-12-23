/** Use the same rounded 30 fps interval in both directions. Multiplying time by fps can skip a seam. */
export const chatDotFrameDuration = 100 / 3;

/** Each strip contains entry, loop and exit in order. Positions are zero-based frames. */
const chatCoreDotFrames = {
	working: { enter: 16, loop: 40, exit: 14, rest: 38, seams: [] },
	thinking: { enter: 16, loop: 110, exit: 15, rest: 95, seams: [54] },
	searching: { enter: 16, loop: 20, exit: 14, rest: 4, seams: [] },
	reading: { enter: 21, loop: 60, exit: 19, rest: 44, seams: [] },
	writing: { enter: 31, loop: 60, exit: 14, rest: 36, seams: [] },
	running: { enter: 16, loop: 75, exit: 9, rest: 74, seams: [18, 37, 56] },
	blocked: { enter: 16, loop: 1, exit: 16, rest: 0, seams: [] },
} as const;

/** Native Artifact strips share the same 30 fps cadence and center-dot seam, loaded on demand. */
const chatArtifactDotFrames = {
	docs: { enter: 16, loop: 62, exit: 12, rest: 24, seams: [] },
	// At frame 27 the grid is full and the bars are tall. Both exits start at the loop's initial pose.
	sheet: { enter: 16, loop: 54, exit: 14, rest: 30, seams: [] },
	data: { enter: 16, loop: 54, exit: 14, rest: 18, seams: [] },
	slides: { enter: 16, loop: 56, exit: 14, rest: 8, seams: [28] },
	design: { enter: 16, loop: 60, exit: 14, rest: 30, seams: [30] },
	whiteboard: { enter: 16, loop: 58, exit: 14, rest: 34, seams: [] },
	motion: { enter: 16, loop: 56, exit: 14, rest: 24, seams: [28] },
} as const;

export const chatDotFrames = { ...chatCoreDotFrames, ...chatArtifactDotFrames };
export type ChatDotActivity = keyof typeof chatDotFrames;
export type ChatArtifactDotActivity = keyof typeof chatArtifactDotFrames;
export const chatArtifactDotKinds = Object.keys(chatArtifactDotFrames) as ChatArtifactDotActivity[];
/** The shared opening frames follow the waiting dot's exit. */
export const chatDotGrow = 10;

export function isChatArtifactDotActivity(activity: ChatDotActivity): activity is ChatArtifactDotActivity {
	return activity in chatArtifactDotFrames;
}

export function chatDotRows(activity: ChatDotActivity): number {
	const { enter, loop, exit } = chatDotFrames[activity];
	return enter + loop + exit + (activity === 'blocked' ? chatDotGrow : 0);
}

export function chatDotUrl(activity: ChatDotActivity): string {
	switch (activity) {
		case 'working': return new URL('./media/chatWorkingDots/working.webp?no-inline', import.meta.url).href;
		case 'thinking': return new URL('./media/chatWorkingDots/thinking.webp?no-inline', import.meta.url).href;
		case 'searching': return new URL('./media/chatWorkingDots/searching.webp?no-inline', import.meta.url).href;
		case 'reading': return new URL('./media/chatWorkingDots/reading.webp?no-inline', import.meta.url).href;
		case 'writing': return new URL('./media/chatWorkingDots/writing.webp?no-inline', import.meta.url).href;
		case 'running': return new URL('./media/chatWorkingDots/running.webp?no-inline', import.meta.url).href;
		case 'blocked': return new URL('./media/chatWorkingDots/blocked.webp?no-inline', import.meta.url).href;
		case 'docs': return new URL('./media/chatArtifactDots/docs.webp?no-inline', import.meta.url).href;
		case 'sheet': return new URL('./media/chatArtifactDots/sheet.webp?no-inline', import.meta.url).href;
		case 'data': return new URL('./media/chatArtifactDots/data.webp?no-inline', import.meta.url).href;
		case 'slides': return new URL('./media/chatArtifactDots/slides.webp?no-inline', import.meta.url).href;
		case 'design': return new URL('./media/chatArtifactDots/design.webp?no-inline', import.meta.url).href;
		case 'whiteboard': return new URL('./media/chatArtifactDots/whiteboard.webp?no-inline', import.meta.url).href;
		case 'motion': return new URL('./media/chatArtifactDots/motion.webp?no-inline', import.meta.url).href;
	}
}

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
