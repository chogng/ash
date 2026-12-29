import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import type { IChatWorkingProgress } from '../../common/model/chatViewModel.js';

function formatElapsedTime(ms: number): string {
	const seconds = Math.floor(ms / 1000);
	if (seconds < 60) return localize('chat.progress.seconds', '{0}s', seconds);
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return localize('chat.progress.minutes', '{0}m {1}s', minutes, seconds % 60);
	return localize('chat.progress.hours', '{0}h {1}m {2}s', Math.floor(minutes / 60), minutes % 60, seconds % 60);
}

/** Only the timer changes on a tick. The response owns the time spent awaiting confirmation. */
export class ChatLiveResponseStats extends Disposable {
	readonly element: HTMLElement;
	private readonly nextSecond = this._register(new RunOnceScheduler(() => this.update(), 1000));
	private progress: IChatWorkingProgress | undefined;
	private wakeAt: number | undefined;

	constructor(document: Document) {
		super();
		this.element = h(document, 'span', { attributes: { role: 'timer', 'aria-live': 'off' } });
		this._register(addDisposableListener(document, 'visibilitychange', () => this.update()));
	}

	setProgress(progress: IChatWorkingProgress | undefined, wakeAt?: number): void {
		this.wakeAt = wakeAt;
		this.progress = progress;
		this.update();
	}

	private update(): void {
		this.nextSecond.cancel();
		if (!this.progress || this.element.ownerDocument.hidden) return;
		if (this.wakeAt !== undefined) {
			const remaining = Math.max(0, this.wakeAt - Date.now());
			const text = localize('chat.persistent.remaining', '({0} remaining)', formatElapsedTime(Math.ceil(remaining / 1000) * 1000));
			if (this.element.textContent !== text) this.element.textContent = text;
			if (remaining > 0) this.nextSecond.schedule(remaining % 1000 || 1000);
			return;
		}
		const { startedAt, waitingSince } = this.progress;
		const elapsed = Math.max(0, (waitingSince ?? Date.now()) - startedAt);
		const text = formatElapsedTime(elapsed);
		if (this.element.textContent !== text) this.element.textContent = text;
		if (waitingSince === undefined) this.nextSecond.schedule(1000 - elapsed % 1000);
	}
}
