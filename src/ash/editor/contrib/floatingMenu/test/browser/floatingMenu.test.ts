import assert from 'node:assert/strict';
import { test } from 'mocha';
import { browserEnvironment } from '../../../../test/browser/testEditorDom.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { OverlayWidgetPositionPreference } from '../../../../browser/editorBrowser.js';
import { TextModel } from '../../../../common/model/textModel.js';
import { createCodeEditorServices, createTestCodeEditor } from '../../../../test/browser/testCodeEditor.js';
import { FloatingEditorToolbarWidget } from '../../browser/floatingMenu.js';

test('floating toolbar contributions follow their editor scope and lifetime', () => {
	using resources = new DisposableStore();
	const services = createCodeEditorServices(resources);
	const container = browserEnvironment.window.document.createElement('div');
	browserEnvironment.window.document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	using model = new TextModel('example');
	using editor = createTestCodeEditor({ container, model, instantiationService: services });
	editor.layout({ width: 640, height: 320 });
	const menuId = MenuId.for('test.editor.floatingToolbar');
	using toolbar = services.createInstance(FloatingEditorToolbarWidget, editor, {
		widgetId: 'test.editor.toolbar', position: OverlayWidgetPositionPreference.BOTTOM_RIGHT_CORNER,
		menuId, ariaLabel: 'Editor actions',
	});
	toolbar.setActions([{ id: 'local', label: 'Local', tooltip: 'Local', enabled: true, run() { } }]);
	using command = MenuRegistry.appendMenuItem(menuId, {
		group: 'navigation', command: { id: 'contributed', title: 'Contributed' },
		when: ContextKeyExpr.equals('editorId', editor.getId()),
	});
	assert.ok(editor.getContainerDomNode().contains(toolbar.element));
	assert.deepEqual([...toolbar.element.querySelectorAll('button')].map(button => button.getAttribute('aria-label')), ['Contributed', 'Local']);
	command.dispose();
	assert.equal(toolbar.actions.getItemsLength(), 1);
	editor.dispose();
	assert.ok(toolbar.isDisposed);
	assert.equal(toolbar.element.isConnected, false);
});
