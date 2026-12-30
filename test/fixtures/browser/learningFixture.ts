import { Emitter, Event } from '../../../src/ash/base/common/event.js';
import type { ILearningService, LearningPage, LearningSummary, LearningView } from '../../../src/ash/platform/learning/common/learningService.js';
import { decodeAppServerRequestParams, decodeAppServerResult } from '../../../.build/protocol/typescript/AppServerProtocolDecoder.js';
import type { AppServerProtocolClient } from '../../../src/ash/platform/agentHost/browser/appServerProtocolClient.js';
import { AppServerLearningService } from '../../../src/ash/platform/learning/browser/appServerLearningService.js';

function skillReview(): LearningPage {
	const current: LearningSummary = {
		id: 'launch', title: 'release-review', collection: '', revision: 2, updatedAt: 1782000000000,
		kind: 'skill', owner: 'user', status: 'enabled', pending: true,
	};
	const content = {
		origin: null, description: 'Review release announcements before publication.', links: [], sources: [],
		body: 'Compare the draft with the changelog. Flag missing updates.', reason: '', evaluation: null,
	};
	return {
		summary: current, history: [current], content, sharedWith: [], vote: null,
		impact: { exposures: 9, citations: 0, applied: 5, helpful: 3, harmful: 1, corrections: 1 },
		suggestion: {
			...content, reason: 'Two launch reviews also checked dates and owners.',
			body: 'Check the changelog, confirm dates and owners, then flag missing updates.',
			evaluation: {
				model: 'local/test', passed: true,
				checks: [
					{ request: 'Review the June release announcement', shouldTrigger: true, criterion: 'Check the launch date and owner.', triggered: true, previousTriggered: true, baseline: false, previous: false, candidate: true, reason: 'The updated method caught a missing owner.' },
					{ request: 'Write a welcome message', shouldTrigger: false, criterion: 'Skip release checks.', triggered: false, previousTriggered: false, baseline: true, previous: true, candidate: true, reason: 'The method stayed inactive.' },
					{ request: 'Review a changelog summary', shouldTrigger: true, criterion: 'Find missing items.', triggered: true, previousTriggered: true, baseline: false, previous: true, candidate: true, reason: 'Both versions flagged the omission.' },
				],
			},
		},
	};
}

// A synthetic local profile for the disconnected browser workbench. Authorization,
// scheduling, persistence and evaluation are exercised by App Server and domain tests.
export function createLearningFixture(): ILearningService {
	const changed = new Emitter<void>();
	window.addEventListener('pagehide', () => changed.dispose(), { once: true });
	let policy = { organize: false, suggestSkills: false, recall: false, maintainMemory: false, dailyCalls: 12, idleMinutes: 30 };
	let policyRevision = 0;
	let page: LearningPage | undefined;
	let method = skillReview();
	const profile: ILearningService = {
		_serviceBrand: undefined,
		onDidChange: changed.event,
		async read(space, query): Promise<LearningView> {
			const personal = space.mode === 'chat' && !space.project;
			const selected = personal ? page : space.mode === 'code' && space.project === 'backend' ? method : undefined;
			const match = selected?.summary.title.toLowerCase().includes((query?.query ?? '').toLowerCase());
			const pages = selected && match ? [selected.summary] : [];
			return {
				pages, total: pages.length, page: selected && query?.page === selected.summary.id ? selected : null,
				connected: [], projects: [{ mode: 'chat', id: 'chat-project', name: 'Chat project' }, { mode: 'code', id: 'backend', name: 'Backend' }],
				policy, policyRevision, activity: [], memoryReady: space.mode === 'code' ? false : null, queued: 0, running: false, callsToday: 0,
				metrics: { completed: 0, retrieved: 0, exposures: 0, applied: 0, citations: 0, corrections: 0, helpful: 0, harmful: 0, unknown: 0, up: 0, down: 0 },
			};
		},
		async write(space, expected, action) {
			if (space.mode === 'code' && space.project === 'backend' && 'id' in action && action.id === method.summary.id) {
				if (expected !== method.summary.revision || (action.type !== 'accept' && action.type !== 'archive')) throw new Error('Unexpected method change');
				const summary = { ...method.summary, pending: false, revision: expected + 1, status: action.type === 'archive' ? 'archived' as const : 'enabled' as const };
				method = { ...method, summary, suggestion: null, content: method.suggestion ?? method.content, history: [summary, ...method.history] };
				changed.fire();
				return { page: method.summary.id, revision: summary.revision };
			}
			if (space.mode !== 'chat' || space.project) throw new Error('Unexpected destination');
			if (action.type === 'configure' && expected === policyRevision) {
				policy = action.policy;
				changed.fire();
				return { page: null, revision: ++policyRevision };
			}
			if (action.type !== 'save' || expected !== 0 || page) throw new Error('Unexpected knowledge action');
			const summary: LearningSummary = {
				id: 'brand', collection: action.collection, title: action.title, revision: 1, updatedAt: 1800000000000,
				kind: 'page', status: 'current', owner: 'user', pending: false,
			};
			page = {
				impact: { exposures: 0, citations: 0, applied: 0, helpful: 0, harmful: 0, corrections: 0 },
				summary, sharedWith: [], history: [summary], vote: null, suggestion: null,
				content: { body: action.body, reason: '', description: '', evaluation: null, links: [], sources: [], origin: action.origin },
			};
			changed.fire();
			return { page: summary.id, revision: 1 };
		},
		async feedback() { throw new Error('Unexpected response vote'); },
	};
	return new AppServerLearningService({
		onNotification: Event.map(changed.event, () => ({ method: 'learning/changed', params: {} })),
		onStateChange: Event.None,
		async request({ method }: { method: 'learning/read' | 'learning/write' }, params: unknown) {
			if (method === 'learning/read') {
				const { space, page, revision, query, offset } = decodeAppServerRequestParams(method, params);
				return decodeAppServerResult(method, await profile.read(space, { page: page ?? undefined, revision: revision ?? undefined, query, offset }));
			}
			const { space, expectedRevision, action } = decodeAppServerRequestParams(method, params);
			return decodeAppServerResult(method, await profile.write(space, expectedRevision, action));
		},
	} as unknown as AppServerProtocolClient);
}
