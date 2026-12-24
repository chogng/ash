import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter } from '../../../base/common/event.js';
import { registerAction2 } from '../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService } from '../../../platform/dialogs/common/dialogs.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { INotificationService, Severity } from '../../../platform/notification/common/notification.js';
import { IQuickInputService, QuickInputHideReason, type IQuickInputHideEvent, type IQuickPick, type IQuickPickDidAcceptEvent, type IQuickPickItem } from '../../../platform/quickinput/common/quickInput.js';
import { quickInputServiceTestControls } from '../../../platform/quickinput/test/browser/testQuickInputService.js';
import { IProfileStorageService, type ManagedWorktrees, type WorktreeCleanupTarget } from '../../../platform/storage/common/profileStorageService.js';
import { CommandService } from '../../../workbench/services/commands/common/commandService.js';
import { TestNotificationService } from '../../../workbench/services/notification/test/common/testNotificationService.js';
import { AgentWindowModeContext } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { WorktreeCleanupAction } from '../../contrib/sessions/browser/worktreeCleanupAction.js';

test('worktree cleanup reviews eligible checkouts in Code and preserves the selected revisions', async () => {
	using action = registerAction2(WorktreeCleanupAction);
	using context = new ContextKeyService();
	using services = new InstantiationService();
	using commands = new CommandService(services);
	services.registerInstance(IContextKeyService, context);
	services.registerInstance(ICommandService, commands);
	const mode = AgentWindowModeContext.bindTo(context);
	using accepted = new Emitter<IQuickPickDidAcceptEvent>();
	using hidden = new Emitter<IQuickInputHideEvent>();
	const picker = {
		onDidAccept: accepted.event, onDidHide: hidden.event,
		show() { this.selectedItems = []; },
		hide() { hidden.fire({ reason: QuickInputHideReason.Gesture }); },
		dispose() { },
		[Symbol.dispose]() { this.dispose(); },
		items: [] as readonly IQuickPickItem[],
		selectedItems: [] as readonly IQuickPickItem[],
	};
	services.registerInstance(IQuickInputService, {
		...quickInputServiceTestControls,
		createQuickPick: () => picker as unknown as IQuickPick<IQuickPickItem>,
		input: async () => assert.fail('Unexpected Quick Input text prompt'),
	} as IQuickInputService);

	const target = (name: string, revision: number): WorktreeCleanupTarget =>
		({ sessionId: name, threadId: name, revision, path: `/worktrees/${name}` });
	const clean = target('clean', 3);
	const stale = target('stale', 5);
	const dirty = target('dirty', 7);
	const snapshot: ManagedWorktrees = {
		revision: 1, defaultRoot: '/worktrees',
		preferences: { root: null, fetchBeforeCreate: false, autoCleanupEnabled: true, keepCount: 15, confirmDelete: true },
		items: [
			{ title: 'Active', path: '/worktrees/active', active: true, cleanup: undefined },
			...[clean, stale, dirty].map(cleanup => ({ title: cleanup.threadId, path: cleanup.path, active: false, cleanup })),
		],
	};
	const reads: AbortSignal[] = [];
	const attempted: WorktreeCleanupTarget[] = [];
	services.registerInstance(IProfileStorageService, {
		readWorktrees: async signal => { reads.push(signal); return snapshot; },
		cleanWorktree: async worktree => {
			attempted.push(worktree);
			if (worktree === dirty) throw new Error('Uncommitted changes');
			if (worktree === stale) throw new Error('Revision changed');
		},
	} as IProfileStorageService);
	let confirm = false;
	let prompts = 0;
	services.registerInstance(IDialogService, {
		confirm: async options => {
			prompts++;
			assert.equal(options.destructive, true);
			return { confirmed: confirm };
		},
	} as IDialogService);
	using notifications = new TestNotificationService();
	services.registerInstance(INotificationService, notifications);
	const run = () => commands.executeCommand(WorktreeCleanupAction.ID);
	await run();
	assert.equal(reads.length, 0, 'the command ID is also guarded in Chat');

	mode.set('code');
	const review = run();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(picker.items.map(item => item.label), ['clean', 'stale', 'dirty']);
	mode.set('chat');
	await review;
	assert.equal(reads[0]?.aborted, true);
	assert.equal(prompts, 0);

	mode.set('code');
	const selectAll = async () => {
		const review = run();
		await new Promise<void>(resolve => setImmediate(resolve));
		picker.selectedItems = picker.items;
		accepted.fire({ inBackground: false });
		await review;
	};
	await selectAll();
	assert.equal(prompts, 1);
	assert.deepEqual(attempted, []);
	confirm = true;
	await selectAll();
	assert.equal(prompts, 2);
	assert.deepEqual(attempted, [clean, stale, dirty]);
	assert.deepEqual(notifications.model.getNotifications().map(item => [item.severity, item.message]), [
		[Severity.Warning, 'Cleaned up 1 of 3 selected worktrees.'],
	]);
});
