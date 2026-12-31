import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { suite, test } from 'mocha';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ContextKeyService } from '../../../contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, IContextKeyService } from '../../../contextkey/common/contextkey.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { FloatingClickMenu, FloatingClickWidget } from '../../browser/floatingMenu.js';
import { IMenuService, MenuId, MenuRegistry } from '../../common/actions.js';
import { MenuService } from '../../common/menuService.js';

suite('Floating click menus', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('follows the first scoped command, forwards the current argument and removes only its widget', () => {
		const dom = new JSDOM('<body><main><span>Keep</span></main></body>');
		using cleanup = toDisposable(() => dom.window.close());
		const container = dom.window.document.querySelector('main')!;
		using services = new InstantiationService();
		using keys = new ContextKeyService();
		using scope = keys.createScoped(container);
		const calls: unknown[][] = [];
		services.registerInstance(IContextKeyService, scope);
		services.registerInstance(IMenuService, new MenuService({
			_serviceBrand: undefined, onWillExecuteCommand: Event.None, onDidExecuteCommand: Event.None,
			async executeCommand<T>(id: string, ...args: unknown[]) { calls.push([id, ...args]); return undefined as T; },
		}, keys));
		const menuId = MenuId.for('test.floating.click');
		let arg = 1;
		using menu = services.createInstance(FloatingClickMenu, { container, menuId, getActionArg: () => arg });
		const button = () => container.querySelector('button')!;
		assert.equal(button(), null);
		using first = MenuRegistry.appendMenuItem(menuId, {
			command: { id: 'first', title: 'First action', shortTitle: 'First', precondition: ContextKeyExpr.has('ready') },
			group: 'navigation', when: ContextKeyExpr.has('visible'),
		});
		using second = MenuRegistry.appendMenuItem(menuId, { command: { id: 'second', title: 'Second' } });
		assert.equal(button().textContent, 'Second');
		scope.setContext('visible', true);
		assert.equal(button().textContent, 'First');
		assert.equal(button().disabled, true);
		button().click();
		scope.setContext('ready', true);
		const old = button();
		arg = 2;
		old.click();
		old.focus();
		first.dispose();
		assert.equal(dom.window.document.activeElement, button());
		old.click();
		button().click();
		assert.deepEqual(calls, [['first', 2], ['second', 2]]);
		second.dispose();
		assert.equal(button(), null);
		menu.dispose();
		using late = MenuRegistry.appendMenuItem(menuId, { command: { id: 'third', title: 'Third' } });
		assert.equal(container.innerHTML, '<span>Keep</span>');
	});

	test('rendering a widget twice registers a single native button', () => {
		const dom = new JSDOM('<body></body>');
		using cleanup = toDisposable(() => dom.window.close());
		using widget = new FloatingClickWidget('Apply', dom.window.document);
		dom.window.document.body.append(widget.getDomNode());
		let count = 0;
		using listener = widget.onClick(() => count++);
		widget.render();
		widget.render();
		assert.equal(widget.getDomNode().childElementCount, 1);
		widget.getDomNode().querySelector('button')!.click();
		assert.equal(count, 1);
		widget.dispose();
		assert.equal(dom.window.document.body.childElementCount, 0);
	});
});
