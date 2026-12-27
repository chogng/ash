import { URI } from '../../../../base/common/uri.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../base/common/async.js';
import type { IQuickPick, IQuickPickItem } from '../../common/quickInput.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { browserEnvironment } from '../../../../editor/test/browser/testEditorDom.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { themeColorFromId, ThemeIcon } from '../../../../base/common/themables.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { QuickInputList } from '../../browser/quickInputList.js';
import { TestQuickInputService } from './testQuickInputService.js';

test('Quick Pick applies theme color to the decorative icon only', () => {
	using resources = new DisposableStore();
	const document = browserEnvironment.window.document;
	const root = document.createElement('main');
	document.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	const services = resources.add(new InstantiationService());
	resources.add(new TestQuickInputService({ container: root, instantiationService: services }));
	const list = resources.add(services.createInstance(QuickInputList, root, 'menu'));
	const icon = 'data:image/png;base64,iVBORw0KGgo=';
	list.items = [{ label: 'App window', iconPath: { dark: URI.parse(icon) } }];
	assert.equal(root.querySelector('img')?.getAttribute('src'), icon);
	assert.equal(root.querySelector('img')?.getAttribute('alt'), '');
	list.items = [
		{ label: 'Red', iconClass: ThemeIcon.asClassName(Lxicon.circleFilled), iconColor: themeColorFromId('terminal.ansiRed') },
		{ label: 'Default', iconClass: ThemeIcon.asClassName(Lxicon.circleFilled) },
	];
	const icons = root.querySelectorAll<HTMLElement>('.ash-icon-circle-filled');
	assert.equal(icons.length, 2);
	assert.equal(icons[0].style.color, 'var(--ash-terminal-ansiRed)');
	assert.equal(icons[0].getAttribute('aria-hidden'), 'true');
	assert.equal(icons[1].style.color, '');
});

test('Window Quick Input commands target a modal prompt and release its controller on close', async () => {
	using resources = new DisposableStore();
	const document = browserEnvironment.window.document;
	const root = document.createElement('main');
	document.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	const origin = document.createElement('button');
	root.append(origin);
	const quickInput = resources.add(new TestQuickInputService({ container: root }));
	origin.focus();
	const outside = quickInput.input({ title: 'Window prompt' });
	const modal = document.createElement('dialog');
	modal.setAttribute('open', '');
	const edit = document.createElement('button');
	modal.append(edit);
	root.append(modal);
	edit.focus();
	const cancellation = resources.add(new Emitter<void>());
	const token: CancellationToken = { isCancellationRequested: false, onCancellationRequested: cancellation.event };
	const first = quickInput.input({ title: 'Member name' }, token);
	assert.equal(await outside, undefined);
	assert.ok(modal.querySelector('.ash-quick-input-host'));
	const input = modal.querySelector<HTMLInputElement>('input')!;
	assert.equal(document.activeElement, input);
	input.value = 'Casey';
	input.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	await quickInput.accept();
	assert.equal(await first, 'Casey');
	assert.equal(cancellation.hasListeners(), false);
	assert.equal(document.activeElement, edit);
	const second = quickInput.input({ title: 'Responsibility' });
	await quickInput.cancel();
	assert.equal(await second, undefined);
	const pending = quickInput.input({ title: 'Pending prompt' });
	modal.removeAttribute('open');
	modal.dispatchEvent(new browserEnvironment.window.Event('close'));
	assert.equal(await pending, undefined);
	assert.equal(modal.querySelector('.ash-quick-input-host'), null);
	origin.focus();
	const last = quickInput.input({ title: 'Window prompt after modal close' });
	assert.ok(quickInput.currentQuickInput);
	assert.equal(modal.querySelector('.ash-quick-input-host'), null);
	await quickInput.cancel();
	assert.equal(await last, undefined);
});

test('Quick Input releases the cancellation listener if cancelled during registration', async () => {
	using resources = new DisposableStore();
	const document = browserEnvironment.window.document;
	const root = document.createElement('main');
	document.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	const quickInput = resources.add(new TestQuickInputService({ container: root }));
	const cancellation = resources.add(new Emitter<void>());
	let cancelled = false;
	const token: CancellationToken = {
		get isCancellationRequested() { return cancelled; },
		onCancellationRequested(listener) {
			const subscription = cancellation.event(listener);
			cancelled = true;
			cancellation.fire();
			return subscription;
		},
	};

	assert.equal(await quickInput.input({ title: 'Cancelled prompt' }, token), undefined);
	assert.equal(quickInput.currentQuickInput, undefined);
	assert.equal(cancellation.hasListeners(), false);
});

test('pick preserves item identity and hidden selections across filtering and disposes on close', async () => {
	using resources = new DisposableStore();
	const root = browserEnvironment.window.document.createElement('main');
	root.ownerDocument.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	const input = resources.add(new TestQuickInputService({ container: root }));
	const one = { label: 'alpha', picked: true, id: '1' };
	const two = { label: 'beta', id: '2' };
	const multiple = input.pick([one, two], { canPickMany: true, placeHolder: 'Choose', sortByLabel: false });
	const picker = input.currentQuickInput as IQuickPick<IQuickPickItem>;
	assert.equal(picker.ariaLabel, 'Choose');
	picker.value = 'beta';
	assert.deepEqual(picker.selectedItems, [one]);
	input.toggle();
	await input.accept();
	const selected = await multiple;
	assert.deepEqual(selected, [one, two]);
	assert.equal(selected?.[0], one);
	assert.equal(input.currentQuickInput, undefined);
	const single = input.pick([one, two], { activeItem: two });
	await input.accept();
	assert.equal(await single, two);
});

test('cancelling pending picks isolates late results from the next prompt', async () => {
	using resources = new DisposableStore();
	const root = browserEnvironment.window.document.createElement('main');
	root.ownerDocument.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	const input = resources.add(new TestQuickInputService({ container: root }));
	using cancellation = new CancellationTokenSource();
	const items = new DeferredPromise<readonly IQuickPickItem[]>();
	const pending = input.pick(items.p, {}, cancellation.token);
	assert.equal(input.currentQuickInput?.busy, true);
	cancellation.cancel();
	assert.equal(await pending, undefined);
	assert.equal(await input.pick([], {}, cancellation.token), undefined);
	const current = input.pick([{ label: 'new' }]);
	await items.complete([{ label: 'old' }]);
	await input.accept();
	assert.equal((await current)?.label, 'new');
	await assert.rejects(input.pick(Promise.reject(new Error('pick source failed'))), /pick source failed/);
	assert.equal(input.currentQuickInput, undefined);
});
