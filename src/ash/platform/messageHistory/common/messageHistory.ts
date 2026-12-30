import { localize } from '../../../nls.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export type MessageHistoryKind = 'agent' | 'shell' | 'command';

export interface MessageHistorySubmission {
	readonly text: string;
	readonly kind: MessageHistoryKind;
	readonly threadId?: string;
	readonly scope?: string;
}

export interface MessageHistoryEntry extends MessageHistorySubmission {
	readonly id: string;
	readonly submittedAtMs: number;
}

export interface MessageHistoryQuery {
	readonly scope?: string;
	readonly before?: string;
	readonly text: string;
	readonly kind?: MessageHistoryKind;
	readonly limit: number;
}

export interface MessageHistoryPage {
	readonly entries: readonly MessageHistoryEntry[];
	readonly nextBefore?: string;
}

/** The host's local Profile owns input records independently of the execution environment. */
export interface IMessageHistoryService {
	readonly _serviceBrand: undefined;
	/** Whether this host supports the service, independent of the current connection state. */
	readonly isAvailable: boolean;
	/** Automatic recording is a no-op on hosts without a history store. */
	append(submission: MessageHistorySubmission): Promise<MessageHistoryEntry | undefined>;
	/** Navigation can return an empty page when the host has no store. Explicit reads report the missing store. */
	read(query: MessageHistoryQuery, purpose?: 'navigation'): Promise<MessageHistoryPage>;
	clear(): Promise<void>;
}

/** Hosts without profile history register NullMessageHistoryService. */
export const IMessageHistoryService = createServiceIdentifier<IMessageHistoryService>('messageHistoryService');

async function unavailable(): Promise<never> {
	throw new Error(localize('messageHistory.unavailable', 'Input history is unavailable on this connection.'));
}

export const NullMessageHistoryService: IMessageHistoryService = {
	_serviceBrand: undefined,
	isAvailable: false,
	append: async () => undefined,
	read: async (_query, purpose) => purpose === 'navigation' ? { entries: [] } : unavailable(),
	clear: unavailable,
};
