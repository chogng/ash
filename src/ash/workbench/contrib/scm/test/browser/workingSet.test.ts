import { emptyEditorServiceState } from '../../../../test/common/testEditorService.js';
import '../../../../../editor/test/browser/testEditorDom.js';
import '../../browser/scm.contribution.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter } from '../../../../../base/common/event.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { StorageScope, type IStorageService } from '../../../../../platform/storage/common/storage.js';
import type { IEditorWorkingSet } from '../../../../services/editor/common/editorGroupsService.js';
import type { ISCMProvider } from '../../common/scm.js';
import { SCMService } from '../../common/scmService.js';
import { SCMViewService } from '../../browser/scmViewService.js';
import { ScmWorkingSetController } from '../../browser/workingSet.js';

test('SCM working sets save and restore editor state across branch changes', async () => {
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue('scm.workingSets.enabled', true);
	await configuration.updateValue('scm.workingSets.default', 'empty');
	using provider = new TestSCMProvider('main');
	using scmService = new SCMService();
	using viewService = new SCMViewService(scmService, emptyEditorServiceState);
	using repository = scmService.registerSCMProvider(provider);
	const storage = new TestStorageService();
	const saved: string[] = [];
	const removed: string[] = [];
	const applied: (IEditorWorkingSet | 'empty')[] = [];
	const editorGroupsService = {
		getWorkingSets: () => [],
		domNode: globalThis.document?.body ?? ({ ownerDocument: { activeElement: undefined }, contains: () => false } as unknown as HTMLElement),
		saveWorkingSet(id: string): IEditorWorkingSet {
			saved.push(id);
			return workingSet(id);
		},
		async applyWorkingSet(target: IEditorWorkingSet | 'empty'): Promise<boolean> {
			applied.push(target);
			return true;
		},
		deleteWorkingSet(set: IEditorWorkingSet) { removed.push(set.name); },
		importWorkingSet(): never { throw new Error('Unexpected migration'); },
	};
	using controller = new ScmWorkingSetController({
		configurationService: configuration,
		editorPart: editorGroupsService,
		editorGroupsService,
		scmViewService: viewService,
		storageService: storage as unknown as IStorageService,
	});
	await nextTask();

	provider.accept('feature');
	await nextTask();
	assert.deepEqual(saved, ['main']);
	assert.deepEqual(applied, ['empty']);
	assert.ok(storage.get('scm.workingSets', StorageScope.WORKSPACE)?.includes('main'));

	provider.accept('main');
	await nextTask();
	assert.deepEqual(saved, ['main', 'feature']);
	assert.deepEqual(applied, ['empty', workingSet('main')]);

	await configuration.updateValue('scm.workingSets.enabled', false);
	assert.equal(storage.get('scm.workingSets', StorageScope.WORKSPACE), undefined);
	assert.deepEqual(removed, ['main', 'feature']);
	provider.accept('other');
	await nextTask();
	assert.deepEqual(saved, ['main', 'feature']);
});

test('SCM preserves the target working set when closing editors is cancelled', async () => {
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue('scm.workingSets.enabled', true);
	using provider = new TestSCMProvider('main');
	using scmService = new SCMService();
	using viewService = new SCMViewService(scmService, emptyEditorServiceState);
	using repository = scmService.registerSCMProvider(provider);
	const storage = new TestStorageService();
	const main = workingSet('main');
	const feature = workingSet('feature');
	const legacy = {
		id: 'feature',
		activeGroupIndex: 1,
		groups: [
			{ activeEditorIndex: -1, editors: [], size: 0.25 },
			{
				activeEditorIndex: 0,
				size: 0.75,
				editors: [{
					input: { typeId: 'workbench.editorInput.resource', value: { resource: 'file:///workspace/feature.ts' } },
					preview: false,
					viewState: { typeId: 'text', value: { lineNumber: 8 } },
				}],
			},
		],
	};
	const persisted = { repositoryKey: repository.id, currentRef: 'main', editorWorkingSets: [['feature', legacy]] };
	storage.store('scm.workingSets', JSON.stringify([persisted]));
	let visible = main;
	const saved: string[] = [];
	const applied: (IEditorWorkingSet | 'empty')[] = [];
	const editorGroupsService = {
		getWorkingSets: () => [],
		domNode: document.body,
		saveWorkingSet(id: string): IEditorWorkingSet {
			saved.push(id);
			return { ...visible, id };
		},
		async applyWorkingSet(target: IEditorWorkingSet | 'empty'): Promise<boolean> {
			applied.push(target);
			if (applied.length === 1) throw new CancellationError();
			assert.ok(target !== 'empty');
			visible = target;
			return true;
		},
		deleteWorkingSet(): void { },
		importWorkingSet(name: string, state: unknown): IEditorWorkingSet {
			assert.equal(name, 'feature');
			assert.deepEqual(state, legacy);
			return feature;
		},
	};
	using controller = new ScmWorkingSetController({
		configurationService: configuration,
		editorPart: editorGroupsService,
		editorGroupsService,
		scmViewService: viewService,
		storageService: storage as unknown as IStorageService,
	});
	await nextTask();

	provider.accept('feature');
	await nextTask();
	assert.equal(visible, main);
	provider.accept('feature');
	await nextTask();
	assert.deepEqual(applied, [feature]);

	provider.accept('main');
	await nextTask();
	assert.deepEqual(saved, ['main']);
	assert.deepEqual(JSON.parse(storage.get('scm.workingSets', StorageScope.WORKSPACE)!), [{
		...persisted, editorWorkingSets: [['feature', feature], ['main', main]],
	}]);

	provider.accept('feature');
	await nextTask();
	assert.deepEqual(visible, feature);
	assert.deepEqual(applied, [feature, feature]);
	assert.deepEqual(JSON.parse(storage.get('scm.workingSets', StorageScope.WORKSPACE)!), [{
		...persisted, currentRef: 'feature', editorWorkingSets: [['feature', feature], ['main', main]],
	}]);
});

function workingSet(id: string): IEditorWorkingSet {
	return { id, name: id };
}

class TestSCMProvider implements ISCMProvider {
	readonly id = 'repo-1';
	readonly providerId = 'test';
	readonly label = 'project';
	readonly groups = [];
	readonly input = { value: '', placeholder: '', enabled: false, canAccept: false, buttonLabel: '', buttonTooltip: '', accept: async () => undefined };
	readonly statusBarCommands = [];
	readonly statusMessage = '';
	readonly isBusy = false;
	private readonly changed = new Emitter<void>();
	readonly onDidChangeResources = this.changed.event;

	constructor(public activeRepositoryName: string) { }
	accept(ref: string): void { this.activeRepositoryName = ref; this.changed.fire(); }
	refresh(): Promise<void> { return Promise.resolve(); }
	activate(): Promise<void> { return Promise.resolve(); }
	dispose(): void { this.changed.dispose(); }
	[Symbol.dispose](): void { this.dispose(); }
}

class TestStorageService {
	private readonly values = new Map<string, string>();

	get(key: string, _scope: StorageScope): string | undefined {
		return this.values.get(key);
	}

	store(key: string, value: string): void {
		this.values.set(key, value);
	}

	remove(key: string): void {
		this.values.delete(key);
	}
}

function nextTask(): Promise<void> {
	return new Promise(resolve => globalThis.setTimeout(resolve, 0));
}
