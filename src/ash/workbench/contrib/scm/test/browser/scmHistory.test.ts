import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { expect, type Locator } from '@playwright/test';
import { expectVisibleFocusOutline } from '../../../../../../../test/fixtures/browser/focusOutline.js';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { suite, test, setup, suiteSetup } from 'mocha';
import { renderSCMHistoryGraphPlaceholder, renderSCMHistoryItemGraph, toISCMHistoryItemViewModelArray } from '../../browser/scmHistory.js';
import { SCMHistoryItemUri, type ISCMHistoryItem } from '../../common/history.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IProgressService } from '../../../../../platform/progress/common/progress.js';
import { ISCMService, type ISCMRepository } from '../../common/scm.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { CommandService } from '../../../../services/commands/common/commandService.js';
import { isMultiDiffEditorInput, type MultiDiffEditorInput } from '../../../multiDiffEditor/browser/multiDiffEditorInput.js';
import { URI } from '../../../../../base/common/uri.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../services/notification/test/common/testNotificationService.js';

async function expectSelectionColor(row: Locator, token: string): Promise<void> {
	await expect.poll(() => row.evaluate((element, token) => {
		const probe = element.ownerDocument.createElement('span');
		probe.style.backgroundColor = `var(${token})`;
		element.append(probe);
		const matches = getComputedStyle(element).backgroundColor === getComputedStyle(probe).backgroundColor;
		probe.remove();
		return matches;
	}, token)).toBe(true);
}

suite('SCM history graph', () => {
	for (const remoteIsRoot of [false, true]) test(`changes color at the upstream reference in a linear history${remoteIsRoot ? ' ending at that reference' : ''}`, () => {
		const remote = { id: 'refs/remotes/origin/main', name: 'origin/main', revision: 'remote', category: 'remoteBranch' };
		const history: ISCMHistoryItem[] = [
			{ id: 'local', parentIds: ['remote'], subject: 'Local change', message: '' },
			{ id: 'remote', parentIds: remoteIsRoot ? [] : ['root'], subject: 'Pushed change', message: '', references: [remote] },
			...remoteIsRoot ? [] : [{ id: 'root', parentIds: [], subject: 'Shared root', message: '' }],
		];
		const rows = toISCMHistoryItemViewModelArray(history, new Map(), { id: 'refs/heads/main', name: 'main', revision: 'local' });
		const localColor = rows[0].color;
		const remoteColor = rows[1].color;
		assert.notEqual(localColor, undefined);
		assert.notEqual(remoteColor, undefined);
		assert.notEqual(localColor, remoteColor);
		assert.equal(rows[0].outputSwimlanes[0].color, localColor);
		assert.equal(rows[1].inputSwimlanes[0].color, localColor);
		const environment = new JSDOM();
		try {
			const graph = renderSCMHistoryItemGraph(rows[1], 22, environment.window.document);
			assert.equal(graph.querySelector('path[d="M 11 0 V 11"]')?.getAttribute('data-lane-color'), String(localColor));
			assert.equal(graph.querySelector('circle')?.getAttribute('data-lane-color'), String(remoteColor));
			if (!remoteIsRoot) {
				assert.equal(graph.querySelector('path[d="M 11 11 V 22"]')?.getAttribute('data-lane-color'), String(remoteColor));
				const child = renderSCMHistoryGraphPlaceholder(rows[1].outputSwimlanes, environment.window.document);
				assert.equal(child.querySelector('path')?.getAttribute('data-lane-color'), String(remoteColor));
				assert.equal(rows[2].inputSwimlanes[0].color, remoteColor);
			}
		} finally { environment.window.close(); }
	});

	test('keeps the current reference color when local and upstream point to the same commit', () => {
		const current = { id: 'refs/heads/main', name: 'main', revision: 'tip', category: 'localBranch' };
		const remote = { id: 'refs/remotes/origin/main', name: 'origin/main', revision: 'tip', category: 'remoteBranch' };
		const history = [
			{ id: 'tip', parentIds: ['root'], subject: 'Synced change', message: '', references: [remote, current] },
			{ id: 'root', parentIds: [], subject: 'Shared root', message: '' },
		];
		const synced = toISCMHistoryItemViewModelArray(history, new Map(), current);
		const local = toISCMHistoryItemViewModelArray([{ ...history[0], references: [current] }, history[1]], new Map(), current);
		assert.equal(synced[0].kind, 'HEAD');
		assert.equal(synced[0].color, local[0].color);
		assert.deepEqual(synced[0].outputSwimlanes, local[0].outputSwimlanes);
		assert.equal(synced[1].inputSwimlanes[0].color, synced[0].color);
	});

	test('preserves explicit reference colors supplied by the caller', () => {
		const current = { id: 'refs/heads/main', name: 'main', revision: 'tip', category: 'localBranch' };
		const rows = toISCMHistoryItemViewModelArray([
			{ id: 'tip', parentIds: [], subject: 'Root', message: '', references: [current] },
		], new Map([[current.id, 3]]), current);
		const environment = new JSDOM();
		try {
			assert.equal(renderSCMHistoryItemGraph(rows[0], 22, environment.window.document).querySelector('circle')?.getAttribute('data-lane-color'), '3');
		} finally { environment.window.close(); }
	});

	test('child rows continue both outgoing merge lanes without drawing another commit', () => {
		const environment = new JSDOM();
		try {
			const graph = renderSCMHistoryGraphPlaceholder([{ id: 'main', color: 2 }, { id: 'branch', color: 5 }], environment.window.document);
			assert.deepEqual([...graph.querySelectorAll('path')].map(path => [path.dataset.laneColor, path.getAttribute('d')]), [['2', 'M 11 0 V 22'], ['5', 'M 22 0 V 22']]);
			assert.equal(graph.querySelectorAll('circle').length, 0);
		} finally { environment.window.close(); }
	});

	test('connects a merge to its additional parent when that parent already has a lane', () => {
		const history: ISCMHistoryItem[] = [
			{ id: 'tip', parentIds: ['merge', 'base'], subject: 'tip', message: 'tip' },
			{ id: 'merge', parentIds: ['main', 'base'], subject: 'merge', message: 'merge' },
			{ id: 'main', parentIds: ['base'], subject: 'main', message: 'main' },
			{ id: 'base', parentIds: ['root'], subject: 'base', message: 'base' },
			{ id: 'root', parentIds: [], subject: 'root', message: 'root' },
		];
		const environment = new JSDOM();
		try {
			const rows = toISCMHistoryItemViewModelArray(history);
			const graph = renderSCMHistoryItemGraph(rows[1], 22, environment.window.document);
			const branchColor = rows[1].outputSwimlanes[2].color;
			const branchPaths = [...graph.querySelectorAll('path')].filter(path => path.dataset.laneColor === String(branchColor));
			assert.ok(branchPaths.some(path => path.getAttribute('d')?.endsWith('33 22')), 'The new merge edge must reach its own lane at x=33.');
			const base = renderSCMHistoryItemGraph(rows[3], 22, environment.window.document);
			assert.equal(base.querySelectorAll('path[d$="H 11"]').length, 2, 'Both side lanes must reconnect to the base commit.');
			assert.equal(rows[3].outputSwimlanes.length, 1);
		} finally {
			environment.window.close();
		}
	});

	test('retains another branch across a root commit', () => {
		const rows = toISCMHistoryItemViewModelArray([
			{ id: 'merge', parentIds: ['root', 'other'], subject: 'merge', message: 'merge' },
			{ id: 'root', parentIds: [], subject: 'root', message: 'root' },
			{ id: 'other', parentIds: [], subject: 'other', message: 'other' },
		]);
		assert.deepEqual(rows[1].outputSwimlanes, [rows[0].outputSwimlanes[1]]);
		const environment = new JSDOM();
		try {
			const graph = renderSCMHistoryItemGraph(rows[1], 22, environment.window.document);
			assert.equal(graph.querySelectorAll('path[data-lane-color="1"][d$="11 16 V 22"]').length, 1, 'The other branch must continue past the root commit.');
			assert.equal(graph.querySelector('circle')?.getAttribute('data-lane-color'), '0', 'The root keeps its own branch color.');
		} finally {
			environment.window.close();
		}
	});

	for (const incoming of [false, true]) test(`connects a remote merge to its own parent lane with incoming changes ${incoming ? 'shown' : 'hidden'}`, () => {
		const history: ISCMHistoryItem[] = [
			{ id: 'local', parentIds: ['base'], subject: 'local', message: 'local' },
			{ id: 'remote', parentIds: ['topic', 'base'], subject: 'remote merge', message: 'remote merge' },
			{ id: 'base', parentIds: ['root'], subject: 'base', message: 'base' },
			{ id: 'topic', parentIds: ['root'], subject: 'topic', message: 'topic' },
			{ id: 'root', parentIds: [], subject: 'root', message: 'root' },
		];
		const rows = toISCMHistoryItemViewModelArray(history, new Map(), { id: 'main', name: 'main', revision: 'local' }, {
			remote: { id: 'origin/main', name: 'origin/main', revision: 'remote' }, base: 'base', incoming, outgoing: true,
		});
		const environment = new JSDOM();
		try {
			const merge = rows.find(row => row.historyItem.id === 'remote')!;
			const graph = renderSCMHistoryItemGraph(merge, 22, environment.window.document);
			assert.deepEqual(merge.historyItem.parentIds, ['topic', 'base']);
			assert.equal(graph.querySelectorAll('path[d="M 22 11 A 11 11 0 0 1 33 22"]').length, 1, 'The second parent must enter the third lane, including when projected through Incoming Changes.');
			assert.equal(graph.querySelectorAll('path[d="M 22 11 H 22"]').length, 1, 'The merge edge must start at its own node.');
			assert.equal(graph.querySelectorAll('path[d="M 0 11 A 11 11 0 0 1 11 22"]').length, 0, 'The merge must not hook into the unrelated local branch.');
		} finally {
			environment.window.close();
		}
	});
});

test('summary nodes compare captured branch revisions without changing commit parents', () => {
	const history = [
		{ id: 'local', parentIds: ['base'], subject: 'local', message: 'local' },
		{ id: 'remote', parentIds: ['base'], subject: 'remote', message: 'remote' },
		{ id: 'base', parentIds: [], subject: 'base', message: 'base' },
	];
	const rows = toISCMHistoryItemViewModelArray(history, new Map(), { id: 'main', name: 'main', revision: 'local' }, {
		remote: { id: 'origin/main', name: 'origin/main', revision: 'remote' }, base: 'base', incoming: true, outgoing: true,
	});
	assert.deepEqual(rows.map(row => row.kind), ['outgoing-changes', 'HEAD', 'node', 'incoming-changes', 'node']);
	assert.deepEqual(rows[0].historyItem.comparison, { revision: 'local', baseRevision: 'base' });
	assert.deepEqual(rows[3].historyItem.comparison, { revision: 'remote', baseRevision: 'base' });
	assert.equal(rows[0].color, rows[1].color, 'Outgoing changes share the local reference color.');
	assert.equal(rows[2].color, rows[3].color, 'Incoming changes share the upstream reference color.');
	assert.notEqual(rows[1].color, rows[2].color, 'Diverged local and upstream lanes have distinct reference colors.');
	assert.deepEqual(rows[2].historyItem.parentIds, ['base']);
	assert.deepEqual(history[1].parentIds, ['base']);
	assert.equal(toISCMHistoryItemViewModelArray(history, new Map(), { id: 'main', name: 'main', revision: 'local' }, {
		remote: { id: 'origin/main', name: 'origin/main', revision: 'remote' }, base: 'base', incoming: false, outgoing: false,
	}).length, history.length);
});

