import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { browserEnvironment } from '../../../../../../editor/test/browser/testEditorDom.js';
import { AccessibleViewType, IAccessibleViewService } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { ContextKeyService, IContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { ITerminalProcessService, type IBackgroundShellSnapshot } from '../../../../../../platform/terminal/common/terminal.js';
import { ChatPetJumpGameAccessibleView } from '../../../browser/accessibility/chatPetJumpGameAccessibleView.js';
import { SessionBackgroundShellsControl } from '../../../browser/sessionBackgroundShellsControl.js';
import type { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { ChatPetJumpGame } from '../../../browser/widget/chatPetJumpGame.js';

function createHost(resources: DisposableStore) {
	const document = browserEnvironment.window.document;
	const elements = browserEnvironment.window.HTMLElement.prototype;
	const previousScrollTo = Object.getOwnPropertyDescriptor(elements, 'scrollTo');
	Object.defineProperty(elements, 'scrollTo', { configurable: true, value() { } });
	resources.add(toDisposable(() => {
		if (previousScrollTo) Object.defineProperty(elements, 'scrollTo', previousScrollTo);
		else Reflect.deleteProperty(elements, 'scrollTo');
	}));
	const host = document.createElement('main');
	document.body.append(host);
	resources.add(toDisposable(() => host.remove()));
	const services = resources.add(new InstantiationService());
	services.registerInstance(IContextKeyService, resources.add(new ContextKeyService()));
	services.registerInstance(IAccessibleViewService, {
		_serviceBrand: undefined,
		...Disposable.None, getOpenAriaHint: () => undefined, show: () => false,
		disableHint: async () => { }, showAccessibleViewHelp() { },
	});
	return { document, host, services };
}

suite('Chat background activity accessibility', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('retires discovery for a hidden or replaced conversation', async () => {
		using resources = new DisposableStore();
		const { host, services } = createHost(resources);
		const requested = new DeferredPromise<AbortSignal>();
		const response = new DeferredPromise<IBackgroundShellSnapshot>();
		const source = { sessionId: 'session', threadId: 'thread' };
		services.registerInstance(INotificationService, {} as INotificationService);
		services.registerInstance(ITerminalProcessService, {
			backgroundShells: (target, command, signal) => {
				assert.deepEqual(target, source);
				assert.equal(command, undefined);
				void requested.complete(signal);
				return response.p;
			},
		} satisfies Partial<ITerminalProcessService> as ITerminalProcessService);
		const contextView: IContextViewService = { _serviceBrand: undefined, container: host, layout() { }, hide() { }, show: () => false };
		const control = resources.add(services.createInstance(SessionBackgroundShellsControl, host.ownerDocument, contextView, () => { }));
		host.append(control.element);
		control.setSource(source, true);
		const signal = await requested.p;
		control.setSource(undefined, false);
		assert.equal(signal.aborted, true);
		await response.complete({
			commands: [{ commandSessionId: 'cmd-fixture', command: 'printf ["hello"]', elapsedMillis: 1000 }],
		});
		assert.equal(control.element.hidden, true);
	});

	for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
		test(`pauses Mossball Jump for ${type} and resumes with the original control`, () => {
			using resources = new DisposableStore();
			const { document, host, services } = createHost(resources);
			const game = resources.add(services.createInstance(ChatPetJumpGame, host));
			const step = host.querySelector('button')!;
			step.focus();
			const implementation = new ChatPetJumpGameAccessibleView(type);
			using provider = services.invokeFunction(accessor => implementation.getProvider(accessor, step))!;
			assert.match(provider.provideContent(), type === AccessibleViewType.Help ? /Step moves one tile/ : /Tile 1: Mossball/);
			step.click();
			assert.match(game.getAccessibleContent(), /Tile 1: Mossball/);
			step.blur();
			provider.dispose();
			assert.equal(document.activeElement, step);
			step.click();
			assert.match(game.getAccessibleContent(), /Tile 2: Mossball/);
			game.dispose();
			assert.equal(host.childElementCount, 0);
			assert.equal(services.invokeFunction(accessor => implementation.getProvider(accessor, step)), undefined);
		});
	}
});
