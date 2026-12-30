import { Event } from '../../../base/common/event.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { localize } from '../../../nls.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { appServerRequest } from '../../agentHost/browser/appServerRequest.js';
import { AppServerRemoteError } from '../../agentHost/common/appServerError.js';
import type { ILearningService, LearningAction, LearningQuery, LearningSpace, LearningView, LearningVote } from '../common/learningService.js';

export class AppServerLearningService implements ILearningService {
	declare readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;

	constructor(private readonly client: AppServerProtocolClient) {
		this.onDidChange = Event.any<void>(
			(listener, owner) => client.onNotification(event => {
				switch (event.method) {
					case 'learning/changed':
					case 'project/changed':
					case 'config/changed':
					case 'memory/changed': listener.call(owner); break;
				}
			}),
			(listener, owner) => client.onStateChange(state => { if (state === 'ready') listener.call(owner); }),
		);
	}

	read(space: LearningSpace, query: LearningQuery = {}): Promise<LearningView> {
		return appServerRequest(this.client, 'learning/read', {
			space, query: query.query ?? '', page: query.page ?? null, revision: query.revision ?? null, offset: query.offset ?? 0,
		}).catch(explain);
	}

	write(space: LearningSpace, expectedRevision: number, action: LearningAction): Promise<{ page: string | null; revision: number; }> {
		return appServerRequest(this.client, 'learning/write', {
			space, expectedRevision, commandId: generateUuid(), action,
		}).catch(explain);
	}

	async feedback(target: { sessionId: string; threadId: string; turnId: string; itemId: string; }, vote: LearningVote): Promise<void> {
		await appServerRequest(this.client, 'learning/feedback', {
			session: target.sessionId, thread: target.threadId, turn: target.turnId, item: target.itemId, vote, commandId: generateUuid(),
		});
	}
}

function explain(error: unknown): never {
	if (error instanceof AppServerRemoteError) {
		if (error.code === -32012) throw new Error(localize('learning.conflict', 'The entry changed or the title is already in use. Refresh and check the latest version.'));
		if (error.code === -32602) throw new Error(localize('learning.unavailable', 'Check the selected project and entry. The requested change is unavailable.'));
	}
	throw error;
}
