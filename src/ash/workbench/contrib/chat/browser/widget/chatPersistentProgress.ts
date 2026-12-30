import { h } from '../../../../../base/browser/dom.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import type { PersistentProgress } from '../../common/model/chatPersistent.js';
import type { IChatWorkingProgress } from '../../common/model/chatViewModel.js';
import { activityLabel } from './chatContentParts/chatProgressContentPart.js';
import { ChatLiveResponseStats } from './chatLiveResponseStats.js';

export class ChatPersistentProgress extends Disposable {
	readonly element: HTMLElement;
	private readonly next: HTMLElement;
	private readonly label: HTMLElement;
	private readonly stats: ChatLiveResponseStats;

	constructor(document: Document) {
		super();
		this.element = h(document, 'div', { className: 'ash-chat-persistent' });
		this.next = h(document, 'div', { className: 'ash-chat-up-next' });
		const pill = h(document, 'div', { className: 'ash-chat-persistent-pill' });
		this.label = h(document, 'span', { attributes: { role: 'status' } });
		this.stats = this._register(new ChatLiveResponseStats(document));
		pill.append(this.label, this.stats.element);
		this.element.append(this.next, pill);
	}

	render(state: PersistentProgress | undefined, progress: IChatWorkingProgress | undefined): void {
		const sleep = state?.kind === 'sleeping' ? state : undefined;
		this.element.hidden = !state || !progress;
		this.next.hidden = !sleep?.status;
		this.next.textContent = sleep?.status ?? '';
		this.next.title = sleep?.summary ?? '';
		const label = sleep ? localize('chat.persistent.sleeping', 'Sleeping') : progress ? activityLabel(progress.activity) : '';
		if (this.label.textContent !== label) this.label.textContent = label;
		this.stats.element.hidden = !!sleep && sleep.wakeAt === undefined;
		this.stats.setProgress(state && !this.stats.element.hidden ? progress : undefined, sleep?.wakeAt);
	}
}
