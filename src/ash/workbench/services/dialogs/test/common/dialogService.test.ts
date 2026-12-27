import assert from 'node:assert/strict';
import { test } from 'mocha';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import {
	DialogResult,
	DialogSeverity,
} from '../../../../../platform/dialogs/common/dialogs.js';
import {
	DialogService,
} from '../../../../../workbench/services/dialogs/common/dialogService.js';

test('dialog service publishes requests through its owned model', async () => {
	using service = new DialogService();
	const confirmation = service.confirm({
		message: 'Continue?',
	});
	const item = service.model.dialogs[0];

	assert.equal(service.model.dialogs.length, 1);
	assert.equal(item?.request.kind, 'confirmation');
	item?.close({ button: DialogResult.Primary });

	assert.deepEqual(await confirmation, { confirmed: true, checkboxChecked: undefined });
	assert.equal(service.model.dialogs.length, 0);
});

test('dialog service emits lifecycle events for completion and failure', async () => {
	using service = new DialogService();
	const events: string[] = [];
	using willShow = service.onWillShowDialog(() => events.push('will'));
	using didShow = service.onDidShowDialog(() => events.push('did'));
	const first = service.confirm({ message: 'Continue?' });
	assert.deepEqual(events, ['will']);
	service.model.dialogs[0]?.close({ button: DialogResult.Primary });
	await first;
	const second = service.confirm({ message: 'Continue?' });
	service.model.dialogs[0]?.fail(new Error('failed'));
	await assert.rejects(second, /failed/);
	assert.deepEqual(events, ['will', 'did', 'will', 'did']);
});

test('dialog service maps cancellation to a false confirmation', async () => {
	using service = new DialogService();
	const confirmation = service.confirm({
		message: 'Delete item?',
		primaryButton: 'Delete',
	});

	service.model.dialogs[0]?.cancel();

	assert.deepEqual(await confirmation, { confirmed: false, checkboxChecked: undefined });
});

test('confirmation keeps its checkbox selection', async () => {
	using service = new DialogService();
	const confirmation = service.confirm({ message: 'Remove credentials?', checkbox: { label: 'Remove stored data' } });
	service.model.dialogs[0]?.close({ button: DialogResult.Primary, checkboxChecked: true });
	assert.deepEqual(await confirmation, { confirmed: true, checkboxChecked: true });
});

test('a prompt without actions uses OK unless it has an explicit cancel action', async () => {
	using service = new DialogService();
	const message = service.prompt({ title: 'Review', message: 'Saved', checkbox: { label: 'Remember' } });
	const notice = service.model.dialogs[0]!;
	assert.equal(notice.request.kind, 'message');
	assert.equal(notice.request.title, 'Review');
	assert.equal(notice.request.severity, DialogSeverity.Info);
	assert.equal(notice.request.primaryButton, 'OK');
	notice.close({ button: DialogResult.Primary, checkboxChecked: true });
	assert.equal((await message).checkboxChecked, true);

	const prompt = service.prompt({ message: 'Finished', cancelButton: { label: 'Close', run: () => 'closed' } });
	const choice = service.model.dialogs[0]!;
	assert.equal(choice.request.kind, 'choice');
	assert.equal(choice.request.cancelButton, 'Close');
	choice.cancel();
	assert.equal((await prompt).result, 'closed');
});

test('action prompt maps a secondary choice to its callback', async () => {
	using service = new DialogService();
	const prompt = service.prompt({
		message: 'Save changes?',
		buttons: [
			{ label: 'Save', run: () => 'save' },
			{ label: "Don't Save", run: () => 'discard' },
		],
	});
	const item = service.model.dialogs[0];

	assert.equal(item?.request.kind, 'choice');
	item?.close({ button: DialogResult.Primary, buttonIndex: 1 });

	assert.deepEqual(await prompt, { result: 'discard', checkboxChecked: undefined });
});

test('action prompt executes only the chosen button with its checkbox result', async () => {
	using service = new DialogService();
	const calls: string[] = [];
	const prompt = service.prompt({
		message: 'Choose action',
		custom: true,
		detail: 'https://example.test',
		detailPresentation: 'resource',
		checkbox: { label: 'Remember choice' },
		buttons: [
			{ label: 'First', run: () => { calls.push('first'); return 'first'; } },
			{ label: 'Second', run: ({ checkboxChecked }) => { calls.push(`second:${checkboxChecked}`); return 'second'; } },
		],
	});
	assert.deepEqual(service.model.dialogs[0]?.request, {
		kind: 'choice', message: 'Choose action', custom: true, title: 'Confirm',
		detail: 'https://example.test', detailPresentation: 'resource',
		severity: undefined,
		checkbox: { label: 'Remember choice' }, buttons: ['First', 'Second'], cancelButton: 'Cancel',
	});
	service.model.dialogs[0]?.close({ button: DialogResult.Primary, buttonIndex: 1, checkboxChecked: true });
	assert.deepEqual(await prompt, { result: 'second', checkboxChecked: true });
	assert.deepEqual(calls, ['second:true']);
});

