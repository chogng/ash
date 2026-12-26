import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { autorun } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { computePullRequestIcon } from '../../../../common/chatPullRequest.js';
import { BlockedSessionReason, BlockedSessions } from '../../browser/blockedSessions.js';
import { createSession, SessionModel } from '../../common/sessionModel.js';

ensureNoDisposablesAreLeakedInTestSuite();

function session(status: 'working' | 'needsInput' | 'idle', archived = false) {
	return createSession({
		sessionId: 'session', title: 'Build', status: archived ? 'archived' : 'active', nextApprovalMode: 'manual',
		chats: [
			{ threadId: 'main', status: 'active', origin: { type: 'root' } },
			{
				threadId: 'fork', status: 'active', origin: { type: 'fork', parentThreadId: 'main', parentSequence: 1 },
				management: { status, statusChangedAtUnixMs: 1 }
			},
		],
	});
}

function failingRequest(number: number, headCommit: string) {
	const status = { hasFailingChecks: true };
	return {
		owner: 'owner', repo: 'repo', number, title: 'Build', headCommit, status,
		uri: URI.parse(`https://github.com/owner/repo/pull/${number}`),
		state: 'open' as const, icon: computePullRequestIcon('open', status),
	};
}

test('thread updates prioritize input, defer CI while working and clear archived alerts without a catalog event', () => {
	const current = SessionModel.from(session('working'), 'host');
	const model = new BlockedSessions({ sessions: [current], onDidChange: Event.None }, {
		onDidChange: Event.None, getSessionPullRequests: () => [failingRequest(1, 'head')],
	});
	let alerts: readonly string[] = [];
	using watch = autorun(reader => {
		alerts = model.blockedSessionsWithReasons.read(reader).map(item => `${item.threadId}:${item.reason}`);
	});
	assert.deepEqual(alerts, []);
	current.update(session('needsInput'));
	assert.deepEqual(alerts, [`fork:${BlockedSessionReason.NeedsInput}`]);
	current.update(session('idle'));
	assert.deepEqual(alerts, [`main:${BlockedSessionReason.FailingCI}`]);
	current.update(session('idle', true));
	assert.deepEqual(alerts, []);
});

test('CI occurrence survives pull request reordering and changes with a new head', () => {
	using changes = new Emitter<void>();
	const requests = [failingRequest(1, 'a'), failingRequest(2, 'b')];
	const model = new BlockedSessions({ sessions: [session('idle')], onDidChange: Event.None }, {
		onDidChange: changes.event, getSessionPullRequests: () => requests,
	});
	let occurrence: string | undefined;
	using watch = autorun(reader => { occurrence = model.blockedSessionsWithReasons.read(reader)[0]?.occurrenceId; });
	const first = occurrence;
	assert.ok(first);
	requests.reverse();
	changes.fire();
	assert.equal(occurrence, first);
	requests[0] = failingRequest(2, 'c');
	changes.fire();
	assert.notEqual(occurrence, first);
});
