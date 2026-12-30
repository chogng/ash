import type { IDisposable } from '../../../../../base/common/lifecycle.js';
import type { IObservable } from '../../../../../base/common/observable.js';
import { createServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';
import type { IChatListItem } from '../../../chat/common/model/chatViewModel.js';

export const IConversationTaskResults = createServiceIdentifier<IConversationTaskResults>('conversationTaskResults');

/** The Agent Window can supply asynchronous results to each open Chat or Code pane. */
export interface IConversationTaskResults {
	readonly _serviceBrand: undefined;
	readonly workerSessions: IObservable<ReadonlySet<string>>;
	watch(sessionId: string, threadId: string, receive: (results: readonly IChatListItem[]) => void): IDisposable;
}
