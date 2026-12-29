import type { ResourceCommentThread } from '../../../../platform/comments/common/comments.js';

/** The owner supplies a stable key and a human-readable description of the current anchor. */
export interface CommentTarget {
	readonly id: string;
	readonly label: string;
	readonly detail?: string;
	readonly thread?: ResourceCommentThread;
	readonly readOnly?: boolean;
	readonly anchorRemoved?: boolean;
	readonly messageLabel?: (index: number) => string;
	readonly resume?: () => void;
}

export function commentDraft(title: string, targets: readonly CommentTarget[]): string {
	const sections = targets.flatMap(({ label, detail, thread }) => thread?.messages.length
		? [[label, detail, ...thread.messages.map(message => message.body)].filter(Boolean).join('\n')] : []);
	return sections.length ? [title, ...sections].filter(Boolean).join('\n\n') + '\n' : '';
}