suite('SCM attachment source commands', () => {
	suiteSetup(async () => { await import('../../browser/scmHistoryViewPane.js'); });
	ensureNoDisposablesAreLeakedInTestSuite();
	for (const changeSource of [false, true]) for (const revisionUris of [false, true]) test(`opens the captured ${changeSource ? 'revision file' : 'commit changes'} through the SCM owner with ${revisionUris ? 'provider' : 'snapshot'} URIs`, async () => {
		await import('../../browser/scmHistoryViewPane.js');
		using services = new InstantiationService();
		using commands = new CommandService(services);
		const calls: unknown[] = [];
		const opened: unknown[] = [];
		const change = { path: 'src/name:中文.ts', uri: URI.file('/working/name.ts'), modifiedUri: revisionUris ? URI.parse('git:/captured/name.ts?revision=tip') : undefined, status: 'modified' };
		const repository = {
			id: 'repo:original', provider: {
				rootUri: URI.file('/working'),
				historyProvider: {
					provideHistoryItemChanges: async (...args: unknown[]) => { calls.push(args); return [change]; },
					resolveHistoryItemChangeContents: async (...args: unknown[]) => { calls.push(args); return { original: { kind: 'text', text: 'Before' }, modified: { kind: 'text', text: 'Captured after' } }; },
				}
			}
		} as unknown as ISCMRepository;
		services.registerInstance(ISCMService, { getRepository: id => id === repository.id ? repository : undefined } as ISCMService);
		services.registerInstance(IProgressService, { _serviceBrand: undefined, withProgress: (_options, task) => task({ report() { } }) });
		services.registerInstance(IEditorService, { openEditor: async (...args: unknown[]) => { opened.push(args); } } as unknown as IEditorService);
		const source = SCMHistoryItemUri.toUri({ repositoryId: repository.id, revision: 'captured:tip', baseRevision: 'captured:parent', ...(changeSource ? { path: change.path } : {}) });
		await commands.executeCommand(changeSource ? 'workbench.scm.action.graph.openFile' : 'workbench.scm.action.graph.viewChanges', URI.parse(source.toString()), 'Captured label');
		assert.deepEqual(calls, [['captured:tip', 'captured:parent'], ['captured:tip', change]]);
		assert.equal(opened.length, 1);
		const [input, options] = opened[0] as [import('../../../../common/editor.js').IResourceEditorInput, unknown];
		assert.deepEqual(options, { pinned: true });
		if (changeSource) {
			assert.equal(input.preferredResource?.path, '/working/src/name:中文.ts');
			if (change.modifiedUri) assert.equal(input.resource.toString(), change.modifiedUri.toString());
			else {
				assert.notEqual(input.resource.toString(), change.uri.toString());
				assert.equal(input.resource.query.includes('captured:tip'), true);
			}
			assert.equal(input.initialText, 'Captured after');
			assert.equal(input.readOnly, true);
		} else {
			assert.ok(isMultiDiffEditorInput(input));
			assert.equal(input.label, 'Captured label');
			assert.equal(input.items[0].modified.initialText, 'Captured after');
			assert.equal(input.items[0].modified.readOnly, true);
			assert.equal(input.items[0].modified.preferredResource?.path, '/working/src/name:中文.ts');
			assert.notEqual(input.items[0].original.resource.toString(), input.items[0].modified.resource.toString());
		}
	});

	for (const kind of ['deleted', 'binary']) test(`revision file sources retain ${kind} contents without reading the working file`, async () => {
		using services = new InstantiationService();
		using commands = new CommandService(services);
		const change = { path: 'file.bin', uri: URI.file('/working/file.bin'), originalUri: URI.parse('git:/original/file.bin'), modifiedUri: URI.parse('git:/modified/file.bin'), status: kind };
		const repository = {
			id: 'repo', provider: {
				historyProvider: {
					provideHistoryItemChanges: async () => [change],
					resolveHistoryItemChangeContents: async () => ({ parentId: 'captured-parent', original: { kind: 'text', text: 'Deleted content' }, modified: kind === 'deleted' ? { kind: 'missing' } : { kind: 'binary', bytes: new Uint8Array([1, 2, 3]) } }),
				}
			}
		} as unknown as ISCMRepository;
		services.registerInstance(ISCMService, { getRepository: () => repository } as unknown as ISCMService);
		let opened = 0;
		services.registerInstance(IEditorService, {
			openEditor: async input => {
				opened++;
				assert.equal(input.resource.toString(), (kind === 'deleted' ? change.originalUri : change.modifiedUri).toString());
				assert.equal(input.readOnly, true);
				if (kind === 'deleted') assert.equal(input.initialText, 'Deleted content');
				else assert.deepEqual(input.initialBytes, new Uint8Array([1, 2, 3]));
			}
		} as IEditorService);
		await commands.executeCommand('workbench.scm.action.graph.openFile', SCMHistoryItemUri.toUri({ repositoryId: repository.id, revision: 'captured-tip', baseRevision: 'captured-parent', path: change.path }));
		assert.equal(opened, 1);
	});

	for (const changeSource of [false, true]) for (const retired of ['cancelled', 'removed', 'replaced']) test(`${changeSource ? 'file' : 'commit'} source cannot open after its owner is ${retired}`, async () => {
		await import('../../browser/scmHistoryViewPane.js');
		using services = new InstantiationService();
		using commands = new CommandService(services);
		using lifetime = new CancellationTokenSource();
		const pending = new DeferredPromise<void>();
		let reads = 0;
		const change = { path: 'saved.ts', uri: URI.file('/saved.ts'), status: 'modified' };
		const repository = {
			id: 'repo', provider: {
				historyProvider: {
					provideHistoryItemChanges: async () => [change],
					resolveHistoryItemChangeContents: async () => { reads++; await pending.p; return { original: { kind: 'missing' }, modified: { kind: 'text', text: 'Saved' } }; },
				}
			}
		} as unknown as ISCMRepository;
		let current: ISCMRepository | undefined = repository;
		services.registerInstance(ISCMService, { getRepository: () => current } as unknown as ISCMService);
		services.registerInstance(IProgressService, { _serviceBrand: undefined, withProgress: (_options, task) => task({ report() { } }) });
		services.registerInstance(IEditorService, { openEditor: async () => { assert.fail('Retired source opened an editor'); } } as unknown as IEditorService);
		const source = SCMHistoryItemUri.toUri({ repositoryId: repository.id, revision: 'captured', ...(changeSource ? { path: change.path } : {}) });
		const operation = commands.executeCommand(changeSource ? 'workbench.scm.action.graph.openFile' : 'workbench.scm.action.graph.viewChanges', source, 'Saved', lifetime.token);
		await expect.poll(() => reads).toBe(1);
		if (retired === 'cancelled') lifetime.cancel();
		else current = retired === 'removed' ? undefined : { ...repository };
		await pending.complete();
		await operation;
	});
});

suite('SCM history Open Changes', () => {
	test('bounds independent content reads, preserves Git order and stops future batches after failure', async () => {
		await import('../../browser/scmHistoryViewPane.js');
		for (const fail of [false, true]) {
			using services = new InstantiationService();
			using commands = new CommandService(services);
			using notifications = new TestNotificationService();
			services.registerInstance(INotificationService, notifications);
			const changes = Array.from({ length: 7 }, (_, index) => ({ path: `${index}.txt`, uri: URI.file(`/fixture/${index}.txt`), status: 'modified' as const }));
			const pending = changes.map(() => new DeferredPromise<void>());
			const started: number[] = [];
			const opened: MultiDiffEditorInput[] = [];
			const failure = new Error('Failed history read');
			const repository = {
				id: 'fixture', provider: {
					id: 'fixture', historyProvider: {
						provideHistoryItemChanges: async () => changes,
						resolveHistoryItemChangeContents: async (_revision: string, change: typeof changes[number]) => {
							const index = changes.indexOf(change);
							started.push(index);
							await pending[index].p;
							if (fail && index === 0) throw failure;
							return { original: { kind: 'missing' }, modified: { kind: 'text', text: `After ${index}` } };
						}
					}
				}
			} as unknown as ISCMRepository;
			services.registerInstance(ISCMService, { getRepository: () => repository } as unknown as ISCMService);
			services.registerInstance(IProgressService, { _serviceBrand: undefined, withProgress: (_options, task) => task({ report() { } }) });
			services.registerInstance(IEditorService, {
				openEditor: async input => {
					assert.ok(isMultiDiffEditorInput(input)); opened.push(input);
				}
			} as IEditorService);
			const operation = commands.executeCommand('workbench.scm.action.graph.viewChanges', {
				repository, type: 'historyItemViewModel', historyItemViewModel: { historyItem: { id: 'commit', parentIds: ['parent'], subject: 'Fixture' } },
			});
			const completed = fail ? assert.rejects(operation, error => error === failure) : operation;
			try {
				await expect.poll(() => started).toEqual([0, 1, 2, 3]);
				for (const index of [3, 1, 2]) await pending[index].complete();
				assert.equal(opened.length, 0);
				assert.deepEqual(started, [0, 1, 2, 3]);
				await pending[0].complete();
				if (!fail) {
					await expect.poll(() => started.length).toBe(7);
					for (const index of [6, 4, 5]) await pending[index].complete();
				}
				await completed;
				assert.deepEqual(started, fail ? [0, 1, 2, 3] : [0, 1, 2, 3, 4, 5, 6]);
				assert.deepEqual(opened.flatMap(input => input.items.map(item => item.modified.initialText)), fail ? [] : changes.map((_, index) => `After ${index}`));
				assert.equal(notifications.model.getNotifications().length, fail ? 1 : 0);
			} finally {
				for (const read of pending) if (!read.isSettled) await read.complete();
				await completed;
			}
		}
	});

	for (const fail of [false, true]) {
		test(`keeps progress through history reads and editor opening on ${fail ? 'failure' : 'success'}`, async () => {
			await import('../../browser/scmHistoryViewPane.js');
			using services = new InstantiationService();
			using commands = new CommandService(services);
			using notifications = new TestNotificationService();
			services.registerInstance(INotificationService, notifications);
			const pendingChanges = new DeferredPromise<void>();
			const pendingContents = new DeferredPromise<void>();
			const pendingEditor = new DeferredPromise<void>();
			const started: string[] = [];
			const opened: MultiDiffEditorInput[] = [];
			let progressActive = false;
			const changes = Array.from({ length: 3 }, (_, index) => ({ path: `${index}.txt`, uri: URI.file(`/fixture/${index}.txt`), status: 'modified' as const }));
			const failure = new Error('History contents unavailable');
			const repository = {
				id: 'fixture', provider: {
					id: 'fixture', historyProvider: {
						provideHistoryItemChanges: async () => { await pendingChanges.p; return changes; },
						resolveHistoryItemChangeContents: async (_revision: string, change: typeof changes[number]) => {
							started.push(change.path);
							const index = changes.indexOf(change);
							await pendingContents.p;
							if (fail) throw failure;
							return { original: { kind: 'text', text: `Before ${index}` }, modified: { kind: 'text', text: `After ${index}` } };
						},
					}
				}
			} as unknown as ISCMRepository;
			services.registerInstance(ISCMService, { getRepository: () => repository } as unknown as ISCMService);
			services.registerInstance(IProgressService, {
				_serviceBrand: undefined,
				async withProgress(options, task) {
					assert.deepEqual(options, { location: 'ash.gitGraph', delay: 100 });
					progressActive = true;
					try { return await task({ report() { } }); }
					finally { progressActive = false; }
				},
			});
			services.registerInstance(IEditorService, {
				openEditor: async input => {
					assert.ok(isMultiDiffEditorInput(input));
					opened.push(input);
					await pendingEditor.p;
				}
			} as IEditorService);
			const operation = commands.executeCommand('workbench.scm.action.graph.viewChanges', {
				repository, type: 'historyItemViewModel',
				historyItemViewModel: { historyItem: { id: 'commit', parentIds: ['parent'], subject: 'Fixture changes' } },
			});
			const completed = fail ? assert.rejects(operation, error => error === failure) : operation;
			try {
				assert.equal(progressActive, true);
				assert.equal(started.length, 0);
				await pendingChanges.complete();
				await expect.poll(() => started.length).toBe(changes.length);
				assert.equal(progressActive, true);
				assert.equal(opened.length, 0);
				await pendingContents.complete();
				if (!fail) {
					await expect.poll(() => opened.length).toBe(1);
					assert.equal(progressActive, true);
					await pendingEditor.complete();
				}
				await completed;
				assert.equal(progressActive, false);
				assert.deepEqual(notifications.model.getNotifications().map(notification => notification.message), fail ? [failure.message] : []);
				assert.deepEqual(started, changes.map(change => change.path));
				assert.deepEqual(opened.flatMap(input => input.items.map(item => ({ label: item.label, text: item.modified.initialText }))), fail ? [] : changes.map((change, index) => ({ label: change.path, text: `After ${index}` })));
			} finally {
				for (const read of [pendingChanges, pendingContents, pendingEditor]) if (!read.isSettled) await read.complete();
				await completed;
			}
		});
	}
});

