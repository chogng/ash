import { h } from '../../../../../../base/browser/dom.js';
import { observeIntersection } from '../../../../../../base/browser/observer.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import type { IChatWorkingProgress } from '../../../common/model/chatViewModel.js';
import { ChatLiveResponseStats } from '../chatLiveResponseStats.js';
import { ChatWorkingLogo } from '../chatWorkingLogo.js';
import './media/chatProgressContentPart.css';

export function activityLabel(activity: IChatWorkingProgress['activity']): string {
	switch (activity) {
		case 'working': return localize('chat.progress.working', 'Working');
		case 'thinking': return localize('chat.progress.thinking', 'Thinking');
		case 'searching': return localize('chat.progress.searching', 'Searching');
		case 'reading': return localize('chat.progress.reading', 'Reading');
		case 'writing': return localize('chat.progress.writing', 'Editing');
		case 'running': return localize('chat.progress.running', 'Running');
		case 'approval': return localize('chat.progress.approval', 'Waiting for approval');
		case 'input': return localize('chat.progress.input', 'Waiting for input');
		case 'docs': return localize('chat.progress.docs', 'Writing document');
		case 'sheet': return localize('chat.progress.sheet', 'Updating sheet');
		case 'data': return localize('chat.progress.data', 'Updating chart');
		case 'slides': return localize('chat.progress.slides', 'Updating slides');
		case 'design': return localize('chat.progress.design', 'Updating design');
		case 'whiteboard': return localize('chat.progress.whiteboard', 'Updating whiteboard');
		case 'motion': return localize('chat.progress.motion', 'Updating motion');
	}
}

/** Shows active Turn progress and keeps it visible while the transcript is scrolled away. */
export class ChatWorkingProgressContentPart extends Disposable {
	readonly domNode: HTMLElement;
	private readonly sticky: HTMLElement;
	private readonly logo: ChatWorkingLogo;
	private readonly label: HTMLElement;
	private outsideViewport = false;
	private visible = false;
	private working: IChatWorkingProgress | undefined;
	private readonly stats?: ChatLiveResponseStats;
	private readonly row: HTMLElement;

	constructor(transcript: HTMLElement, overlayHost: HTMLElement, scrollRoot: HTMLElement, sessions: boolean, @IInstantiationService instantiationService: IInstantiationService) {
		super();
		const document = transcript.ownerDocument;
		this.logo = this._register(instantiationService.createInstance(ChatWorkingLogo, document));
		this.label = h(document, 'span', { className: 'ash-chat-progress-label' });
		this.domNode = h(document, 'div', { className: 'ash-chat-transcript-working' });
		this.row = this.domNode;
		if (sessions) {
			this.stats = this._register(new ChatLiveResponseStats(document));
			this.domNode.classList.add('ash-chat-progress-anchor');
			this.row = h(document, 'div', { className: 'ash-chat-progress-row' });
			this.domNode.append(this.row);
		}
		this.row.append(this.logo.domNode, this.label);
		if (this.stats) this.row.append(this.stats.element);
		this.sticky = h(document, 'div', {
			className: 'ash-chat-transcript-working ash-chat-transcript-working-sticky',
			// Only the IDE has a duplicate label. In Agents the entire row moves here.
			attributes: sessions ? { 'aria-live': 'polite', hidden: '' } : { 'aria-hidden': 'true', hidden: '' },
		});
		transcript.append(this.domNode);
		overlayHost.append(this.sticky);
		this._register(toDisposable(() => { this.domNode.remove(); this.sticky.remove(); }));
		this._register(observeIntersection(this.domNode, entry => {
			this.outsideViewport = !entry.isIntersecting && entry.boundingClientRect.height > 0 && !!entry.rootBounds?.height;
			this.updateVisibility();
		}, { root: scrollRoot }));
	}

	setWorking(working: IChatWorkingProgress | undefined): void {
		if (this.working === working || (!this.stats && !!this.working === !!working)) return;
		this.working = working;
		this.domNode.hidden = !working;
		if (this.stats) {
			const activity = working?.activity;
			const waiting = activity === 'approval' || activity === 'input';
			this.logo.setActive(!!working, waiting ? 'blocked' : activity);
			this.row.dataset.activity = activity ?? '';
			this.label.textContent = activity ? activityLabel(activity) : '';
			this.stats.setProgress(this.visible ? working : undefined);
			if (!working) this.stats.element.textContent = '';
		} else {
			this.logo.setActive(!!working);
			const text = working ? localize('chat.transcript.working', 'Working on your request…') : '';
			this.label.textContent = text;
			this.sticky.textContent = text;
		}
		if (!working) this.outsideViewport = false;
		this.updateVisibility();
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		this.stats?.setProgress(visible ? this.working : undefined);
		this.updateVisibility();
	}

	private updateVisibility(): void {
		this.logo.setVisible(this.visible && !!this.working);
		this.sticky.hidden = !this.visible || !this.working || !this.outsideViewport;
		if (this.stats) {
			const host = this.sticky.hidden ? this.domNode : this.sticky;
			if (this.row.parentElement !== host) host.append(this.row);
		}
	}
}
