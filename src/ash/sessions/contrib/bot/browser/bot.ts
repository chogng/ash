import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { Icon } from '../../../../base/common/icon.js';
import { URI } from '../../../../base/common/uri.js';
import { localize2 } from '../../../../nls.js';
import type { INewChatViewOptions, NewChatView } from '../../chat/browser/chatView.js';
import type { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ChatAgent } from '../../../../workbench/services/chat/common/chatService.js';

export const botsResource = URI.from({ scheme: 'ash-bots', path: '/page' });
export const botsTitle = localize2('sessions.bots.title', 'Bots');

export interface IBotHost {
	readonly id: string;
	getChat(): NewChatView | undefined;
	runAction<T>(action: (isCurrent: () => boolean, token: CancellationToken) => Promise<T>, submission?: { readonly signal?: AbortSignal; }): Promise<T | undefined>;
}

export type BotSessionTarget = Awaited<ReturnType<ISessionsManagementService['resolveNewSessionTarget']>>;

export function botDraftId(id: string): string { return botsResource.with({ fragment: id }).toString(); }

export function botDraftSelection(id: string, title: string, providerId?: string): INewChatViewOptions['selection'] {
	return {
		kind: 'untitled', session: {
			untitledSessionId: botDraftId(id), kind: 'code', title, providerId,
			workspace: { type: 'current' }, model: undefined, agent: undefined,
		}
	};
}

export interface IBotEntry {
	readonly id: string;
	readonly title: string;
	readonly description: string;
	readonly icon: Icon;
	readonly avatar?: string;
	readonly collection?: boolean;
	readonly target: BotSessionTarget;
	readonly prompts?: readonly { readonly label: string; readonly text: string; }[];
	readonly agent?: ChatAgent;
}
