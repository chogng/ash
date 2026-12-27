import assert from 'node:assert/strict';
import { test } from 'mocha';
import { URI } from '../../../base/common/uri.js';
import type { IClipboardService } from '../../../platform/clipboard/common/clipboardService.js';
import type { IConfirmationDialogOptions, IDialogService } from '../../../platform/dialogs/common/dialogs.js';
import type { IProfileStorageService, RetainedDirectory } from '../../../platform/storage/common/profileStorageService.js';
import type { IWorkingCopyService } from '../../../workbench/services/workingCopy/common/workingCopyService.js';
import { RetainedDirectoriesModel } from '../../contrib/preferences/browser/retainedDirectoriesModel.js';

test('retained folders protect shared work, require both confirmations and recheck unsaved editors', async () => {
	const directory: RetainedDirectory = {
		title: null, path: '/private/legacy', reason: 'changes', git: true, changes: ['draft.txt'],
		truncated: false, sizeBytes: 128, discardRevision: 'revision',
	};
	const shared: RetainedDirectory = { ...directory, title: 'Shared', path: '/shared', reason: 'shared', discardRevision: null };
	const discarded: RetainedDirectory[] = [];
	const copied: string[] = [];
	const details: string[] = [];
	const warnings: string[] = [];
	const dirtyWorkingCopies = [{ resource: URI.file('/private/legacy-other/draft') }];
	const prompts: IConfirmationDialogOptions[] = [];
	const replies: boolean[] = [];
	let editOnConfirm = false;
	let stale = false;
	using model = new RetainedDirectoriesModel({
		readRetainedDirectories: async () => discarded.length ? [shared] : [directory, shared],
		discardRetainedDirectory: async (item: RetainedDirectory) => {
			if (stale) throw new Error('Changed');
			discarded.push(item);
		},
	} as unknown as IProfileStorageService, {
		confirm: async (options: IConfirmationDialogOptions) => {
			prompts.push(options);
			if (editOnConfirm && options.destructive) dirtyWorkingCopies.push({ resource: URI.file('/private/legacy/draft') });
			return { confirmed: replies.shift() === true };
		},
		info: async (_message: string, detail: string) => { details.push(detail); },
		warn: async (_message: string, detail: string) => { warnings.push(detail); },
	} as unknown as IDialogService, {
		writeText: async (path: string) => { copied.push(path); },
	} as unknown as IClipboardService, { dirtyWorkingCopies } as unknown as IWorkingCopyService);
	const rows = () => {
		const field = model.fields.find(field => field.kind === 'list');
		assert.ok(field);
		return field.rows;
	};
	const run = (id: string) => rows()[0].toolbar!.menu.find(action => action.id === id)!.run();
	model.setVisible(true);
	await Promise.resolve();
	assert.equal(rows().length, 2);
	assert.equal(rows()[1].toolbar!.menu.some(action => action.id === 'discard'), false);
	await run('copy');
	await run('view');
	assert.deepEqual(copied, [directory.path]);
	assert.match(details[0], /draft.txt/u);
	replies.push(false);
	await run('discard');
	assert.equal(prompts.length, 1);
	assert.deepEqual(discarded, []);
	replies.push(true, false);
	await run('discard');
	assert.equal(prompts.length, 3);
	assert.equal(prompts[2].destructive, true);
	assert.ok(prompts.slice(1).every(prompt => prompt.detail?.includes(directory.path)));
	assert.deepEqual(discarded, []);
	editOnConfirm = true;
	replies.push(true, true);
	await run('discard');
	assert.deepEqual(warnings, [directory.path]);
	assert.deepEqual(discarded, []);
	await run('discard');
	assert.equal(prompts.length, 5);
	editOnConfirm = false;
	dirtyWorkingCopies.pop();
	stale = true;
	replies.push(true, true);
	await run('discard');
	assert.equal(warnings.length, 3);
	assert.equal(rows().length, 2);
	stale = false;
	replies.push(true, true);
	await run('discard');
	assert.deepEqual(discarded, [directory]);
	assert.deepEqual(rows().map(row => row.description), [shared.path]);
});
