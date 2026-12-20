import { languagePackCatalog as chineseCatalog } from '../../../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { resetNlsResolver, setNlsMessages } from '../../../../../nls.js';
import { URI } from '../../../../../base/common/uri.js';
import { EditorInputSerializers } from '../../../../services/editor/common/editorInputSerializer.js';
import { createChatDebugInput, createChatDebugResource, readChatDebugLocation, type ChatDebugLocation } from '../../browser/chatDebug/chatDebugEditorInput.js';

suite('Agent Debug Logs location', () => {
	test('preserves the Session-only command and import editor identity', () => {
		assert.equal(createChatDebugResource().toString(), 'ash-agent-trace:/import');
		assert.equal(readChatDebugLocation(createChatDebugResource()), undefined);
		assert.equal(createChatDebugResource('session').toString(), 'ash-agent-trace:/session');
		assert.deepEqual(readChatDebugLocation(createChatDebugResource('session')), { sessionId: 'session' });
	});

	test('restores only the home input without serializing a session or filter', () => {
		const input = createChatDebugInput(createChatDebugResource({ sessionId: 'private', filter: 'sensitive' }));
		const saved = EditorInputSerializers.serialize(input);
		assert.deepEqual(saved, { typeId: 'workbench.editor.chatDebug', value: '' });
		assert.equal(EditorInputSerializers.deserialize(saved).resource.toString(), 'ash-agent-trace:/import');
	});

	test('preserves a direct view and filter in a live link', () => {
		const target = { sessionId: 'session', viewHint: 'cache' as const, filter: 'thread:root, !failure' };
		assert.deepEqual(readChatDebugLocation(URI.parse(createChatDebugResource(target).toString())), target);
		assert.throws(() => createChatDebugResource({ sessionId: 'session', viewHint: 'unknown' } as unknown as ChatDebugLocation));
		assert.throws(() => readChatDebugLocation(URI.parse('ash-agent-trace:/session?viewHint=unknown')));
		assert.throws(() => createChatDebugResource({ sessionId: 'session', filter: 'x'.repeat(4097) }));
	});

	test('restores encoded Thread, Turn and event identities from a saved URI', () => {
		const target = { sessionId: 'session', threadId: 'child / + &= 中文', turnId: 'turn?%', eventId: 'event#=' };
		const resource = createChatDebugResource(target);
		assert.deepEqual(readChatDebugLocation(URI.parse(resource.toString())), target);
		assert.notEqual(resource.toString(), createChatDebugResource({ ...target, turnId: 'another' }).toString());
	});

	for (const target of [null, {}, '', { sessionId: 'session', turnId: 'turn' }, { sessionId: 'session', eventId: 'event' }, { sessionId: 'session', threadId: '' }, { sessionId: 'session', threadId: 1 }, { sessionId: 'session\n' }]) {
		test(`rejects invalid command location ${JSON.stringify(target)}`, () => {
			assert.throws(() => createChatDebugResource(target as unknown as ChatDebugLocation), /Invalid Agent Debug Logs location/);
		});
	}

	for (const query of ['turnId=turn', 'eventId=event', 'threadId=one&threadId=two', 'unknown=field', 'threadId=%broken', 'threadId', 'threadId=']) {
		test(`rejects invalid saved location ${query}`, () => {
			assert.throws(() => readChatDebugLocation(URI.from({ scheme: 'ash-agent-trace', path: '/session', query })), /Invalid Agent Debug Logs location/);
		});
	}
	test('reports invalid locations in Chinese using the shipped catalog', () => {
		setNlsMessages('zh-CN', chineseCatalog.bundles);
		try { assert.throws(() => createChatDebugResource({ sessionId: 's', eventId: 'event' }), /定位 Turn 或事件时必须提供所属 Thread ID/); }
		finally { resetNlsResolver(); }
	});

});
