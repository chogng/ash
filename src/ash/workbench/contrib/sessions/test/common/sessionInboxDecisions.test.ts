import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { URI } from '../../../../../base/common/uri.js';
import { buildInboxDecisionsRequest, getInboxDecisionReason, getInboxPrioritiesFile, parseInboxFocusAreas, readInboxDecision } from '../../common/sessionInboxDecisions.js';

suite('Session inbox decision contract', () => {
	test('keeps nested notes with their priority and ignores example headings', () => {
		assert.equal(getInboxPrioritiesFile(URI.parse('file:///profile')).path, '/profile/inbox.md');
		const text = '# Roadmap\r\n<!-- ## Example -->\r\n## Release ##\r\n### Checks\r\n~~~\r\n## Sample\r\n~~~\r\n## Docs';
		assert.deepEqual(parseInboxFocusAreas(text), [
			{ name: 'Release', description: '### Checks\n~~~\n## Sample\n~~~' },
			{ name: 'Docs', description: '' },
		]);
		const many = parseInboxFocusAreas(('# ' + 'x'.repeat(120) + '\n' + 'y'.repeat(550) + '\n').repeat(12));
		assert.deepEqual([many.length, many[0].name.length, many[0].description.length], [10, 100, 500]);
	});

	test('uses only the response ending for needsYou and preserves independent priority questions', () => {
		const build = (lastMessage: string, areas = parseInboxFocusAreas('')) =>
			buildInboxDecisionsRequest({ title: 'Deploy?', lastMessage }, { needsYou: true, areas });
		assert.equal(build('Ready?\nAlready deployed.'), undefined);
		assert.equal(build('Done.', parseInboxFocusAreas('# Release'))?.questions[0].name, 'focusArea');
		const request = build('x'.repeat(4100) + '**继续吗？**');
		assert.equal(request?.questions[0].name, 'needsYou');
		assert.equal(request?.timeoutMs, 10000);
		assert.ok(request?.context.kind === 'json' && !Array.isArray(request.context.value));
		assert.equal(request.context.value.lastMessage, '…' + ('x'.repeat(4100) + '**继续吗？**').slice(-4000));
	});

	test('requires a unique confident choice and accepts the exact cutoffs', () => {
		const read = (probability: number, confidence: number, tied = false, value = '0') => readInboxDecision({
			model: 'test', answers: [
				{ name: 'needsYou', kind: 'boolean', probability },
				{ name: 'focusArea', kind: 'choice', confidence, tied, value, probabilities: [] },
			],
		}, [{ name: 'Release', description: '' }]);
		assert.deepEqual(read(0.7, 0.6), { needsYou: true, focusArea: 'Release' });
		assert.equal(getInboxDecisionReason(read(0.69, 0.59)), undefined);
		assert.deepEqual(read(1, 1, true), { needsYou: true });
		assert.deepEqual(read(0, 1, false, 'none'), { needsYou: false });
		assert.ok(getInboxDecisionReason(read(1, 1))?.includes('Release'));
	});
});
