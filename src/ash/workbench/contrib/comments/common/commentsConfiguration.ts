export const COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING = 'comments.thread.experimental.style';

export const commentSettings = [
	COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING, 'comments.openView', 'comments.visible', 'comments.useRelativeTime',
	'comments.maxHeight', 'comments.collapseOnResolve', 'comments.thread.confirmOnCollapse',
] as const;

export type CommentThreadStyle = 'inline' | 'floating';
