import type { IOpenSessionOptions } from '../sessionsService.js';
import type { ISessionComposerState } from '../../../../services/sessions/common/session.js';

export interface IPendingSessionItem {
	readonly pendingSession: true;
	readonly kind: 'draft';
	readonly id: string;
	readonly title: string;
	readonly draft: ISessionComposerState;
	open(options?: IOpenSessionOptions): Promise<void>;
}

export interface IPendingSessionSection {
	readonly id: 'drafts';
	readonly label: string;
	readonly items: readonly IPendingSessionItem[];
}
