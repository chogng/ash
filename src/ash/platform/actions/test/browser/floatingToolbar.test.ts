import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { suite, test } from 'mocha';
import { Event } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ContextKeyService, IContextKeyService } from '../../../contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../contextkey/common/contextkey.js';
import { FloatingToolbar } from '../../browser/floatingToolbar.js';
import { MenuId, MenusRegistry } from '../../common/actions.js';
import { MenuService } from '../../common/menuService.js';
import { createTestMenuToolbarServices } from './testMenuToolbarServices.js';

suite('FloatingToolbar', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('sizes instance actions to the supplied viewport without creating a menu', () => {
		const dom = new JSDOM('<!doctype html><body><main></main></body>');
		try {
			using services = createTestMenuToolbarServices({
				createMenu() { throw new Error('Unexpected contribution menu'); },
				getMenuActions() { throw new Error('Unexpected menu lookup'); },
			}, { showContextMenu() { } });
			using context = new ContextKeyService();
			services.registerInstance(IContextKeyService, context);
			const document = dom.window.document;
			const host = document.querySelector('main')!;
			let width = 120;
			using toolbar = services.createInstance(FloatingToolbar, host, {
				ariaLabel: 'Local controls', horizontalInset: 10,
				responsiveBehavior: { getAvailableWidth: () => width },
			});
			document.body.append(toolbar.element);
			dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 25 }) as DOMRect;
			const actions = ['one', 'two', 'three'].map(id => ({ id, label: id, tooltip: id, enabled: true, run() { } }));
			toolbar.setActions(actions);
			assert.equal(toolbar.element.style.maxWidth, '100px');
			assert.equal(toolbar.actions.getItemsLength(), 3);
			width = 70;
			toolbar.actions.relayout();
			assert.equal(toolbar.element.style.maxWidth, '50px');
			assert.equal(toolbar.actions.getItemsLength(), 2);
			assert.equal(toolbar.element.querySelectorAll('.ash-toolbar-more-actions').length, 1);
		} finally {
			dom.window.close();
		}
	});

	test('uses the host menu, scoped context keys and command target independently of the workbench', () => {
		const dom = new JSDOM('<!doctype html><body><main></main></body>');
		try {
			const host = dom.window.document.querySelector('main')!;
			using contexts = new ContextKeyService();
			using scope = contexts.createScoped(host);
			const calls: unknown[][] = [];
			const menus = new MenuService({
				onWillExecuteCommand: Event.None,
				onDidExecuteCommand: Event.None,
				async executeCommand<T>(id: string, ...args: unknown[]) {
					calls.push([id, ...args]);
					return undefined as T;
				},
			}, contexts);
			using services = createTestMenuToolbarServices(menus, { showContextMenu() { } });
			services.registerInstance(IContextKeyService, scope);
			const menu = MenuId.for('test.floatingToolbar');
			const command = { id: 'test.floatingToolbar.accept', title: 'Accept' };
			using registration = MenusRegistry.appendMenuItem(menu, {
				command, group: 'navigation', when: ContextKeyExpr.has('test.hasChanges'),
			});
			const actionContext = { host };
			using toolbar = services.createInstance(FloatingToolbar, host, { menuId: menu, ariaLabel: 'Review', actionContext });
			host.append(toolbar.element);
			assert.equal(toolbar.actions.element.getAttribute('aria-label'), 'Review');
			assert.equal(toolbar.actions.element.hidden, true);
			scope.setContext('test.hasChanges', true);
			assert.equal(toolbar.actions.element.hidden, false);
			toolbar.element.querySelector('button')!.click();
			assert.deepEqual(calls, [[command.id, actionContext]]);
			assert.equal(calls[0][1], actionContext);
			scope.setContext('test.hasChanges', false);
			assert.equal(toolbar.actions.element.hidden, true);
			toolbar.dispose();
			assert.equal(host.childElementCount, 0);
		} finally {
			dom.window.close();
		}
	});
});
