import '../../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ChatMarkdownRichContentBuilder } from '../../../common/model/chatMarkdownRichContent.js';
import type { IChatListItem } from '../../../common/model/chatViewModel.js';
import { ChatFindModel, MAX_FIND_MATCHES, type IChatFindOptions } from '../../../browser/widget/chatFind/chatFindModel.js';

const defaults: IChatFindOptions = { isRegex: false, matchCase: false, wholeWord: false };
const item = (id: string, type: IChatListItem['type'], text: string): IChatListItem => ({ id, type, text, transient: false });

suite('ChatFindModel', () => {
	test('searches message text, visible Markdown labels, complete code and voice without indexing evidence or destinations', () => {
		const items = [
			item('request', 'userMessage', 'Needle question'),
			item('reply', 'agentMessage', '**Needle** and [visible](https://needle.invalid)\n\n```ts\nconst needle = 42;\n```'),
			item('reasoning', 'reasoning', 'needle private'), item('tool', 'toolCall', 'needle tool'),
			item('voice', 'voiceTranscript', 'spoken needle'),
		];
		using model = new ChatFindModel(() => items);
		model.setQuery('needle', defaults);
		assert.deepEqual(model.matches.map(match => [match.itemId, match.codeBlockIndex, match.text]), [
			['voice', undefined, 'needle'], ['reply', 0, 'needle'], ['reply', undefined, 'Needle'], ['request', undefined, 'Needle'],
		]);
		model.setQuery('needle.invalid', defaults);
		assert.deepEqual(model.matches, []);
	});

	test('does not search Markdown syntax and keeps inline labels readable', () => {
		using model = new ChatFindModel(() => [item('reply', 'agentMessage', '**bold** hello [world](https://hidden.invalid)\n\n- nested **label**')]);
		model.setQuery('hello world', defaults);
		assert.equal(model.matches.length, 1);
		model.setQuery('nested label', defaults);
		assert.equal(model.matches.length, 1);
		model.setQuery('**', defaults);
		assert.equal(model.matches.length, 0);
	});

	test('supports case, Unicode word boundaries, regex, and literal metacharacters', () => {
		using model = new ChatFindModel(() => [item('request', 'userMessage', 'cat CAT scatter cat_ a.b 中文测试')]);
		model.setQuery('cat', { ...defaults, matchCase: true, wholeWord: true });
		assert.deepEqual(model.matches.map(match => match.text), ['cat']);
		model.setQuery('cat', { ...defaults, wholeWord: true });
		assert.deepEqual(model.matches.map(match => match.text), ['CAT', 'cat']);
		model.setQuery('a.b', defaults);
		assert.deepEqual(model.matches.map(match => match.text), ['a.b']);
		model.setQuery('c[a-z]+', { ...defaults, isRegex: true, matchCase: true });
		assert.deepEqual(model.matches.map(match => match.text), ['cat', 'catter', 'cat']);
		model.setQuery('中文', defaults);
		assert.equal(model.matches.length, 1);
	});

	test('invalid and zero-width expressions do not throw or loop', () => {
		using model = new ChatFindModel(() => [item('request', 'userMessage', '😀 a')]);
		model.setQuery('[', { ...defaults, isRegex: true });
		assert.equal(model.isInvalidRegex, true);
		assert.equal(model.matches.length, 0);
		model.setQuery('(?:)', { ...defaults, isRegex: true });
		assert.equal(model.isInvalidRegex, false);
		assert.equal(model.matches.length, 0);
		model.setQuery('a', defaults);
		assert.equal(model.matches.length, 1);
	});

	test('navigation wraps and starts at the current reading row', () => {
		const items = [item('old', 'userMessage', 'term'), item('reading', 'agentMessage', 'term term'),
		item('gap', 'userMessage', 'unrelated'), item('latest', 'agentMessage', 'term')];
		let anchor = 'reading';
		using model = new ChatFindModel(() => items, () => anchor);
		model.setQuery('term', defaults);
		assert.equal(model.activeIndex, 1);
		assert.equal(model.activeMatch?.start, 5);
		assert.equal(model.next()?.start, 0);
		assert.equal(model.next()?.itemId, 'old');
		assert.equal(model.next()?.itemId, 'latest');
		assert.equal(model.previous()?.itemId, 'old');
		anchor = 'gap';
		model.setQuery('ter', defaults);
		assert.equal(model.activeMatch?.itemId, 'reading');
	});

	test('streaming, corrections and prepended history retain a surviving match and retire removed rows', () => {
		let items = [item('live', 'agentMessage', 'first term')];
		using model = new ChatFindModel(() => items);
		model.setQuery('term', defaults);
		items = [item('older', 'userMessage', 'term'), item('live', 'agentMessage', 'first term then term')];
		model.recompute();
		assert.equal(model.activeIndex, 1);
		assert.equal(model.activeMatch?.start, 6);
		items = [item('live', 'agentMessage', 'corrected')];
		model.recompute();
		assert.deepEqual(model.matches, []);
	});

	test('refreshes rich content matches when the same reply keeps its Markdown marker', () => {
		const richReply = (label: string): IChatListItem => {
			const builder = new ChatMarkdownRichContentBuilder('');
			const text = builder.add({ kind: 'textLiteral', label, block: false });
			return { ...item('reply', 'agentMessage', text), markdown: { supportHtml: true, richContent: builder.content } };
		};
		let reply = richReply('old label and old label');
		using model = new ChatFindModel(() => [reply]);
		model.setQuery('old label', defaults);
		assert.equal(model.matches.length, 2);

		const updated = richReply('new label');
		assert.equal(updated.text, reply.text);
		reply = updated;
		model.recompute();
		assert.equal(model.matches.length, 0);
		model.setQuery('new label', defaults);
		assert.deepEqual(model.matches.map(match => match.text), ['new label']);
	});

	test('caps matches and releases the derived index while Find is closed', () => {
		using model = new ChatFindModel(() => [item('many', 'userMessage', 'a '.repeat(MAX_FIND_MATCHES + 2))]);
		model.setQuery('a', defaults);
		assert.equal(model.matches.length, MAX_FIND_MATCHES);
		assert.equal(model.isTruncated, true);
		assert.equal(model.activeMatch?.occurrenceIndex, MAX_FIND_MATCHES + 1);
		assert.equal(model.matches.at(-1)?.occurrenceIndex, 2);
		model.next();
		model.suspend();
		assert.equal(model.query, 'a');
		assert.equal(model.activeIndex, -1);
		assert.equal(model.isTruncated, false);
		assert.equal(model.matches.length, 0);
		model.recompute();
		assert.equal(model.activeIndex, 1);
	});

	test('bounds the forward scan for a single long message', () => {
		using model = new ChatFindModel(() => [item('long', 'userMessage', 'x'.repeat(100_001))]);
		model.setQuery('x', defaults);
		assert.equal(model.isTruncated, true);
		assert.equal(model.matches.length, MAX_FIND_MATCHES);
		assert.equal(model.activeMatch?.start, 99_999);
	});
});
