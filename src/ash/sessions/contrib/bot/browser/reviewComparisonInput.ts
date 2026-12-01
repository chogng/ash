import { URI } from '../../../../base/common/uri.js';
import type { CodeReviewTarget } from '../../codeReview/browser/codeReviewService.js';

export const reviewComparisonScheme = 'ash-code-review';

export function reviewComparisonResource(target?: CodeReviewTarget, snapshot?: string): URI {
	const query = new URLSearchParams();
	if (target) query.set('thread', target.threadId);
	if (snapshot) query.set('review', snapshot);
	return URI.from({ scheme: reviewComparisonScheme, path: target ? `/${target.sessionId}` : '/', query: query.toString() });
}

export function readReviewComparisonTarget(resource: URI): CodeReviewTarget | undefined {
	const sessionId = resource.path.slice(1);
	const threadId = new URLSearchParams(resource.query).get('thread');
	if (resource.scheme === reviewComparisonScheme && sessionId && !sessionId.includes('/') && threadId) {
		return { sessionId, threadId };
	}
	return undefined;
}

/** Removes the snapshot identity prefix from a file's display path. */
export function reviewComparisonFilePath(resource: URI): string {
	const prefix = resource.scheme === 'ash-thread-change' ? 3 : resource.scheme === 'ash-turn-diff' ? 2 : 1;
	return resource.path.split('/').slice(prefix).join('/');
}
