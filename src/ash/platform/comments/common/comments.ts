import { isRecord } from '../../../base/common/types.js';
import { isUUID } from '../../../base/common/uuid.js';

export const commentMaxLength = 8000;

export const commentAuthorNameLimit = 128;

export interface CommentAuthor {
	readonly authorId: string;
	readonly authorName?: string;
}

export function isCommentAuthor(value: unknown): value is CommentAuthor {
	return isRecord(value) && typeof value.authorId === 'string' && isUUID(value.authorId)
		&& (value.authorName === undefined || typeof value.authorName === 'string' && !!value.authorName.trim()
			&& value.authorName.length <= commentAuthorNameLimit && !/[\p{Cc}]/u.test(value.authorName));
}

export interface ResourceComment extends Partial<CommentAuthor> {
	readonly id: string;
	readonly body: string;
	readonly createdAt: number;
}

export interface ResourceCommentThread {
	readonly messages: readonly ResourceComment[];
	readonly resolved?: boolean;
	/** Retain attribution if the first message was removed. Null denotes an anonymous original. */
	readonly startedBy?: CommentAuthor | null;
}

export function threadAuthor(thread: ResourceCommentThread): CommentAuthor | null {
	if (thread.startedBy !== undefined) return thread.startedBy;
	const message = thread.messages[0];
	return message?.authorId ? { authorId: message.authorId, authorName: message.authorName } : null;
}

export function isCommentList(value: unknown): value is readonly ResourceComment[] {
	if (!Array.isArray(value)) return false;
	const seen = new Set<string>();
	return value.every(item => {
		if (!isRecord(item) || Object.keys(item).some(key => !['id', 'body', 'createdAt', 'authorId', 'authorName'].includes(key))
			|| (item.authorId !== undefined || item.authorName !== undefined) && !isCommentAuthor(item)
			|| typeof item.id !== 'string' || !isUUID(item.id) || seen.has(item.id)
			|| typeof item.body !== 'string' || !item.body.trim() || item.body.length > commentMaxLength
			|| typeof item.createdAt !== 'number' || !Number.isSafeInteger(item.createdAt) || !Number.isFinite(new Date(item.createdAt).getTime())) return false;
		seen.add(item.id);
		return true;
	});
}

export function isCommentThread(value: unknown): value is ResourceCommentThread {
	return isRecord(value) && isCommentList(value.messages) && value.messages.length > 0
		&& (value.startedBy === undefined || value.startedBy === null || isCommentAuthor(value.startedBy))
		&& (value.resolved === undefined || typeof value.resolved === 'boolean');
}
