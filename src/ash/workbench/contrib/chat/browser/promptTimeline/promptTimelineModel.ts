export interface PromptTimelinePrompt {
	readonly id: string;
	readonly text: string;
}

export interface PromptTick {
	readonly prompt: PromptTimelinePrompt;
	readonly position: number;
}

/** Derives navigation from transcript positions, including rows outside the render window. */
export class PromptTimelineModel<T extends PromptTimelinePrompt = PromptTimelinePrompt> {
	constructor(
		readonly prompts: readonly T[],
		private readonly getTop: (id: string) => number,
	) { }

	ticks(viewport: HTMLElement): PromptTick[] {
		return this.prompts.map(prompt => ({
			prompt,
			position: Math.min(1, Math.max(0, this.getTop(prompt.id) / Math.max(1, viewport.scrollHeight))),
		}));
	}
}
