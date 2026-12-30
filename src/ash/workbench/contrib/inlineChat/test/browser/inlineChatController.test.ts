import '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { after, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { registerTestCodeEditorFeatures } from '../../../../../../../test/fixtures/codeEditorFeatures.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { TextModel } from '../../../../../editor/common/model/textModel.js';
import { createTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { InlineChatController } from '../../browser/inlineChatController.js';
import { parseReply } from '../../browser/inlineChatSessionServiceImpl.js';
import { ACTION_START, IInlineChatSessionService } from '../../common/inlineChat.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import '../../browser/inlineChat.contribution.js';

const features = registerTestCodeEditorFeatures();
after(() => features.dispose());

test('Registered inlineChat.start opens the zone and Escape closes it without sending', async () => {
	const dom = new JSDOM('<body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using services = new InstantiationService();
	services.registerInstance(IInlineChatSessionService, {
		_serviceBrand: undefined,
		async request() { throw new Error('Unexpected request'); },
		async open() { }, async askInChat() { },
	});
	using model = new TextModel('abc');
	using editor = createTestCodeEditor({ container: dom.window.document.querySelector('main')!, model, instantiationService: services });
	editor.layout({ width: 700, height: 600 });
	const action = editor.getAction(ACTION_START);
	assert.ok(action);
	await action.run();
	editor.view.render(true, false);
	const input = dom.window.document.querySelector('.ash-inline-chat textarea');
	assert.ok(input);
	input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	editor.view.render(true, false);
	assert.equal(dom.window.document.querySelector('.ash-inline-chat'), null);
});

test('Inline Chat only offers explicit replacements, including deletion', () => {
	assert.deepEqual(parseReply('{"replacement":""}'), { replacement: '' });
	assert.deepEqual(parseReply('{"replacement":" a\\n"}'), { replacement: ' a\n' });
	assert.deepEqual(parseReply('Plain response'), { answer: 'Plain response' });
	assert.deepEqual(parseReply('{"answer":"Explanation"}'), { answer: 'Explanation' });
});

test('The editor affordance follows the selection and opens Inline Chat', async () => {
	const dom = new JSDOM('<body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using services = new InstantiationService();
	services.registerInstance(IInlineChatSessionService, {
		_serviceBrand: undefined,
		async request() { throw new Error('Unexpected request'); },
		async open() { }, async askInChat() { },
	});
	using model = new TextModel('abc');
	using editor = createTestCodeEditor({ container: dom.window.document.querySelector('main')!, model, instantiationService: services });
	editor.layout({ width: 700, height: 600 });
	const config = editor.invokeWithinContext(accessor => accessor.get(IConfigurationService));
	await config.updateValue('inlineChat.affordance', 'editor');
	editor.focus();
	editor.setSelection(new Selection(1, 1, 1, 3));
	await new Promise(resolve => setTimeout(resolve, 400));
	editor.view.render(true, false);
	const button = dom.window.document.querySelector<HTMLButtonElement>('.ash-inline-chat-affordance');
	assert.ok(button);
	button.click();
	editor.view.render(true, false);
	assert.ok(dom.window.document.querySelector('.ash-inline-chat textarea'));
	assert.equal(dom.window.document.querySelector('.ash-inline-chat-affordance'), null);
});

test('Inline Chat previews a selection, applies on Keep and supports undo', async () => {
	const dom = new JSDOM('<body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('const a = 1;');
	using editor = createTestCodeEditor({ container: dom.window.document.querySelector('main')!, model, lineHeight: 20 });
	editor.layout({ width: 700, height: 600 });
	editor.setSelection(new Selection(1, 11, 1, 12));
	const sessions: IInlineChatSessionService = {
		_serviceBrand: undefined,
		async request(input) {
			assert.deepEqual([input.before, input.selection, input.after, input.prompt], ['const a = ', '1', ';', 'increment']);
			return { replacement: '2' };
		},
		async open() { }, async askInChat() { },
	};
	using controller = new InlineChatController(editor, sessions);
	controller.start('increment');
	editor.view.render(true, false);
	await controller.run('send');
	assert.equal(model.getValue(), 'const a = 1;');
	assert.equal(dom.window.document.querySelector('.ash-inline-chat del')?.textContent, '1');
	assert.equal(dom.window.document.querySelector('.ash-inline-chat ins')?.textContent, '2');
	await controller.run('keep');
	assert.equal(model.getValue(), 'const a = 2;');
	model.undo();
	assert.equal(model.getValue(), 'const a = 1;');
});

test('Inline Chat cancels stale proposals when the document changes', async () => {
	const dom = new JSDOM('<body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('abc');
	using editor = createTestCodeEditor({ container: dom.window.document.querySelector('main')!, model });
	editor.layout({ width: 700, height: 600 });
	let canceled = false;
	using controller = new InlineChatController(editor, {
		_serviceBrand: undefined,
		async request(input, _thread, token) {
			assert.equal(input.selection, '');
			token.onCancellationRequested(() => canceled = true);
			return { replacement: 'stale' };
		},
		async open() { }, async askInChat() { },
	});
	controller.start('insert');
	const pending = controller.run('send');
	model.setValue('new');
	await pending;
	await controller.run('keep');
	assert.equal(canceled, true);
	assert.equal(model.getValue(), 'new');
});
