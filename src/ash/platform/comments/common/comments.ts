import { isRecord } from '../../../base/common/types.js';
import { isUUID } from '../../../base/common/uuid.js';

export const commentMaxLength = 8000;

export interface ResourceComment {
	readonly id: string;
	readonly body: string;
	readonly createdAt: number;
}

export interface ResourceCommentThread {
	readonly messages: readonly ResourceComment[];
	readonly resolved?: boolean;
}

export function isCommentList(value: unknown): value is readonly ResourceComment[] {
	if (!Array.isArray(value)) return false;
	const seen = new Set<string>();
	return value.every(item => {
		if (!isRecord(item) || Object.keys(item).length !== 3 || typeof item.id !== 'string' || !isUUID(item.id) || seen.has(item.id)
			|| typeof item.body !== 'string' || !item.body.trim() || item.body.length > commentMaxLength
			|| typeof item.createdAt !== 'number' || !Number.isSafeInteger(item.createdAt) || !Number.isFinite(new Date(item.createdAt).getTime())) return false;
		seen.add(item.id);
		return true;
	});
}

export function isCommentThread(value: unknown): value is ResourceCommentThread {
	return isRecord(value) && isCommentList(value.messages) && value.messages.length > 0
		&& (value.resolved === undefined || typeof value.resolved === 'boolean');
}