test('action prompt runs a custom cancel callback and leaves a plain cancel empty', async () => {
	using service = new DialogService();
	const custom = service.prompt({
		message: 'Choose action', buttons: [{ label: 'Apply', run: () => 'apply' }],
		cancelButton: { label: 'Skip', run: () => 'skip' },
	});
	service.model.dialogs[0]?.cancel();
	assert.deepEqual(await custom, { result: 'skip', checkboxChecked: undefined });
	const plain = service.prompt({ message: 'Choose action', buttons: [{ label: 'Apply', run: () => 'apply' }] });
	service.model.dialogs[0]?.cancel();
	assert.deepEqual(await plain, { result: undefined, checkboxChecked: undefined });
});

test('input dialog returns values and checkbox state from the selected action', async () => {
	using service = new DialogService();
	const input = service.input({
		message: 'Server address',
		inputs: [{ value: 'https://' }],
		checkbox: { label: 'Remember server' },
	});
	const item = service.model.dialogs[0];
	assert.equal(item?.request.kind, 'input');
	assert.equal(item?.request.title, undefined);
	item?.close({ button: DialogResult.Primary, values: ['https://example.test'], checkboxChecked: true });
	assert.deepEqual(await input, {
		confirmed: true,
		values: ['https://example.test'],
		checkboxChecked: true,
	});
});

test('disposing dialog service cancels every queued model request', async () => {
	const service = new DialogService();
	const confirmation = service.confirm({ message: 'Active' });
	const message = service.warn('Queued');

	assert.equal(service.model.dialogs.length, 2);
	service.dispose();

	assert.deepEqual(await confirmation, { confirmed: false, checkboxChecked: undefined });
	await message;
	assert.equal(service.model.dialogs.length, 0);
});

test('dialog service propagates model presentation failures', async () => {
	using service = new DialogService();
	const result = service.error('Failure');

	service.model.dialogs[0]?.fail(new Error('render failed'));

	await assert.rejects(result, /render failed/);
	assert.equal(service.model.dialogs.length, 0);
});

test('info, warn, and error use the dialog queue with their severity', async () => {
	using service = new DialogService();
	const results = [
		service.info('Information', 'First detail'),
		service.warn('Warning', 'Second detail'),
		service.error('Failure', 'Third detail'),
	];
	assert.deepEqual(service.model.dialogs.map(item => item.request), [
		{ kind: 'message', severity: DialogSeverity.Info, message: 'Information', detail: 'First detail', title: 'Information', primaryButton: 'OK' },
		{ kind: 'message', severity: DialogSeverity.Warning, message: 'Warning', detail: 'Second detail', title: 'Warning', primaryButton: 'OK' },
		{ kind: 'message', severity: DialogSeverity.Error, message: 'Failure', detail: 'Third detail', title: 'Error', primaryButton: 'OK' },
	]);
	for (const item of service.model.dialogs) item.close({ button: DialogResult.Primary });
	await Promise.all(results);
});

test('cancellation retires active and queued dialogs without showing an expired request', async () => {
	using service = new DialogService();
	using active = new CancellationTokenSource();
	using queued = new CancellationTokenSource();
	const events: string[] = [];
	using opening = service.onWillShowDialog(() => events.push('open'));
	using closing = service.onDidShowDialog(() => events.push('close'));
	const login = service.input({ token: active.token, message: 'Sign in', inputs: [{ type: 'password' }] });
	const choice = service.prompt({ token: queued.token, message: 'Account', buttons: [{ label: 'Account', run: () => assert.fail() }] });
	const expired = await service.confirm({ token: CancellationToken.Cancelled, message: 'Expired' });
	assert.equal(expired.confirmed, false);
	assert.deepEqual(events, ['open', 'open']);
	queued.cancel();
	assert.equal((await choice).result, undefined);
	assert.deepEqual(service.model.dialogs.map(item => item.request.kind), ['input']);
	active.cancel();
	assert.equal((await login).confirmed, false);
	assert.equal(service.model.dialogs.length, 0);
	assert.deepEqual(events, ['open', 'open', 'close', 'close']);
});