suite('scmHistory browser component', () => {
	const browserTests = useBrowserTests();
	setup(async function () {
		const { page } = browserTests;

		const errors: string[] = [];
		page.on('pageerror', error => errors.push(error.message));
		await page.goto('/scmHistory.html');
		await expect.poll(async () => ({ mounted: await page.getByRole('treeitem', { name: /History metadata:/u }).count(), errors })).toEqual({ mounted: 1, errors: [] });
	});

	for (const locale of ['en', 'zh-CN']) test(`merge branches use a distinct graph palette across themes (${locale})`, async function () {
		const { page } = browserTests;
		await page.goto(`/scmHistory.html?changes&locale=${locale}`);
		await expect(page.getByRole('treeitem', { name: /History metadata:/u })).toBeVisible();
		await page.evaluate(() => {
			const current = { id: 'refs/heads/main', name: 'main', revision: 'merge', category: 'localBranch' };
			const remote = { id: 'refs/remotes/origin/main', name: 'origin/main', revision: 'merge', category: 'remoteBranch' };
			const branches = Array.from({ length: 5 }, (_, index) => `branch-${index}`);
			window.ashSCMHistoryIntegration.setHistoryReferences({ head: current, remote }, [
				{ id: 'merge', subject: 'Merge branches', message: '', parentIds: ['main', ...branches], references: [current, remote] },
				...branches.map(id => ({ id, subject: id, message: '', parentIds: ['root'] })),
				{ id: 'main', subject: 'Main history', message: '', parentIds: ['root'] },
				{ id: 'root', subject: 'Shared root', message: '', parentIds: [] },
			]);
		});
		const merge = page.locator('[data-history-item-id="merge"]');
		const branch = page.locator('[data-history-item-id="branch-0"]');
		await expect(branch).toBeVisible();
		for (let theme = 0; theme < 4; theme++) {
			await page.evaluate(index => window.ashSCMHistoryIntegration.setTheme(index), theme);
			const headColor = await merge.locator('circle.outer').evaluate(element => getComputedStyle(element).fill);
			await expect(merge.locator('.ash-scm-graph-label.head')).toHaveCSS('background-color', headColor);
			const branchColors = await page.locator('[data-history-item-id^="branch-"] circle').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).fill));
			expect(branchColors[0]).toBe('rgb(255, 176, 0)');
			expect(new Set([headColor, ...branchColors]).size).toBe(6);
			await expect(merge.locator('path[d$="22 22"]')).toHaveCSS('stroke', branchColors[0]!);
			await expect(branch.locator('path[d="M 22 0 V 11"]')).toHaveCSS('stroke', branchColors[0]!);
			await expect(branch.locator('path[d="M 22 11 V 22"]')).toHaveCSS('stroke', branchColors[0]!);
			await expect(branch.locator('svg')).toHaveAttribute('aria-hidden', 'true');
			await browserTests.info.attach(`merge-palette-${locale}-${theme}`, { body: await page.locator('.ash-scm-graph').screenshot(), contentType: 'image/png' });
		}
		await branch.click();
		await expect(page.locator('.ash-scm-graph-change-row')).toHaveCount(3);
		for (const child of await page.locator('.ash-scm-graph-change-row').all()) {
			await expect(child.locator('path[d="M 22 0 V 22"]')).toHaveCSS('stroke', 'rgb(255, 176, 0)');
		}
	});

	for (const locale of ['en', 'zh-CN']) test(`history title actions overflow by available width and return when widened (${locale})`, async function () {
		const { page } = browserTests;
		await page.goto(`/scmHistory.html?toolbarOverflow&locale=${locale}`);
		const pane = page.locator('[data-view-id="fixture.history"]');
		const toolbar = pane.getByRole('toolbar');
		const more = toolbar.locator('[data-action-id="ash.toolbar.moreActions"] button');
		await expect(toolbar.locator('[data-action-id="fixture.history.Push"] button')).toBeVisible();
		const filter = toolbar.locator('[data-action-id="workbench.scm.action.graph.pickHistoryItemRefs"] button');
		await expect(filter).toContainText(locale === 'en' ? 'Auto' : '自动');
		await toolbar.locator('[data-action-id="fixture.history.Push"] button').focus();
		await page.evaluate(() => window.ashSCMHistoryIntegration.resize(180));
		await expect(toolbar.locator('[data-action-id="fixture.history.Push"]')).toHaveCount(0);
		await expect(more).toBeFocused();
		const boxes = await toolbar.locator(':scope > .ash-action-view-item').evaluateAll(items => items.map(item => {
			const bounds = item.getBoundingClientRect();
			return { left: bounds.left, right: bounds.right, width: bounds.width };
		}));
		const paneBounds = (await pane.boundingBox())!;
		for (let index = 0; index < boxes.length; index++) {
			expect(boxes[index]!.width).toBeGreaterThanOrEqual(22);
			expect(boxes[index]!.right).toBeLessThanOrEqual(paneBounds.x + paneBounds.width);
			if (index) expect(boxes[index]!.left - boxes[index - 1]!.right).toBeGreaterThanOrEqual(4);
		}
		await more.press('Enter');
		await page.getByRole('menuitem', { name: 'Push', exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.toolbarCalls)).toBe(1);
		await expect(more).toBeFocused();
		await page.evaluate(() => window.ashSCMHistoryIntegration.resize(560));
		await expect(toolbar.locator('[data-action-id="fixture.history.Push"] button')).toBeVisible();
		await expect(filter).toContainText(locale === 'en' ? 'Auto' : '自动');
		await expect(pane.getByRole('tree')).toHaveAttribute('aria-description', locale === 'en' ? /When the header is narrow/u : /标题栏较窄时/u);
	});

	test('SCM history progress follows reads, collapse, completion and failure', async function () {
		const { page } = browserTests;
		const testInfo = browserTests.info;

		const pane = page.locator('[data-view-id="fixture.history"]');
		const progress = pane.locator('.ash-view-pane-progress-indicator');
		await page.evaluate(() => window.ashSCMHistoryIntegration.beginHistoryRead());
		await expect(progress).toBeVisible();
		const body = pane.locator(':scope > .ash-pane-view-content');
		expect((await progress.boundingBox())!.y).toBe((await body.boundingBox())!.y);
		await pane.locator('.ash-pane-view-header-button').press('ArrowLeft');
		await expect(progress).toBeHidden();
		await pane.locator('.ash-pane-view-header-button').press('ArrowRight');
		await expect(progress).toBeVisible();
		await pane.screenshot({ path: testInfo.outputPath('history-progress.png') });
		await page.evaluate(() => window.ashSCMHistoryIntegration.finishHistoryRead());
		await expect(progress).toBeHidden();
		await expect(pane.getByRole('treeitem', { name: /History metadata:/u })).toHaveCount(1);
		await page.evaluate(() => window.ashSCMHistoryIntegration.beginHistoryRead());
		await expect(progress).toBeVisible();
		await page.evaluate(() => window.ashSCMHistoryIntegration.finishHistoryRead(true));
		await expect(progress).toBeHidden();
		await expect(pane.getByRole('button', { name: 'Retry loading commit graph', exact: true })).toBeVisible();
	});

	test('repository operations show progress below the history pane title and retain it while collapsed', async function () {
		const { page } = browserTests;
		const pane = page.locator('[data-view-id="fixture.history"]');
		const progress = pane.locator('.ash-view-pane-progress-indicator');
		await page.evaluate(() => window.ashSCMHistoryIntegration.setRepositoryBusy(true));
		await expect(progress).toBeVisible();
		const body = pane.locator(':scope > .ash-pane-view-content');
		expect((await progress.boundingBox())!.y).toBe((await body.boundingBox())!.y);
		await pane.locator('.ash-pane-view-header-button').press('ArrowLeft');
		await expect(progress).toBeHidden();
		await pane.locator('.ash-pane-view-header-button').press('ArrowRight');
		await expect(progress).toBeVisible();
		await page.evaluate(() => window.ashSCMHistoryIntegration.setRepositoryBusy(false));
		await expect(progress).toBeHidden();
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`automatic paging appends silently with stable rows, selection and viewport (${locale})`, async function () {
			const { page } = browserTests;
			await page.goto(`/scmHistory.html?paging&locale=${locale}`);
			const graph = page.locator('.ash-scm-graph');
			const tree = graph.locator('.ash-scm-graph-tree');
			const viewport = graph.locator('.ash-scrollbar-viewport');
			await expect(tree.getByRole('treeitem').first()).toHaveAttribute('aria-setsize', '160');
			expect(await page.evaluate(() => window.ashSCMHistoryIntegration.historyReads)).toEqual([{ skip: 0, limit: 81 }, { skip: 80, limit: 81 }]);
			await expect(tree).toHaveAttribute('aria-description', locale === 'en' ? /Automatic loading fetches older commits/u : /启用自动加载时/u);
			await tree.focus();
			await tree.press('Home');
			await tree.press('ArrowDown');
			await page.evaluate(() => window.ashSCMHistoryIntegration.holdNextHistoryPage());
			await viewport.evaluate(element => { element.scrollTop = element.scrollHeight - element.clientHeight * 2 + 44; });
			await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.historyReads.length)).toBe(3);
			await expect(graph).toHaveAttribute('aria-busy', 'true');
			await expect(graph.locator('.ash-scm-graph-load-more')).toHaveCount(0);
			const position = await viewport.evaluate(element => {
				const top = element.getBoundingClientRect().top;
				const anchor = [...element.querySelectorAll<HTMLElement>('.ash-list-row')].find(row => row.getBoundingClientRect().bottom > top)!;
				return { scrollTop: element.scrollTop, anchorId: anchor.id, anchorTop: anchor.getBoundingClientRect().top };
			});
			const anchor = await page.locator(`[id="${position.anchorId}"]`).elementHandle();
			assert.ok(anchor);
			const progress = page.locator('[data-view-id="fixture.history"] .ash-view-pane-progress-indicator');
			await expect(progress).toBeVisible();
			expect(await page.evaluate(() => window.ashSCMHistoryIntegration.historyReads.length)).toBe(3);
			await page.screenshot({ path: browserTests.info.outputPath(`silent-paging-pending-${locale}.png`) });
			await page.evaluate(() => window.ashSCMHistoryIntegration.finishHistoryRead());
			await expect(graph).toHaveAttribute('aria-busy', 'false');
			await expect(tree.getByRole('treeitem').first()).toHaveAttribute('aria-setsize', '240');
			await expect(progress).toBeHidden();
			await expect(tree).toBeFocused();
			expect(await viewport.evaluate(element => element.scrollTop)).toBe(position.scrollTop);
			expect(await anchor.evaluate(element => element.isConnected)).toBe(true);
			expect(await anchor.evaluate(element => element.getBoundingClientRect().top)).toBeCloseTo(position.anchorTop, 1);
			expect(await page.evaluate(() => window.ashSCMHistoryIntegration.historyReads.length)).toBe(3);
			await expect(graph.locator('.ash-scm-graph-load-more')).toHaveCount(0);
			await page.screenshot({ path: browserTests.info.outputPath(`silent-paging-appended-${locale}.png`) });
			await viewport.evaluate(element => { element.scrollTop = 0; });
			await expect(tree.locator('[data-history-item-id="paging-1"]').locator('xpath=ancestor::*[@role="treeitem"]')).toHaveAttribute('aria-selected', 'true');
			await viewport.evaluate(element => { element.scrollTop = element.scrollHeight; });
			await expect(tree.getByRole('treeitem').first()).toHaveAttribute('aria-setsize', '320');
			await expect(graph).toHaveAttribute('aria-busy', 'false');
			expect(await page.evaluate(() => window.ashSCMHistoryIntegration.historyReads)).toEqual([
				{ skip: 0, limit: 81 }, { skip: 80, limit: 81 }, { skip: 160, limit: 81 }, { skip: 240, limit: 81 },
			]);
			await expect(graph.locator('.ash-scm-graph-load-more')).toHaveCount(0);
			await anchor.dispose();
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		for (const silent of [false, true]) {
			for (const scrolled of [false, true]) {
				test(`${silent ? 'background fetch' : 'active history changes'} ${scrolled && silent ? 'retain the visible history' : 'return to the top'} (${locale}, scrolled=${scrolled})`, async function () {
					const { page } = browserTests;
					await page.goto(`/scmHistory.html?paging&manual&locale=${locale}`);
					const graph = page.locator('.ash-scm-graph');
					const tree = graph.locator('.ash-scm-graph-tree');
					const viewport = graph.locator('.ash-scrollbar-viewport');
					await expect(tree.getByRole('treeitem').first()).toHaveAttribute('aria-setsize', '81');
					await tree.focus();
					await tree.press('Home');
					if (scrolled) {
						await viewport.evaluate(element => {
							element.scrollTop = 447;
							element.dispatchEvent(new Event('scroll'));
						});
					}
					const position = await viewport.evaluate(element => {
						const top = element.getBoundingClientRect().top;
						const anchor = [...element.querySelectorAll<HTMLElement>('.ash-list-row')].find(row => row.getBoundingClientRect().bottom > top)!;
						return { scrollTop: element.scrollTop, anchorId: anchor.id, anchorTop: anchor.getBoundingClientRect().top };
					});
					const reads = await page.evaluate(() => window.ashSCMHistoryIntegration.historyReads.length);
					await page.evaluate(silent => window.ashSCMHistoryIntegration.prependHistoryItem('new-tip', silent), silent);
					if (scrolled && silent) {
						await expect(page.locator('.ash-view-pane-header-description')).toHaveText(locale === 'en' ? 'Outdated' : '有更新');
						expect(await page.evaluate(() => window.ashSCMHistoryIntegration.historyReads.length)).toBe(reads);
						expect(await viewport.evaluate(element => element.scrollTop)).toBe(position.scrollTop);
						const anchor = page.locator(`[id="${position.anchorId}"]`);
						expect(await anchor.evaluate(element => element.getBoundingClientRect().top)).toBeCloseTo(position.anchorTop, 1);
						await expect(tree).toBeFocused();
						await page.evaluate(() => window.ashSCMHistoryIntegration.manualRefresh());
					}
					await expect(tree.getByRole('treeitem').first()).toHaveAttribute('aria-setsize', '82');
					await expect(graph).toHaveAttribute('aria-busy', 'false');
					expect(await viewport.evaluate(element => element.scrollTop)).toBe(0);
					await expect(tree.locator('[data-history-item-id="new-tip"]')).toBeInViewport();
					await expect(page.locator('.ash-view-pane-header-description')).toBeHidden();
				});
			}
		}
		test(`manual history refresh returns to the top without new commits (${locale})`, async function () {
			const { page } = browserTests;
			await page.goto(`/scmHistory.html?paging&manual&locale=${locale}`);
			const tree = page.locator('.ash-scm-graph-tree');
			const viewport = page.locator('.ash-scm-graph .ash-scrollbar-viewport');
			await expect(tree.getByRole('treeitem').first()).toHaveAttribute('aria-setsize', '81');
			await viewport.evaluate(element => {
				element.scrollTop = 447;
				element.dispatchEvent(new Event('scroll'));
			});
			await page.evaluate(() => window.ashSCMHistoryIntegration.manualRefresh());
			expect(await viewport.evaluate(element => element.scrollTop)).toBe(0);
			await expect(tree.locator('[data-history-item-id="paging-0"]')).toBeInViewport();
		});
	}

	test('automatic fetch during an active refresh retains the request to return to the top', async function () {
		const { page } = browserTests;
		await page.goto('/scmHistory.html?paging&manual');
		const graph = page.locator('.ash-scm-graph');
		const tree = graph.locator('.ash-scm-graph-tree');
		const viewport = graph.locator('.ash-scrollbar-viewport');
		await expect(tree.getByRole('treeitem').first()).toHaveAttribute('aria-setsize', '81');
		await viewport.evaluate(element => {
			element.scrollTop = 447;
			element.dispatchEvent(new Event('scroll'));
		});
		const reads = await page.evaluate(() => window.ashSCMHistoryIntegration.historyReads.length);
		await page.evaluate(() => {
			window.ashSCMHistoryIntegration.holdNextHistoryPage();
			void window.ashSCMHistoryIntegration.manualRefresh();
		});
		await expect(graph).toHaveAttribute('aria-busy', 'true');
		await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.historyReads.length)).toBe(reads + 1);
		await page.evaluate(() => window.ashSCMHistoryIntegration.prependHistoryItem('new-tip', true));
		await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.historyReads.length)).toBe(reads + 2);
		await page.evaluate(() => window.ashSCMHistoryIntegration.finishHistoryRead());
		await expect(graph).toHaveAttribute('aria-busy', 'false');
		expect(await viewport.evaluate(element => element.scrollTop)).toBe(0);
		await expect(tree.locator('[data-history-item-id="new-tip"]')).toBeInViewport();
		await expect(page.locator('.ash-view-pane-header-description')).toBeHidden();
	});

	test('automatic paging failures retain the graph and wait for keyboard retry', async function () {
		const { page } = browserTests;
		await page.goto('/scmHistory.html?paging');
		const graph = page.locator('.ash-scm-graph');
		const tree = graph.locator('.ash-scm-graph-tree');
		const viewport = graph.locator('.ash-scrollbar-viewport');
		await expect(tree.getByRole('treeitem').first()).toHaveAttribute('aria-setsize', '160');
		await page.evaluate(() => window.ashSCMHistoryIntegration.holdNextHistoryPage());
		await viewport.evaluate(element => { element.scrollTop = element.scrollHeight - element.clientHeight * 2 + 44; });
		await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.historyReads.length)).toBe(3);
		await page.evaluate(() => window.ashSCMHistoryIntegration.finishHistoryRead(true));
		const retry = graph.getByRole('button', { name: 'Retry loading commit history', exact: true });
		await expect(graph).toHaveAttribute('aria-busy', 'false');
		await viewport.evaluate(element => { element.scrollTop = element.scrollHeight; });
		await expect(retry).toBeVisible();
		expect(await page.evaluate(() => window.ashSCMHistoryIntegration.historyReads.length)).toBe(3);
		await page.evaluate(() => window.ashSCMHistoryIntegration.holdNextHistoryPage());
		await retry.focus();
		await retry.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.historyReads.length)).toBe(4);
		await expect(graph.locator('.ash-scm-graph-load-more')).toHaveCount(0);
		await expect(tree).toBeFocused();
		await page.evaluate(() => window.ashSCMHistoryIntegration.finishHistoryRead());
		await expect(graph).toHaveAttribute('aria-busy', 'false');
		await expect(tree.getByRole('treeitem').first()).toHaveAttribute('aria-setsize', '320');
		expect(await page.evaluate(() => window.ashSCMHistoryIntegration.historyReads.length)).toBe(5);
		await expect(tree.locator('[data-history-item-id="paging-160"]').locator('xpath=ancestor::*[@role="treeitem"]')).toHaveClass(/focused/u);
	});

	test('expanded file rows count toward the prefetch distance', async function () {
		const { page } = browserTests;
		await page.goto('/scmHistory.html?paging&manyChanges');
		const graph = page.locator('.ash-scm-graph');
		const tree = graph.locator('.ash-scm-graph-tree');
		const viewport = graph.locator('.ash-scrollbar-viewport');
		await expect(tree.getByRole('treeitem').first()).toHaveAttribute('aria-setsize', '160');
		await tree.focus();
		await tree.press('Home');
		await tree.press('ArrowRight');
		await expect(tree.locator('.ash-scm-graph-change').first()).toBeVisible();
		await page.evaluate(() => window.ashSCMHistoryIntegration.holdNextHistoryPage());
		await viewport.evaluate(element => { element.scrollTop = 4400; });
		await expect(tree.locator('[data-history-item-id="paging-1"]')).toBeVisible();
		expect(await page.evaluate(() => window.ashSCMHistoryIntegration.historyReads.length)).toBe(2);
		await expect(graph).toHaveAttribute('aria-busy', 'false');
		await page.evaluate(() => window.ashSCMHistoryIntegration.finishHistoryRead());
	});

	test('manual paging keeps its action and transfers focus to the appended commits', async function () {
		const { page } = browserTests;
		await page.goto('/scmHistory.html?paging&manual');
		const graph = page.locator('.ash-scm-graph');
		const tree = graph.locator('.ash-scm-graph-tree');
		const viewport = graph.locator('.ash-scrollbar-viewport');
		await expect(tree.getByRole('treeitem').first()).toHaveAttribute('aria-setsize', '81');
		await viewport.evaluate(element => { element.scrollTop = element.scrollHeight; });
		const more = graph.getByRole('button', { name: 'Load more commits', exact: true });
		await expect(more).toBeVisible();
		expect(await page.evaluate(() => window.ashSCMHistoryIntegration.historyReads.length)).toBe(1);
		await page.evaluate(() => window.ashSCMHistoryIntegration.holdNextHistoryPage());
		await more.focus();
		await more.press('Enter');
		await expect(more).toBeDisabled();
		await expect(more).toHaveText('Load more commits');
		await expect(graph).toHaveAttribute('aria-busy', 'true');
		await page.evaluate(() => window.ashSCMHistoryIntegration.finishHistoryRead());
		await expect(graph).toHaveAttribute('aria-busy', 'false');
		await expect(tree).toBeFocused();
		await expect(tree.locator('[data-history-item-id="paging-80"]').locator('xpath=ancestor::*[@role="treeitem"]')).toHaveClass(/focused/u);
		await page.evaluate(() => {
			window.ashSCMHistoryIntegration.holdNextHistoryPage();
			return window.ashSCMHistoryIntegration.setPageOnScroll(true);
		});
		await expect(tree.getByRole('treeitem').first()).toHaveAttribute('aria-setsize', '160');
		await expect(graph.locator('.ash-scm-graph-load-more')).toHaveCount(0);
		await page.evaluate(() => window.ashSCMHistoryIntegration.setPageOnScroll(false));
		await expect(tree.getByRole('treeitem').first()).toHaveAttribute('aria-setsize', '161');
		await page.evaluate(() => window.ashSCMHistoryIntegration.finishHistoryRead());
		await expect(graph).toHaveAttribute('aria-busy', 'false');
		await expect(tree.getByRole('treeitem').first()).toHaveAttribute('aria-setsize', '241');
	});

	test('the shared tree navigates, previews and pins files and returns to their parent', async function () {
		const { page } = browserTests;
		await page.goto('/scmHistory.html?changes');
		const tree = page.locator('.ash-scm-graph-tree');
		const commit = tree.getByRole('treeitem', { name: /History metadata:/u });
		const fileRows = tree.getByRole('treeitem').filter({ has: page.locator('.ash-scm-graph-change') });
		await expect(commit).toBeVisible();
		expect(await page.evaluate(() => window.ashSCMHistoryIntegration.changeReads)).toBe(0);
		await tree.focus();
		await tree.press('Home');
		await tree.press('ArrowRight');
		await expect(fileRows).toHaveCount(3);
		await tree.press('ArrowRight');
		await expect(fileRows.first()).toHaveAttribute('aria-selected', 'true');
		await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.opened.at(-1)?.options)).toEqual({ pinned: false, preserveFocus: true });
		await expect(tree).toBeFocused();
		await tree.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.opened.at(-1)?.options)).toEqual({ pinned: true, preserveFocus: false });
		await tree.press('Space');
		await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.opened.at(-1)?.options)).toEqual({ pinned: false, preserveFocus: true });
		await fileRows.first().click({ modifiers: ['Alt'], position: { x: 100, y: 10 } });
		await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.opened.at(-1)?.group)).toBe('sideGroup');
		await fileRows.first().dblclick({ position: { x: 100, y: 10 } });
		await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.opened.at(-1)?.options)).toEqual({ pinned: true, preserveFocus: false });
		await tree.press('Shift+F10');
		await expect(page.getByRole('menuitem', { name: 'Open File', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(tree).toBeFocused();
		await tree.press('ArrowLeft');
		await expect(commit).toHaveAttribute('aria-selected', 'true');
		await expect(commit).toHaveAttribute('aria-expanded', 'true');
		await tree.press('ArrowLeft');
		await expect(commit).toHaveAttribute('aria-expanded', 'false');
		await tree.press('ArrowRight');
		await expect(fileRows).toHaveCount(3);
		expect(await page.evaluate(() => window.ashSCMHistoryIntegration.changeReads)).toBe(1);
		await page.evaluate(() => window.ashSCMHistoryIntegration.setViewMode('tree'));
		const folder = tree.getByRole('treeitem').filter({ has: page.locator('.ash-scm-graph-folder') });
		await tree.press('Home');
		await tree.press('ArrowRight');
		await expect(folder).toHaveAttribute('aria-selected', 'true');
		await tree.press('ArrowLeft');
		await expect(folder).toHaveAttribute('aria-expanded', 'false');
		await expect(fileRows).toHaveCount(1);
		await tree.press('ArrowRight');
		await expect(folder).toHaveAttribute('aria-expanded', 'true');
		await expect(fileRows).toHaveCount(3);
	});

	test('rapid file navigation keeps the latest preview when earlier content resolves last', async function () {
		const { page } = browserTests;
		await page.goto('/scmHistory.html?changes');
		const tree = page.locator('.ash-scm-graph-tree');
		await tree.focus();
		await tree.press('Home');
		await tree.press('ArrowRight');
		await expect(tree.locator('.ash-scm-graph-change')).toHaveCount(3);
		await page.evaluate(() => window.ashSCMHistoryIntegration.holdContents(['src/first.ts', 'src/second.ts']));
		await tree.press('ArrowRight');
		await tree.press('ArrowDown');
		await page.evaluate(() => window.ashSCMHistoryIntegration.finishContents('src/second.ts'));
		await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.opened.at(-1)?.resource)).toContain('second.ts');
		await page.evaluate(() => window.ashSCMHistoryIntegration.finishContents('src/first.ts'));
		await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.completedContents.length)).toBe(2);
		expect(await page.evaluate(() => window.ashSCMHistoryIntegration.opened.length)).toBe(1);
		await expect(tree.getByRole('treeitem').filter({ has: page.locator('[data-history-path="src/second.ts"]') })).toHaveAttribute('aria-selected', 'true');
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`successive history clicks toggle commits and folders without losing file pinning (${locale})`, async function () {
			const { page } = browserTests;
			await page.goto(`/scmHistory.html?changes&locale=${locale}`);
			const tree = page.locator('.ash-scm-graph-tree');
			const commit = tree.getByRole('treeitem', { name: /History metadata:/u });
			const subject = commit.locator('.ash-scm-graph-subject');
			const files = tree.locator('.ash-scm-graph-change');
			await expect(commit).toHaveAttribute('aria-expanded', 'false');
			// A double-click includes two click events; locator.click() alone always
			// sends detail=1 and cannot catch a dropped second click.
			await subject.dblclick({ position: { x: 3, y: 8 } });
			await expect(commit).toHaveAttribute('aria-expanded', 'false');
			await expect(commit).toHaveAttribute('aria-selected', 'true');
			await expect(tree).toBeFocused();
			await expect(files).toHaveCount(0);
			await subject.click({ clickCount: 3, position: { x: 3, y: 8 } });
			await expect(commit).toHaveAttribute('aria-expanded', 'true');
			await expect(files).toHaveCount(3);
			await page.evaluate(() => window.ashSCMHistoryIntegration.setViewMode('tree'));
			const folder = tree.getByRole('treeitem').filter({ has: page.locator('.ash-scm-graph-folder') });
			await expect(folder).toHaveAttribute('aria-expanded', 'true');
			await folder.dblclick({ position: { x: 100, y: 10 } });
			await expect(folder).toHaveAttribute('aria-expanded', 'true');
			await expect(files).toHaveCount(3);
			await tree.locator('[data-history-path="src/first.ts"]').dblclick();
			await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.opened.at(-1)?.options)).toEqual({ pinned: true, preserveFocus: false });
			await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.opened.at(-1)?.resource)).toContain('first.ts');
		});

		test(`virtualized commits hide their details card when scrolled away (${locale})`, async function () {
			const { page } = browserTests;
			await page.goto(`/scmHistory.html?locale=${locale}`);
			await page.waitForFunction(() => !!window.ashSCMHistoryIntegration);
			await page.evaluate(() => window.ashSCMHistoryIntegration.setHistoryItems('original'));
			const tree = page.locator('.ash-scm-graph-tree');
			const first = tree.locator('[data-history-item-id="original-0"]');
			await expect(first).toBeVisible();
			await first.locator('.ash-scm-graph-subject').hover();
			const hover = page.getByRole('tooltip').filter({ has: page.locator('.ash-scm-graph-hover') });
			await expect(hover).toContainText('original details 0');
			await hover.hover();
			const viewport = page.locator('.ash-scm-graph .ash-scrollbar-viewport');
			await viewport.evaluate(element => { element.scrollTop = 1600; element.dispatchEvent(new Event('scroll')); });
			await expect(first).toHaveCount(0);
			await expect(hover).toHaveCount(0);
			await viewport.evaluate(element => { element.scrollTop = 0; element.dispatchEvent(new Event('scroll')); });
			await expect(first).toBeVisible();
			await first.locator('.ash-scm-graph-subject').hover();
			await expect(hover).toContainText('original details 0');
		});

		test(`rewritten history keeps logical focus on a visible replacement (${locale})`, async function () {
			const { page } = browserTests;
			await page.goto(`/scmHistory.html?locale=${locale}`);
			await page.waitForFunction(() => !!window.ashSCMHistoryIntegration);
			await page.evaluate(async () => {
				await window.ashSCMHistoryIntegration.setHistoryItems('original');
				window.ashSCMHistoryIntegration.setTheme(2);
			});
			const tree = page.locator('.ash-scm-graph-tree');
			await expect(tree.locator('[data-history-item-id="original-0"]')).toBeVisible();
			await tree.focus();
			await tree.press('End');
			await expect(tree.getByRole('treeitem').filter({ has: page.locator('[data-history-item-id="original-99"]') })).toHaveAttribute('aria-selected', 'true');
			await page.evaluate(() => window.ashSCMHistoryIntegration.setHistoryItems('rewritten'));
			await expect(tree).toBeFocused();
			const focusedCommit = () => tree.evaluate(element => {
				const row = element.ownerDocument.getElementById(element.getAttribute('aria-activedescendant') ?? '');
				return row?.querySelector<HTMLElement>('[data-history-item-id]')?.dataset.historyItemId;
			});
			await expect.poll(focusedCommit).toMatch(/^rewritten-\d+$/u);
			const replacement = await focusedCommit();
			const row = tree.getByRole('treeitem').filter({ has: page.locator(`[data-history-item-id="${replacement}"]`) });
			await expect(row).toBeInViewport();
			await expect(tree.getByRole('treeitem', { selected: true })).toHaveCount(0);
			await tree.press('ArrowDown');
			await expect.poll(focusedCommit).not.toBe(replacement);
			await expect.poll(focusedCommit).toMatch(/^rewritten-\d+$/u);
		});
	}

	test('expanded file rows stay virtualized and retain selection through refresh', async function () {
		const { page } = browserTests;
		await page.goto('/scmHistory.html?manyChanges');
		const tree = page.locator('.ash-scm-graph-tree');
		await tree.focus();
		await tree.press('Home');
		await tree.press('ArrowRight');
		await expect(tree.getByRole('treeitem', { name: /file-000.ts/u })).toBeVisible();
		await tree.press('End');
		const last = tree.getByRole('treeitem', { name: /file-199.ts/u });
		await expect(last).toHaveAttribute('aria-selected', 'true');
		await expect(last).toHaveAttribute('aria-posinset', '200');
		await expect(last).toHaveAttribute('aria-setsize', '200');
		expect(await tree.getByRole('treeitem').count()).toBeLessThan(100);
		await page.evaluate(() => window.ashSCMHistoryIntegration.refresh());
		const viewport = page.locator('.ash-scm-graph .ash-scrollbar-viewport');
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBe(0);
		await tree.press('ArrowUp');
		await expect(tree.getByRole('treeitem', { name: /file-198.ts/u })).toHaveAttribute('aria-selected', 'true');
		await tree.press('ArrowDown');
		await expect(last).toHaveAttribute('aria-selected', 'true');
		await expect(last).toBeVisible();
		expect(await page.evaluate(() => window.ashSCMHistoryIntegration.changeReads)).toBe(1);
		await tree.press('Home');
		await expect(tree.getByRole('treeitem', { name: /History metadata:/u })).toBeVisible();
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`loading another commit preserves expanded file rows (${locale})`, async function () {
			const { page } = browserTests;
			await page.goto(`/scmHistory.html?paging&manual&changes&locale=${locale}`);
			const tree = page.locator('.ash-scm-graph-tree');
			const first = tree.getByRole('treeitem').filter({ has: page.locator('[data-history-item-id="paging-0"]') });
			const second = tree.getByRole('treeitem').filter({ has: page.locator('[data-history-item-id="paging-1"]') });
			await first.click();
			const file = tree.locator('[data-history-tree-id="file:paging-0:src/first.ts"]');
			await expect(file).toBeVisible();
			const retainedFile = await file.elementHandle();
			const retainedActions = await second.locator('.ash-scm-graph-actions').elementHandle();
			try {
				await second.click();
				await expect(tree.locator('[data-history-tree-id="file:paging-1:src/first.ts"]')).toBeVisible();
				expect(await retainedFile!.evaluate(element => element.isConnected)).toBe(true);
				expect(await retainedActions!.evaluate(element => element.isConnected)).toBe(true);
				await expect(first).toHaveAttribute('aria-expanded', 'true');
				await second.press('ArrowLeft');
				await expect(second).toHaveAttribute('aria-expanded', 'false');
				await second.press('ArrowRight');
				await expect(second).toHaveAttribute('aria-expanded', 'true');
				expect(await page.evaluate(() => window.ashSCMHistoryIntegration.changeReads)).toBe(2);
				expect(await retainedFile!.evaluate(element => element.isConnected)).toBe(true);
			} finally {
				await retainedFile?.dispose();
				await retainedActions?.dispose();
			}
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`expanded files use one tree selection and full-width rows (${locale})`, async function () {
			const { page } = browserTests;
			await page.goto(`/scmHistory.html?changes&locale=${locale}`);
			const tree = page.locator('.ash-scm-graph-tree');
			const commit = tree.getByRole('treeitem', { name: /History metadata:/u });
			const fileRows = tree.getByRole('treeitem').filter({ has: page.locator('.ash-scm-graph-change') });
			const outside = page.locator('#outside');
			await commit.locator('.ash-scm-graph-row').click({ position: { x: 50, y: 10 } });
			await expect(commit).toHaveAttribute('aria-expanded', 'true');
			await expect(fileRows).toHaveCount(3);
			for (const mode of ['list', 'tree'] as const) {
				await page.evaluate(mode => window.ashSCMHistoryIntegration.setViewMode(mode), mode);
				await expect(fileRows).toHaveCount(3);
				for (const width of [280, 560]) {
					await page.evaluate(width => window.ashSCMHistoryIntegration.resize(width), width);
					for (let theme = 0; theme < 4; theme++) {
						await page.evaluate(index => window.ashSCMHistoryIntegration.setTheme(index), theme);
						await fileRows.first().click({ position: { x: 100, y: 10 } });
						await expect(fileRows.first()).toHaveAttribute('aria-selected', 'true');
						await expect(commit).toHaveAttribute('aria-selected', 'false');
						await expect(tree.locator('.ash-tree-row.selected')).toHaveCount(1);
						const bounds = await tree.boundingBox();
						for (const row of [commit, fileRows.first(), fileRows.last()]) {
							const rowBounds = (await row.boundingBox())!;
							expect(rowBounds.x).toBeCloseTo(bounds!.x, 1);
							expect(rowBounds.width).toBeCloseTo(bounds!.width, 1);
							expect(rowBounds.height).toBe(22);
						}
						await outside.hover();
						await outside.focus();
						await expect(commit).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
						await expectSelectionColor(fileRows.first(), '--ash-list-inactiveSelectionBackground');
						if (theme >= 2) await expectVisibleFocusOutline(fileRows.first());
						await page.keyboard.press('Tab');
						await tree.focus();
						await expectSelectionColor(fileRows.first(), '--ash-list-activeSelectionBackground');
						await expectVisibleFocusOutline(fileRows.first());
						await fileRows.last().hover();
						await expect(fileRows.nth(1)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
						if (width === 280 && theme === 1) await browserTests.info.attach(`history-file-${locale}-${mode}`, { body: await tree.screenshot(), contentType: 'image/png' });
					}
				}
			}
			const selectedId = await fileRows.first().getAttribute('data-tree-id');
			await page.evaluate(() => window.ashSCMHistoryIntegration.refresh());
			await expect(commit).toHaveAttribute('aria-expanded', 'true');
			await expect(tree.locator('.ash-tree-row.selected')).toHaveAttribute('data-tree-id', selectedId!);
			await tree.press('Escape');
			await expect(tree.locator('.ash-tree-row.selected')).toHaveCount(0);
			await expect(fileRows).toHaveCount(3);
		});

		test(`global header action visibility updates existing views and preserves explicit policies (${locale})`, async function () {
			const { page } = browserTests;
			const testInfo = browserTests.info;

			await page.goto(`/scmHistory.html?headerActions&locale=${locale}`);
			const outside = page.locator('#outside');
			const defaultPane = page.locator('[data-view-id="default"]');
			const defaultHeader = defaultPane.locator('.ash-pane-view-header-button');
			const defaultActions = defaultPane.locator('.ash-pane-view-header-actions');
			const graphActions = page.locator('[data-view-id="fixture.history"] .ash-pane-view-header-actions');
			const alwaysPane = page.locator('[data-view-id="always"]');
			const alwaysActions = alwaysPane.locator('.ash-pane-view-header-actions');
			const retained = await defaultActions.elementHandle();
			await outside.hover();
			await outside.focus();
			await expect(defaultActions).toBeHidden();
			await page.evaluate(async () => {
				await window.ashSCMHistoryIntegration.setAlwaysShowHeaderActions(true);
				window.ashSCMHistoryIntegration.addDefaultView();
			});
			const lateActions = page.locator('[data-view-id="late-default"] .ash-pane-view-header-actions');
			await expect(lateActions).toBeVisible();
			for (let theme = 0; theme < 4; theme++) {
				await page.evaluate(index => window.ashSCMHistoryIntegration.setTheme(index), theme);
				await page.evaluate(() => window.ashSCMHistoryIntegration.setAlwaysShowHeaderActions(true));
				await expect(defaultActions).toBeVisible();
				expect(await defaultPane.evaluate(element => element.matches(':hover, :focus-within'))).toBe(false);
				await defaultHeader.press('ArrowLeft');
				await expect(defaultActions).toBeHidden();
				await defaultHeader.press('ArrowRight');
				await outside.focus();
				await expect(defaultActions).toBeVisible();
				await alwaysPane.locator('.ash-pane-view-header-button').press('ArrowLeft');
				await outside.focus();
				await expect(alwaysActions).toBeVisible();
				await page.evaluate(() => window.ashSCMHistoryIntegration.setAlwaysShowHeaderActions(false));
				await expect(defaultActions).toBeHidden();
				await expect(graphActions).toBeVisible();
				await expect(alwaysActions).toBeVisible();
				await expect(lateActions).toBeHidden();
				await defaultHeader.focus();
				await expect(defaultActions).toBeVisible();
				await outside.focus();
				await expect(defaultActions).toBeHidden();
			}
			expect(await retained!.evaluate(element => element.isConnected)).toBe(true);
			await retained?.dispose();
			await testInfo.attach(`header-actions-${locale}`, { body: await page.locator('#history-root').screenshot(), contentType: 'image/png' });
		});

		test(`history title actions remain visible while expanded without hover or focus (${locale})`, async function () {
			const { page } = browserTests;
			const testInfo = browserTests.info;

			await page.goto(`/scmHistory.html?headerActions&locale=${locale}`);
			const history = page.locator('[data-view-id="fixture.history"]');
			const header = history.locator('.ash-pane-view-header-button');
			const actions = history.locator('.ash-pane-view-header-actions');
			const keyboardAction = actions.locator('button:enabled').first();
			const outside = page.locator('#outside');
			const defaultPane = page.locator('[data-view-id="default"]');
			const defaultActions = defaultPane.locator('.ash-pane-view-header-actions');
			const alwaysPane = page.locator('[data-view-id="always"]');
			const alwaysActions = alwaysPane.locator('.ash-pane-view-header-actions');
			await expect(actions.getByRole('button').first()).toBeVisible();
			const retainedActions = await actions.elementHandle();
			for (let theme = 0; theme < 4; theme++) {
				await page.evaluate(index => window.ashSCMHistoryIntegration.setTheme(index), theme);
				await outside.hover();
				await outside.focus();
				expect(await history.evaluate(element => element.matches(':hover, :focus-within'))).toBe(false);
				await expect(actions).toHaveCSS('visibility', 'visible');
				await expect(actions.getByRole('button').first()).toBeVisible();
				await expect(defaultActions).toBeHidden();
				await defaultPane.hover();
				await expect(defaultActions).toBeVisible();
				await outside.hover();
				await defaultPane.locator('.ash-pane-view-header-button').focus();
				await expect(defaultActions).toBeVisible();
				await outside.focus();
				await expect(defaultActions).toBeHidden();
				await header.press('ArrowLeft');
				await expect(header).toHaveAttribute('aria-expanded', 'false');
				await expect(actions).toBeHidden();
				await header.press('ArrowRight');
				await expect(header).toHaveAttribute('aria-expanded', 'true');
				await expect(actions).toBeVisible();
				await header.press('Tab');
				await expect(keyboardAction).toBeFocused();
				await expectVisibleFocusOutline(keyboardAction);
				await outside.focus();
				await expect(actions).toBeVisible();
				await alwaysPane.locator('.ash-pane-view-header-button').press('ArrowLeft');
				await outside.focus();
				await expect(alwaysActions).toBeVisible();
				await testInfo.attach(`history-title-${locale}-${theme}`, { body: await history.locator('.ash-pane-view-header').screenshot(), contentType: 'image/png' });
			}
			expect(await retainedActions!.evaluate(element => element.isConnected)).toBe(true);
			await retainedActions?.dispose();
		});
	}

	for (const locale of ['en', 'zh-CN']) test(`history labels name the upstream separately and prefer HEAD on shared commits (${locale})`, async function () {
		const { page } = browserTests;
		await page.goto(`/scmHistory.html?locale=${locale}`);
		await expect(page.getByRole('treeitem', { name: /History metadata:/u })).toBeVisible();
		const references = await page.evaluate(() => {
			const head = { id: 'refs/heads/main', name: 'main', revision: 'local', category: 'localBranch' };
			const remote = { id: 'refs/remotes/origin/main', name: 'origin/main', revision: 'remote', category: 'remoteBranch' };
			const other = { id: 'refs/remotes/aaa/topic', name: 'aaa/topic', revision: 'remote', category: 'remoteBranch' };
			const items = [
				{ id: 'local', parentIds: ['remote'], subject: 'Local commit', message: '', references: [head] },
				{ id: 'remote', parentIds: [], subject: 'Upstream commit', message: '', references: [other, remote] },
			];
			window.ashSCMHistoryIntegration.setHistoryReferences({ head, remote }, items);
			return { head, remote, other, items };
		});
		const upstream = page.locator('[data-history-item-id="remote"]');
		const badge = upstream.getByRole('button', { name: 'origin/main', exact: true });
		await expect(badge.locator('.ash-scm-graph-label-name')).toHaveText('origin/main');
		await expect(upstream.getByRole('button', { name: 'aaa/topic', exact: true })).toHaveClass(/icon-only/u);
		await expect(page.locator('[data-history-item-id="local"] .ash-scm-graph-label-name')).toHaveText('main');
		for (const width of [280, 560]) {
			await page.evaluate(width => window.ashSCMHistoryIntegration.resize(width), width);
			await expect(badge).toBeVisible();
			expect(await badge.evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(18);
		}
		await badge.focus();
		await expect(badge).toBeFocused();
		const retained = await upstream.elementHandle();
		await page.evaluate(({ head, other, items }) => window.ashSCMHistoryIntegration.setHistoryReferences({ head, remote: other }, items), references);
		await expect(upstream.locator('.ash-scm-graph-label-name')).toHaveText('aaa/topic');
		await expect(badge).toHaveClass(/icon-only/u);
		expect(await retained!.evaluate(element => element.isConnected)).toBe(true);
		await retained?.dispose();
		await page.evaluate(() => {
			const head = { id: 'refs/heads/main', name: 'main', revision: 'remote', category: 'localBranch' };
			const remote = { id: 'refs/remotes/origin/main', name: 'origin/main', revision: 'remote', category: 'remoteBranch' };
			window.ashSCMHistoryIntegration.setHistoryReferences({ head, remote }, [
				{ id: 'remote', parentIds: [], subject: 'Upstream commit', message: '', references: [remote, head] },
			]);
		});
		await expect(upstream.locator('.ash-scm-graph-label-name')).toHaveText('main');
		await expect(badge).toHaveClass(/icon-only/u);
	});

	test('history rows retain identity and reserve title width when the pane resizes', async function () {
		const { page } = browserTests;

		const commit = page.getByRole('treeitem', { name: /History metadata:/u });
		const retainedCommit = await commit.elementHandle();
		const retainedActions = await commit.locator('.ash-scm-graph-actions').elementHandle();
		for (const width of [280, 560]) {
			await page.evaluate(width => window.ashSCMHistoryIntegration.resize(width), width);
			expect(await retainedCommit!.evaluate(element => element.isConnected)).toBe(true);
			expect(await retainedActions!.evaluate(element => element.isConnected)).toBe(true);
			await expect(commit.locator('.ash-scm-graph-metadata')).toHaveCount(0);
			const geometry = await commit.evaluate(element => {
				const graph = element.querySelector('.ash-scm-graph-graph')!.getBoundingClientRect();
				const title = element.querySelector('.ash-scm-graph-subject')!.getBoundingClientRect();
				const row = element.querySelector('.ash-scm-graph-row')!.getBoundingClientRect();
				return { left: title.left - graph.right, right: row.right - title.right, rowHeight: row.height, graphHeight: graph.height };
			});
			expect(geometry.left).toBeCloseTo(0, 1);
			expect(geometry.right).toBeCloseTo(8, 1);
			expect(geometry.rowHeight).toBe(22);
			expect(geometry.graphHeight).toBe(22);
		}
		const subject = commit.locator('.ash-scm-graph-subject');
		const restingTitle = await subject.boundingBox();
		await commit.locator('.ash-scm-graph-row').hover({ position: { x: 80, y: 10 } });
		expect(await subject.boundingBox()).toEqual(restingTitle);
		const overlay = commit.locator('.ash-scm-graph-overlay');
		await expect(overlay.locator('.ash-scm-graph-actions')).toBeVisible();
		await expect.poll(() => overlay.evaluate(element => {
			const style = getComputedStyle(element, '::before');
			return { mask: style.maskImage, opacity: style.opacity, pointerEvents: style.pointerEvents };
		})).toMatchObject({ mask: expect.stringContaining('linear-gradient'), opacity: '1', pointerEvents: 'none' });
		await browserTests.info.attach('scm-history-row-overlay', { body: await commit.screenshot(), contentType: 'image/png' });
		await retainedCommit?.dispose();
		await retainedActions?.dispose();
	});

	test('history graph aligns with the pane chevron and preserves padding around Open Changes', async function () {
		const { page } = browserTests;
		for (const [locale, modernUI] of [['en', false], ['zh-CN', false], ['en', true], ['zh-CN', true]] as const) {
			await page.goto(`/scmHistory.html?headerActions&locale=${locale}${modernUI ? '&modernUI' : ''}`);
			const pane = page.locator('[data-view-id="fixture.history"]');
			const commit = pane.getByRole('treeitem', { name: /History metadata:/u });
			const row = commit.locator('.ash-scm-graph-row');
			const openChanges = row.locator('[data-action-id="workbench.scm.action.graph.viewChanges"] > button');
			await expect(commit).toBeVisible();
			for (const width of [280, 560]) {
				await page.evaluate(width => window.ashSCMHistoryIntegration.resize(width), width);
				await row.hover({ position: { x: 80, y: 10 } });
				await expect(openChanges).toBeVisible();
				const geometry = await commit.evaluate(element => {
					const pane = element.closest('.ash-pane-view')!;
					const chevron = pane.querySelector('.ash-pane-view-header-twisty-container')!.getBoundingClientRect();
					const graph = element.querySelector<SVGSVGElement>('.ash-scm-graph-graph')!;
					const point = graph.createSVGPoint();
					point.x = Number(graph.dataset.nodeX);
					const action = element.querySelector('[data-action-id="workbench.scm.action.graph.viewChanges"] > button')!.getBoundingClientRect();
					const labels = element.querySelector('.ash-scm-graph-label-container')!.getBoundingClientRect();
					return {
						axisOffset: point.matrixTransform(graph.getScreenCTM()!).x - (chevron.left + chevron.width / 2),
						trailingInset: element.getBoundingClientRect().right - action.right,
						labelsBeforeAction: labels.right <= action.left,
					};
				});
				expect(geometry.axisOffset).toBeCloseTo(0, 1);
				expect(geometry.trailingInset).toBeCloseTo(modernUI ? 4 : 18, 1);
				expect(geometry.labelsBeforeAction).toBe(true);
				await browserTests.info.attach(`scm-row-layout-${locale}-${modernUI ? 'modern' : 'classic'}-${width}.png`, { body: await pane.screenshot(), contentType: 'image/png' });
			}
		}
	});

	for (const locale of ['en', 'zh-CN']) for (const modernUI of [false, true]) test(`history rows follow the shared scrollbar policy (${locale}, ${modernUI ? 'modern' : 'flat'})`, async function () {
		const { page } = browserTests;
		await page.goto(`/scmHistory.html?paging&manual&locale=${locale}${modernUI ? '&modernUI' : ''}`);
		const graph = page.locator('.ash-scm-graph');
		const tree = graph.locator('.ash-scm-graph-tree');
		const row = tree.getByRole('treeitem').filter({ has: page.locator('[data-history-item-id="paging-0"]') });
		const viewport = graph.locator('.ash-scm-graph-viewport > .ash-scrollbar-viewport');
		const track = graph.locator('.ash-scm-graph-viewport > .ash-scrollbar-track-vertical');
		const action = row.locator('[data-action-id="workbench.scm.action.graph.viewChanges"] > button');
		await row.click({ position: { x: 70, y: 10 } });
		await expect(row).toHaveAttribute('aria-selected', 'true');
		for (const width of [280, 560]) {
			await page.evaluate(width => window.ashSCMHistoryIntegration.resize(width), width);
			for (let theme = 0; theme < 4; theme++) {
				await page.evaluate(index => window.ashSCMHistoryIntegration.setTheme(index), theme);
				await row.hover({ position: { x: 70, y: 10 } });
				await expect(track).toHaveCSS('opacity', '1');
				await expect(action).toBeVisible();
				const geometry = await row.evaluate(row => {
					const graph = row.closest('.ash-scm-graph')!;
					const viewport = graph.querySelector<HTMLElement>('.ash-scm-graph-viewport > .ash-scrollbar-viewport')!;
					const track = graph.querySelector('.ash-scm-graph-viewport > .ash-scrollbar-track-vertical')!.getBoundingClientRect();
					const button = row.querySelector('[data-action-id="workbench.scm.action.graph.viewChanges"] > button')!;
					const action = button.getBoundingClientRect();
					const icon = button.querySelector('.ash-icon')!.getBoundingClientRect();
					const bounds = row.getBoundingClientRect();
					const hit = row.ownerDocument.elementFromPoint(action.right - 1, action.top + action.height / 2);
					return {
						trackWidth: track.width,
						selectionGap: track.left - bounds.right,
						actionGap: track.left - action.right,
						actionInset: bounds.right - action.right,
						buttonWidth: action.width,
						buttonHeight: action.height,
						trailingPadding: Number.parseFloat(getComputedStyle(button).paddingInlineEnd),
						iconInset: bounds.right - icon.right,
						nativeGutter: viewport.offsetWidth - viewport.clientWidth,
						canClickTrailingEdge: hit === button || button.contains(hit),
					};
				});
				expect(geometry).toEqual({ trackWidth: modernUI ? 8 : 10, selectionGap: modernUI ? -4 : -10, actionGap: modernUI ? 0 : 8, actionInset: modernUI ? 4 : 18, buttonWidth: 22, buttonHeight: 22, trailingPadding: 0, iconInset: modernUI ? 7 : 21, nativeGutter: 0, canClickTrailingEdge: true });
			}
			const before = await row.boundingBox();
			await page.locator('#outside').hover();
			await expect(track).toHaveCSS('opacity', '0');
			const after = await row.boundingBox();
			expect({ x: after!.x, width: after!.width }).toEqual({ x: before!.x, width: before!.width });
		}
		if (modernUI) {
			await row.hover({ position: { x: 70, y: 10 } });
			await expect(action).toBeVisible();
			try {
				await page.evaluate(() => window.ashSCMHistoryIntegration.setScrollbarSize(14));
				const widerTrack = await row.evaluate(row => {
					const track = row.closest('.ash-scm-graph')!.querySelector('.ash-scm-graph-viewport > .ash-scrollbar-track-vertical')!.getBoundingClientRect();
					const action = row.querySelector('[data-action-id="workbench.scm.action.graph.viewChanges"] > button')!.getBoundingClientRect();
					return { trackWidth: track.width, actionGap: track.left - action.right, selectionGap: track.left - row.getBoundingClientRect().right, padding: Number.parseFloat(getComputedStyle(row).paddingInlineEnd) };
				});
				expect(widerTrack).toEqual({ trackWidth: 14, actionGap: 0, selectionGap: -10, padding: 10 });
			} finally { await page.evaluate(() => window.ashSCMHistoryIntegration.setScrollbarSize(8)); }
		}
		await row.hover({ position: { x: 70, y: 10 } });
		await expect(track).toHaveCSS('opacity', '1');
		const thumb = await track.locator('.ash-scrollbar-thumb').boundingBox();
		await page.mouse.move(thumb!.x + thumb!.width / 2, thumb!.y + thumb!.height / 2);
		await page.mouse.down();
		try {
			await page.mouse.move(thumb!.x + thumb!.width / 2, thumb!.y + thumb!.height / 2 + 40);
		} finally { await page.mouse.up(); }
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
		await tree.focus();
		await tree.press('Home');
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBe(0);
		await tree.press('End');
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
		await tree.press('Home');
		await expect(row).toBeInViewport();
		await expect(action).toBeVisible();
		await action.focus();
		await expect(action).toBeFocused();
		await expectVisibleFocusOutline(action);
		await browserTests.info.attach(`scm-scrollbar-gap-${locale}-${modernUI ? 'modern' : 'classic'}.png`, { body: await graph.screenshot(), contentType: 'image/png' });
		const longRowWidth = (await row.boundingBox())!.width;
		await page.evaluate(() => window.ashSCMHistoryIntegration.setHistoryReferences({}, [
			{ id: 'paging-0', parentIds: [], subject: 'Paging commit 0', message: '' },
		]));
		await expect.poll(() => viewport.evaluate(element => element.scrollHeight <= element.clientHeight)).toBe(true);
		expect((await row.boundingBox())!.width).toBe(longRowWidth);
	});

	test('history actions reveal on hover or keyboard focus without following retained row focus', async function () {
		const { page } = browserTests;
		await page.goto('/scmHistory.html?changes');
		const tree = page.locator('.ash-scm-graph-tree');
		const commit = tree.getByRole('treeitem', { name: /History metadata:/u });
		const row = commit.locator('.ash-scm-graph-row');
		const actions = row.locator('.ash-scm-graph-actions');
		const retainedActions = await actions.elementHandle();
		const outside = page.locator('#outside');
		try {
			for (let theme = 0; theme < 4; theme++) {
				await page.evaluate(index => window.ashSCMHistoryIntegration.setTheme(index), theme);
				await commit.locator('.ash-scm-graph-subject').click({ position: { x: 3, y: 8 } });
				await outside.hover();
				await expect(commit.locator('.ash-scm-graph-commit')).toHaveClass(/focused/u);
				await expect(actions).toBeHidden();
				await expect(actions).toHaveCSS('pointer-events', 'none');
				await tree.press('Home');
				await expect(actions).toBeVisible();
				await outside.click();
				await expect(actions).toBeHidden();
				await row.hover({ position: { x: 80, y: 10 } });
				await expect(actions).toBeVisible();
				expect(await retainedActions!.evaluate(element => element.isConnected)).toBe(true);
				await outside.hover();
				await expect(actions).toBeHidden();
			}
			await tree.press('Home');
			if (await commit.getAttribute('aria-expanded') === 'false') { await tree.press('ArrowRight'); }
			await tree.press('ArrowRight');
			const file = tree.locator('.ash-scm-graph-change-row').first();
			const fileActions = file.locator('.ash-scm-graph-actions');
			await expect(fileActions).toBeVisible();
			await outside.click();
			await expect(fileActions).toBeHidden();
			await file.locator('.ash-scm-graph-change').click();
			await outside.hover();
			await expect(fileActions).toBeHidden();
			await file.hover();
			await expect(fileActions).toBeVisible();
		} finally {
			await retainedActions?.dispose();
		}
	});

	test('Open Changes activates from the inline toolbar without toggling the commit', async function () {
		const { page } = browserTests;
		await page.goto('/scmHistory.html?changes');
		const tree = page.locator('.ash-scm-graph-tree');
		const commit = tree.getByRole('treeitem', { name: /History metadata:/u });
		const action = commit.getByRole('button', { name: 'Open Changes', exact: true });
		await tree.press('Home');
		await tree.press('Tab');
		await page.keyboard.press('Tab');
		await page.keyboard.press('Tab');
		await expect(action).toBeFocused();
		await expect(commit).toHaveAttribute('aria-expanded', 'false');
		for (const [index, key] of ['Enter', 'Space'].entries()) {
			await action.press(key);
			await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.opened.length)).toBe(index + 1);
			await expect(commit).toHaveAttribute('aria-expanded', 'false');
		}
		await action.click();
		await expect.poll(() => page.evaluate(() => window.ashSCMHistoryIntegration.opened.length)).toBe(3);
		await expect(commit).toHaveAttribute('aria-expanded', 'false');
	});

	test('floating history actions preserve the complete keyboard focus outline across themes', async function () {
		const { page } = browserTests;

		const commit = page.getByRole('treeitem', { name: /History metadata:/u });
		for (let theme = 0; theme < 4; theme++) {
			await page.evaluate(index => window.ashSCMHistoryIntegration.setTheme(index), theme);
			await page.keyboard.press('Tab');
			await page.locator('.ash-scm-graph-tree').focus();
			await page.locator('.ash-scm-graph-tree').press('Home');
			const row = commit.locator('.ash-scm-graph-row');
			await row.hover({ position: { x: 80, y: 10 } });
			await expect(commit.locator('.ash-scm-graph-actions')).toBeVisible();
			await expectVisibleFocusOutline(commit);
			await commit.locator('.ash-scm-graph-actions button').first().click({ trial: true });
			if (theme === 0) {
				await page.locator('.ash-scm-graph-tree').press('Tab');
				await expect(commit.getByRole('button', { name: 'metadata-topic', exact: true })).toBeFocused();
				await page.keyboard.press('Tab');
				await expect(commit.getByRole('button', { name: 'metadata-v1', exact: true })).toBeFocused();
				await page.keyboard.press('Tab');
				await expect(commit.locator('.ash-scm-graph-actions button').first()).toBeFocused();
				await page.locator('.ash-scm-graph-tree').focus();
				await page.locator('.ash-scm-graph-tree').press('Home');
			}
			await browserTests.info.attach(`history-focus-${theme}`, { body: await row.screenshot(), contentType: 'image/png' });
		}
	});

	test('commit details preserve code whitespace, metadata, scrolling and long-title geometry', async function () {
		const { page } = browserTests;

		const { hash, timestamp, subject, message: body } = await page.evaluate(() => window.ashSCMHistoryIntegration);
		const commit = page.getByRole('treeitem', { name: /History metadata:/u });
		const hover = page.getByRole('tooltip').filter({ has: page.locator('.ash-scm-graph-hover') });
		await commit.locator('.ash-scm-graph-subject').hover({ position: { x: 3, y: 8 } });
		await expect(hover.locator('.ash-scm-graph-hover-subject')).toHaveText(subject);
		await expect(hover.locator('.ash-scm-graph-hover-author > span[title]')).toHaveText('History Author');
		await expect(hover.locator('.ash-scm-graph-hover-author > span[title]')).toHaveAttribute('title', 'history@example.invalid');
		await expect(hover.locator('time')).toHaveAttribute('datetime', new Date(Number(timestamp) * 1000).toISOString());
		expect(await hover.locator('.ash-scm-graph-hover-message pre code').textContent()).toBe(`${body.replace(/^ {4}/gm, '')}\n`);
		const messageScroll = hover.getByRole('region', { name: 'Commit message', exact: true });
		const messageViewport = messageScroll.locator('.ash-scrollbar-viewport');
		await expect(messageScroll).toHaveCSS('height', '180px');
		await expect(messageViewport).toHaveCSS('scrollbar-width', 'none');
		await messageScroll.focus();
		await expect(messageScroll.locator('.ash-scrollbar-track-vertical')).toHaveAttribute('data-visibility', 'auto');
		await messageViewport.hover();
		await expect(messageScroll.locator('.ash-scrollbar-track-vertical')).toHaveCSS('opacity', '1');
		await messageScroll.press('End');
		await expect.poll(() => messageViewport.evaluate(element => element.scrollTop > 0 && Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop) <= 1)).toBe(true);
		await messageScroll.press('Home');
		await expect.poll(() => messageViewport.evaluate(element => element.scrollTop)).toBe(0);
		await messageViewport.hover();
		await page.mouse.wheel(0, 160);
		await expect.poll(() => messageViewport.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
		await expect(hover.locator('.ash-scm-graph-hover-statistics > span')).toHaveText(['2 files changed', '2 insertions(+)', '0 deletions(-)']);
		await expect(hover.locator('.ash-scm-graph-hover-hash')).toHaveAttribute('title', hash);
		await expect(hover.getByRole('group', { name: 'History references', exact: true })).toContainText('metadata-topic');
		await expect(hover.getByRole('group', { name: 'History references', exact: true })).toContainText('metadata-v1');
		const contentGeometry = await hover.evaluate(element => {
			const tooltip = element.closest<HTMLElement>('.ash-hover')!;
			const bounds = tooltip.getBoundingClientRect();
			const range = element.ownerDocument.createRange();
			range.selectNodeContents(element.querySelector('.ash-scm-graph-hover-subject')!);
			return {
				horizontalOverflow: tooltip.scrollWidth > tooltip.clientWidth,
				fullTitleInsideCard: [...range.getClientRects()].every(rect => rect.left >= bounds.left && rect.right <= bounds.right),
			};
		});
		expect(contentGeometry).toEqual({ horizontalOverflow: false, fullTitleInsideCard: true });
		const openOnGitHub = hover.getByRole('button', { name: 'Open on GitHub', exact: true });
		await expect(openOnGitHub).toBeVisible();
		await expect(openOnGitHub).toHaveText('Open on GitHub');
		await expect(openOnGitHub.locator('.ash-icon')).toHaveAttribute('aria-hidden', 'true');
		await browserTests.info.attach('scm-history-hover', { body: await hover.screenshot(), contentType: 'image/png' });
	});

	test('commit details render Markdown within the existing themed and keyboard-accessible hover', async function () {
		const { page } = browserTests;
		await page.goto('/scmHistory.html?markdown&locale=zh-CN');
		const tree = page.locator('.ash-scm-graph-tree');
		const hover = page.getByRole('tooltip').filter({ has: page.locator('.ash-scm-graph-hover') });
		for (let theme = 0; theme < 4; theme++) {
			await page.evaluate(index => window.ashSCMHistoryIntegration.setTheme(index), theme);
			await tree.focus();
			await tree.press('Home');
			await tree.press('Alt+ArrowDown');
			const message = hover.locator('.ash-scm-graph-hover-message');
			await expect(message.locator('h2')).toHaveText(['Why', 'What changed']);
			await expect(message.locator('strong')).toHaveText('commit details');
			await expect(message.locator('li')).toHaveText(['Headings and lists', 'Documentation']);
			await expect(message.locator('p code')).toHaveText('Markdown');
			await expect(message.locator('pre code')).toHaveText('const message = "rendered";');
			await expect(message.locator('script')).toHaveCount(0);
			await expect(message.locator('a[href^="command:"]')).toHaveCount(0);
			await expect(message.locator('a[href]')).toHaveAttribute('href', 'https://example.invalid/docs');
			await expect(message).toHaveCSS('white-space', 'normal');
			expect(await message.evaluate(element => {
				const heading = element.querySelector('h2')!;
				const link = element.querySelector('a[href]')!;
				return {
					headingIsLarger: parseFloat(getComputedStyle(heading).fontSize) > parseFloat(getComputedStyle(element).fontSize),
					linkIsDistinct: getComputedStyle(link).color !== getComputedStyle(element).color,
					inheritsHoverText: getComputedStyle(element).color === getComputedStyle(element.closest('.ash-hover')!).color
						&& getComputedStyle(element).fontSize === getComputedStyle(element.closest('.ash-hover')!).fontSize,
					fitsCard: element.scrollWidth <= element.clientWidth,
				};
			})).toEqual({ headingIsLarger: true, linkIsDistinct: true, inheritsHoverText: true, fitsCard: true });
			await expect(hover.getByRole('region', { name: '提交消息', exact: true })).toBeVisible();
			await hover.getByRole('link', { name: 'Documentation', exact: true }).focus();
			await expect(hover.getByRole('link', { name: 'Documentation', exact: true })).toBeFocused();
			await browserTests.info.attach(`scm-history-markdown-${theme}`, { body: await hover.screenshot(), contentType: 'image/png' });
			await page.keyboard.press('Escape');
			await expect(hover).toHaveCount(0);
			await expect(tree).toBeFocused();
		}
	});

	test('slow pointer movement and action tooltip delays retain the details card', async function () {
		const { page } = browserTests;

		// Own the timing instead of depending on the platform's default hover delay.
		const hoverDelay = 500;
		await page.evaluate(delay => window.ashSCMHistoryIntegration.setHoverDelay(delay), hoverDelay);
		await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
		await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
		const commit = page.getByRole('treeitem', { name: /History metadata:/u });
		const hover = page.getByRole('tooltip').filter({ has: page.locator('.ash-scm-graph-hover') });
		await commit.locator('.ash-scm-graph-subject').hover({ position: { x: 3, y: 8 } });
		await page.clock.runFor(hoverDelay - 1);
		await expect(hover).toHaveCount(0);
		await page.clock.runFor(1);
		await expect(hover).toBeVisible();
		const pointerCopy = hover.getByRole('button', { name: 'Copy Commit Hash', exact: true });
		const hoverId = await hover.getAttribute('id');
		// The hover anchors to content; Flat's row background also extends beneath the track.
		const commitBounds = (await commit.locator('.ash-scm-graph-commit').boundingBox())!;
		const hoverBounds = (await hover.boundingBox())!;
		expect(hoverBounds.x).toBeGreaterThan(commitBounds.x + commitBounds.width);
		await page.mouse.move((commitBounds.x + commitBounds.width + hoverBounds.x) / 2, commitBounds.y + commitBounds.height / 2);
		// Advance through the gap before entering the card, without a wall-clock pause.
		await page.clock.runFor(150);
		await expect(hover).toHaveAttribute('id', hoverId!);
		await pointerCopy.hover();
		// Hold past the action-tooltip delay to detect replacement of the details card.
		await page.clock.runFor(700);
		await expect(hover).toHaveAttribute('id', hoverId!);
		await hover.getByRole('button', { name: 'Open on GitHub', exact: true }).hover();
		await page.clock.runFor(700);
		await expect(hover).toHaveAttribute('id', hoverId!);
		await page.locator('#outside').click();
		await expect(hover).toHaveCount(0);
		await page.locator('.ash-scm-graph-tree').focus();
		await page.locator('.ash-scm-graph-tree').press('Home');
		await page.locator('.ash-scm-graph-tree').press('Alt+ArrowDown');
		await page.clock.runFor(1000);
		await expect(hover).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(hover).toHaveCount(0);
	});

	test('commit message focus and scrollbars follow all four color themes', async function () {
		const { page } = browserTests;

		const commit = page.getByRole('treeitem', { name: /History metadata:/u });
		const hover = page.getByRole('tooltip').filter({ has: page.locator('.ash-scm-graph-hover') });
		await page.locator('.ash-scm-graph-tree').focus();
		await page.locator('.ash-scm-graph-tree').press('Home');
		await page.locator('.ash-scm-graph-tree').press('Alt+ArrowDown');
		const messageScroll = hover.getByRole('region', { name: 'Commit message', exact: true });
		for (let theme = 0; theme < 4; theme++) {
			await page.evaluate(index => window.ashSCMHistoryIntegration.setTheme(index), theme);
			await page.locator('.ash-scm-graph-tree').focus();
			await page.locator('.ash-scm-graph-tree').press('Home');
			await page.locator('.ash-scm-graph-tree').press('Alt+ArrowDown');
			await messageScroll.focus();
			await messageScroll.press('Home');
			await expect(messageScroll).toHaveCSS('outline-style', 'solid');
			const thumb = messageScroll.locator('.ash-scrollbar-track-vertical > .ash-scrollbar-thumb');
			await expect(thumb).toBeVisible();
			expect(await thumb.evaluate(element => {
				const probe = document.createElement('span');
				probe.style.backgroundColor = 'var(--ash-scrollbarSlider-background)';
				element.append(probe);
				const color = getComputedStyle(element).backgroundColor;
				const themed = color === getComputedStyle(probe).backgroundColor && color !== 'rgba(0, 0, 0, 0)';
				probe.remove();
				return themed;
			})).toBe(true);
			await browserTests.info.attach(`scm-history-${theme}`, { body: await hover.screenshot(), contentType: 'image/png' });
			await page.keyboard.press('Escape');
			await expect(page.locator('.ash-scm-graph-tree')).toBeFocused();
		}
	});

	test('Chinese history hover labels and narrow viewports preserve complete details', async function () {
		const { page } = browserTests;

		const { hash, subject } = await page.evaluate(() => window.ashSCMHistoryIntegration);
		await page.goto('/scmHistory.html?locale=zh-CN');
		const localizedHistory = page.locator('[data-view-id="fixture.history"]');
		const localizedCommit = page.getByRole('treeitem', { name: /History metadata:/u });
		await page.locator('.ash-scm-graph-tree').focus();
		await page.locator('.ash-scm-graph-tree').press('Home');
		await page.locator('.ash-scm-graph-tree').press('Alt+ArrowDown');
		const localizedHover = page.getByRole('tooltip').filter({ has: page.locator('.ash-scm-graph-hover') });
		await expect(localizedHover.getByRole('button', { name: '复制提交哈希', exact: true })).toHaveText('');
		await expect(localizedHover.getByRole('button', { name: `打开提交 ${hash.slice(0, 7)}`, exact: true })).toBeVisible();
		await expect(localizedHistory.locator('[data-action-id="workbench.scm.action.graph.revealCurrentHistoryItem"] > button')).toHaveAttribute('aria-label', '转到当前历史记录项');
		await expect(localizedHover.getByRole('button', { name: '在 GitHub 上打开', exact: true })).toHaveText('在 GitHub 上打开');
		await expect(localizedHover.getByRole('region', { name: '提交消息', exact: true })).toHaveCSS('height', '180px');
		await page.keyboard.press('Escape');
		await page.mouse.move(900, 100);
		for (const width of [1100, 640, 360]) {
			await page.setViewportSize({ width, height: 820 });
			await page.evaluate(width => window.ashSCMHistoryIntegration.resize(Math.min(width, 560)), width);
			await page.locator('.ash-scm-graph-tree').focus();
			await page.locator('.ash-scm-graph-tree').press('Home');
			await page.locator('.ash-scm-graph-tree').press('Alt+ArrowDown');
			await expect(localizedHover).toBeVisible();
			await expect.poll(() => localizedHover.evaluate(element => {
				const tooltip = element.closest<HTMLElement>('.ash-hover')!;
				const bounds = tooltip.getBoundingClientRect();
				return {
					horizontalOverflow: tooltip.scrollWidth > tooltip.clientWidth,
					insideWindow: bounds.left >= 0 && bounds.right <= element.ownerDocument.defaultView!.innerWidth,
				};
			})).toEqual({ horizontalOverflow: false, insideWindow: true });
			await expect(localizedHover.locator('.ash-scm-graph-hover-subject')).toHaveText(subject);
		}
	});
});
