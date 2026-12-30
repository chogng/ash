import './media/sessionStatusIcon.css';
import type { SessionListState } from './views/sessionsListCommon.js';

/** Renders the status dot on a host's ::before, leaving its content and accessible name intact. */
export class SessionStatusIcon {
	constructor(readonly container: HTMLElement) {
		container.classList.add('ash-session-state');
	}

	setStatus(state: SessionListState): void {
		if (this.container.dataset.sessionState !== state) {
			this.container.dataset.sessionState = state;
		}
	}

	reset(): void {
		delete this.container.dataset.sessionState;
	}
}
