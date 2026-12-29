import type * as api from '../../../../../sdk/typescript/index.js';

// Keep this provider independent of the host's extension loader and command registration API.
export function createReview(v: typeof api, resource: api.Uri) {
	const controller = v.comments.createCommentController('verify', 'Verify');
	controller.options = { prompt: 'Review', placeHolder: 'Reply here' };
	controller.commentingRangeProvider = {
		provideCommentingRanges(document, token) {
			if (token.isCancellationRequested || document.uri.toString() !== resource.toString()) return [];
			return { ranges: [new v.Range(0, 0, 0, 5)], enableFileComments: true };
		},
	};
	const icon = v.Uri.joinPath(resource, '..', 'review.svg');
	const like = { label: 'Like', iconPath: icon.fsPath, count: 0, authorHasReacted: false };
	const message: api.Comment = {
		body: new v.MarkdownString('**Shared review**'), author: { name: 'Ada', iconPath: icon }, mode: v.CommentMode.Preview,
		contextValue: 'editable', reactions: [like],
	};
	const thread = controller.createCommentThread(v.Uri.file(resource.fsPath), new v.Range(0, 0, 0, 5), [message]);
	thread.canReply = { name: 'Reviewer', iconPath: v.Uri.parse('data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==') };
	thread.collapsibleState = v.CommentThreadCollapsibleState.Expanded;
	controller.reactionHandler = async (item, reaction) => {
		if (item !== message || reaction !== like) throw new Error('Lost reaction identity');
		like.count++;
		like.authorHasReacted = true;
		thread.comments = [...thread.comments];
	};
	function setMode(item: api.Comment, mode: api.CommentMode) {
		if (item !== message || !(item.body instanceof v.MarkdownString)) throw new Error('Lost comment identity or Markdown');
		item.mode = mode;
		thread.comments = [...thread.comments];
	}
	return {
		controller, thread,
		edit: (item: api.Comment) => setMode(item, v.CommentMode.Editing),
		save: (item: api.Comment) => setMode(item, v.CommentMode.Preview),
		reply({ thread: target, text }: api.CommentReply) {
			if (target !== thread && target.comments.length) throw new Error('Lost reply target');
			target.comments = [...target.comments, { body: text, author: { name: 'Reviewer' }, mode: v.CommentMode.Preview }];
		},
		resolve(target: api.CommentThread) {
			if (target !== thread) throw new Error('Lost thread identity');
			target.state = v.CommentThreadState.Resolved;
			target.canReply = false;
			target.label = 'Completed review';
		},
	};
}
