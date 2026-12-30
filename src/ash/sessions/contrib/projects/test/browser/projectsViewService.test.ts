import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { JSDOM } from 'jsdom';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { URI } from '../../../../../base/common/uri.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { dirname } from '../../../../../base/common/resources.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { AgentWindowModeContext } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService, type IFileWriteOptions } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { projectMaterialFilesKey, projectMaterialFilesScheme } from '../../../../../platform/projects/common/projectMaterialFiles.js';
import { IProjectMaterialFileService } from '../../browser/projectMaterialFileService.js';
import { ProjectMaterialFileOperations, projectMaterialFile, ProjectMaterialFiles } from '../../browser/projectMaterialFiles.js';
import { ITeamsManagementService } from '../../../../../workbench/services/teams/common/teamsManagement.js';
import type { Team } from '../../../../../workbench/services/teams/common/team.js';
import { IMemoriesService, type Memory } from '../../../../../platform/memories/common/memoriesService.js';
import { IProjectService, type Project, type ProjectMaterial } from '../../../../../platform/projects/common/projectService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ProjectsViewService } from '../../browser/projectsViewService.js';
import { ISessionEditorWorkingSetService } from '../../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import { projectThreadsId, type IProjectsViewService } from '../../../../../workbench/contrib/sessions/browser/projects/projectsView.js';

class ProjectsFixture extends Disposable {
	public readonly services = this._register(new InstantiationService());
	private readonly context = this._register(new ContextKeyService());
	public readonly mode = AgentWindowModeContext.bindTo(this.context);
	public readonly changed = this._register(new Emitter<void>());
	public readonly projectsView: IProjectsViewService;
	public readonly workingSetCatalogs: { scope: string; ids: string[]; }[] = [];
	public readonly storage: IStorageService;
	public projects: Project[] = [];
	public pending: DeferredPromise<readonly Project[]> | undefined;
	public failure: Error | undefined;

	constructor() {
		super();
		const browser = new JSDOM('', { url: 'https://projects.test' });
		const storage = this._register(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'projects-test', flushInterval: 0, onError: error => { throw error; } }));
		this.storage = storage;
		this._register(toDisposable(() => browser.window.close()));
		this.services.registerInstance(IStorageService, storage);
		this.services.registerInstance(IContextKeyService, this.context);
		this.services.registerInstance(ISessionEditorWorkingSetService, {
			pruneProjectWorkingSets: (scope, projects) => { this.workingSetCatalogs.push({ scope, ids: projects.map(project => project.id) }); },
		} as ISessionEditorWorkingSetService);
		const scopes = new Map<string, string>();
		this.services.registerInstance(IProjectService, {
			_serviceBrand: undefined,
			addSession: async (project, sessionId) => {
				const saved = { ...project, sessionIds: [...project.sessionIds, sessionId], sessionCount: project.sessionCount + 1, revision: project.revision + 1 };
				this.projects = this.projects.map(value => value.id === project.id ? saved : value);
				return saved;
			},
			moveSession: async () => { throw new Error('Unexpected project membership transfer'); },
			moveExternalConversation: async (conversationId, from, to) => {
				assert.equal(from, undefined);
				this.projects = this.projects.map(project => project.id === to ? {
					...project, revision: project.revision + 1, sessionCount: project.sessionCount + 1,
					externalConversationIds: [...project.externalConversationIds ?? [], conversationId],
				} : project);
			},
			setAppearance: async () => { throw new Error('Unexpected project appearance update'); },
			onDidChange: this.changed.event,
			list: async scope => this.pending ? this.pending.p : this.projects.filter(project => (scopes.get(project.id) ?? 'chat') === scope),
			read: async id => this.projects.find(project => project.id === id)!,
			create: async (id, name, description, materials, scope, appearance) => {
				if (this.failure) { throw this.failure; }
				scopes.set(id, scope ?? 'chat');
				const project: Project = { ...appearance, id, name, description, materials, revision: 1, archived: false, createdAtMs: 1, updatedAtMs: 1, sessionCount: 0, sessionIds: [] };
				this.projects.push(project); this.changed.fire(); return project;
			},
			update: async (project, name, description, materials, primaryFolder) => {
				if (this.failure) { throw this.failure; }
				const saved = { ...project, name, description, materials, primaryFolder, revision: project.revision + 1 };
				this.projects = this.projects.map(value => value.id === project.id ? saved : value);
				this.changed.fire(); return saved;
			},
			archive: async project => {
				if (this.failure) { throw this.failure; }
				const saved = { ...this.projects.find(value => value.id === project.id)!, archived: true, revision: project.revision + 1 };
				this.projects = this.projects.map(value => value.id === project.id ? saved : value);
				this.changed.fire(); return saved;
			},
			restore: async project => {
				if (this.failure) { throw this.failure; }
				const saved = { ...this.projects.find(value => value.id === project.id)!, archived: false, revision: project.revision + 1 };
				this.projects = this.projects.map(value => value.id === project.id ? saved : value);
				this.changed.fire(); return saved;
			},
			remove: async project => {
				if (this.failure) { throw this.failure; }
				assert.equal(this.projects.find(value => value.id === project.id)?.revision, project.revision);
				this.projects = this.projects.filter(value => value.id !== project.id);
				this.changed.fire();
			},
		});
		this.projectsView = this._register(this.services.createInstance(ProjectsViewService));
	}
}

suite('Projects browsing', () => {
	test('the same ID in local Chat, catalog and Code selects distinct working sets', async () => {
		using fixture = new ProjectsFixture();
		const view = fixture.projectsView;
		const page = view.pageWorkingSet;
		assert.equal(page.get().id, undefined);
		await view.create('shared', 'Local', '', []);
		assert.equal(page.get().id, 'project:chat:shared');
		assert.equal(page.get().detailsContainerId, undefined);
		view.openConversationProject('shared');
		assert.equal(page.get().id, 'project:catalog:shared');
		assert.equal(page.get().detailsContainerId, undefined);
		await view.openProject('shared');
		assert.equal(page.get().id, 'project:chat:shared');
		fixture.mode.set('code');
		assert.equal(page.get().id, undefined);
		await view.create('shared', 'Repository', '', []);
		assert.deepEqual(page.get(), { id: 'project:code:shared', detailsContainerId: projectThreadsId });
		view.showProjects();
		assert.equal(page.get().id, undefined);
	});

	test('switching modes clears the selection and ignores a late project list from the previous mode', async () => {
		using fixture = new ProjectsFixture();
		const view = fixture.projectsView;
		await view.create('notes', 'Notes', '', []);
		assert.equal(view.state.get().selectedId, 'notes');
		fixture.workingSetCatalogs.length = 0;
		const pending = fixture.pending = new DeferredPromise<readonly Project[]>();
		const loading = view.reload();
		fixture.pending = undefined;
		fixture.mode.set('code');
		assert.equal(view.state.get().selectedId, undefined);
		assert.deepEqual(view.getProjects(), []);
		await pending.complete([fixture.projects[0]]);
		await loading;
		assert.deepEqual(view.getProjects(), []);
		assert.deepEqual(fixture.workingSetCatalogs, [{ scope: 'code', ids: [] }]);
		await view.create('repo', 'Repo', '', []);
		assert.deepEqual(view.getProjects().map(project => project.id), ['repo']);
		fixture.mode.set('chat');
		await view.reload();
		assert.deepEqual(view.getProjects().map(project => project.id), ['notes']);
	});

	test('remembers every sort order for this profile and shares the latest selection with retained views', () => {
		using fixture = new ProjectsFixture();
		using otherProfile = new ProjectsFixture();
		for (const order of ['created', 'name', 'updated'] as const) {
			fixture.projectsView.setSortOrder(order);
			assert.equal(fixture.storage.get('sessions.projects.sortOrder', StorageScope.PROFILE), order);
			using restored = fixture.services.createInstance(ProjectsViewService);
			assert.equal(restored.state.get().sortOrder, order);
			restored.setSortOrder('name');
			assert.equal(fixture.projectsView.state.get().sortOrder, 'name');
		}
		assert.equal(otherProfile.projectsView.state.get().sortOrder, 'updated');
		fixture.storage.remove('sessions.projects.sortOrder', StorageScope.PROFILE);
		assert.equal(fixture.projectsView.state.get().sortOrder, 'updated');
	});

	test('ignores workspace sorting and restores the default for invalid saved choices', () => {
		using fixture = new ProjectsFixture();
		fixture.projectsView.setSortOrder('created');
		fixture.storage.store('sessions.projects.sortOrder', 'name', StorageScope.WORKSPACE, StorageTarget.USER);
		assert.equal(fixture.projectsView.state.get().sortOrder, 'created');
		for (const invalid of ['reverse', '', 'null']) {
			fixture.storage.store('sessions.projects.sortOrder', invalid, StorageScope.PROFILE, StorageTarget.USER);
			using restored = fixture.services.createInstance(ProjectsViewService);
			assert.equal(restored.state.get().sortOrder, 'updated');
			assert.equal(fixture.projectsView.state.get().sortOrder, 'updated');
		}
	});

	test('catalog appearance preserves saved account preferences and concurrent changes to other fields', () => {
		using fixture = new ProjectsFixture();
		const appearance = (account: string) => fixture.projectsView.getCatalogProjectAppearance(`${account}:project`);
		fixture.storage.store('sessions.chat.projectAppearance:icon:account:project', 'clockface', StorageScope.PROFILE, StorageTarget.MACHINE);
		assert.equal(appearance('account').icon, 'clockface');
		assert.equal(appearance('other-account').icon, undefined);

		const draft = appearance('account');
		appearance('account').save({ icon: 'clockface', color: 'terminal.ansiRed' });
		draft.save({ icon: 'chat' });
		assert.equal(appearance('account').icon, 'chat');
		assert.equal(appearance('account').color, 'terminal.ansiRed');
		assert.equal(appearance('other-account').color, undefined);
	});

	test('pinning is profile state shared by retained views and sorts pinned projects first', async () => {
		using fixture = new ProjectsFixture();
		await fixture.projectsView.create('a', 'Alpha', '', []);
		await fixture.projectsView.create('z', 'Zebra', '', []);
		fixture.projectsView.togglePinned('z');
		assert.deepEqual(fixture.projectsView.getProjects().map(project => project.id), ['z', 'a']);
		using restored = fixture.services.createInstance(ProjectsViewService);
		assert.equal(restored.isPinned('z'), true);
		restored.togglePinned('z');
		assert.equal(fixture.projectsView.isPinned('z'), false);
		assert.deepEqual(fixture.projectsView.getProjects().map(project => project.id), ['a', 'z']);
	});

	test('archive, restore and delete update the owning catalog and clear unavailable selection and pin state', async () => {
		using fixture = new ProjectsFixture();
		const retained = () => fixture.workingSetCatalogs.at(-1);
		await fixture.projectsView.create('archive', 'Archive', '', []);
		assert.equal(await fixture.projectsView.archive(fixture.projects[0]), true);
		assert.equal(fixture.projectsView.state.get().selectedId, undefined);
		assert.deepEqual(fixture.projectsView.getProjects(), []);
		assert.deepEqual(retained(), { scope: 'chat', ids: ['archive'] });
		assert.equal(await fixture.projectsView.restore(fixture.projects[0]), true);
		assert.deepEqual(fixture.projectsView.getProjects().map(project => project.id), ['archive']);
		await fixture.projectsView.create('delete', 'Delete', '', []);
		fixture.projectsView.togglePinned('delete');
		assert.equal(await fixture.projectsView.remove(fixture.projects.find(project => project.id === 'delete')!), true);
		assert.equal(fixture.projectsView.isPinned('delete'), false);
		assert.equal(fixture.projectsView.state.get().selectedId, undefined);
		assert.deepEqual(fixture.projects.map(project => project.id), ['archive']);
		assert.deepEqual(retained(), { scope: 'chat', ids: ['archive'] });
		await fixture.services.get(IProjectService).remove(fixture.projects[0]!);
		await fixture.projectsView.reload();
		assert.deepEqual(retained(), { scope: 'chat', ids: [] });
	});

	test('creates a project containing multiple material types and restores it through its owner', async () => {
		using fixture = new ProjectsFixture();
		const materials: ProjectMaterial[] = ['paper.pdf', 'photo.png', 'budget.xlsx'].map((name, sizeBytes) => ({
			name, resource: URI.file(`/materials/${name}`), kind: 'file', sizeBytes,
		}));
		assert.equal(await fixture.projectsView.create('research', 'Research', 'Compare the evidence', materials), true);
		assert.deepEqual(fixture.projectsView.state.get().selected?.materials, materials);
		using restored = fixture.services.createInstance(ProjectsViewService);
		await restored.openProject('research');
		assert.deepEqual(restored.state.get().selected, fixture.projects[0]);
		assert.match(restored.getAccessibleContent(), /paper.pdf\nphoto.png\nbudget.xlsx/);
	});

	test('duplicates project details while conversations stay in the original project', async () => {
		using fixture = new ProjectsFixture();
		const view = fixture.projectsView;
		const root = URI.file('/repo');
		const text = { kind: 'text', id: 'note', name: 'Sources', content: 'Evidence' } as const;
		const source: Project = {
			id: 'original', name: 'Research', description: 'Compare the evidence', revision: 7, archived: false,
			icon: 'clockface', color: 'terminal.ansiRed', sessionIds: ['a', 'b'], externalConversationIds: ['external'], sessionCount: 3,
			roots: [root], primaryFolder: root, materials: [
				text, { kind: 'folder', name: 'Data', resource: URI.file('/data') },
				{ kind: 'file', name: 'Reference', resource: URI.file('/paper.pdf'), sizeBytes: 100 },
			],
		};
		fixture.projects = [source];
		await view.openProject(source.id);
		view.togglePinned(source.id);
		const duplicating = view.duplicate(source.id);
		assert.equal(await view.duplicate(source.id), false);
		assert.equal(await duplicating, true);
		const copy = view.state.get().selected!;
		assert.notEqual(copy.id, source.id);
		assert.equal(copy.name, 'Research copy');
		assert.equal(copy.description, source.description);
		assert.equal(copy.icon, source.icon);
		assert.equal(copy.color, source.color);
		assert.equal(view.isPinned(copy.id), false);
		assert.deepEqual(copy.sessionIds, []);
		assert.deepEqual(copy.externalConversationIds ?? [], []);
		assert.equal(copy.sessionCount, 0);
		assert.equal(copy.primaryFolder?.path, root.path);
		assert.deepEqual(copy.materials.slice(1), [...source.materials.slice(1), { kind: 'folder', resource: root, name: 'repo' }]);
		const note = copy.materials[0];
		assert.ok(note.kind === 'text');
		assert.notEqual(note.id, text.id);
		assert.deepEqual({ ...note, id: text.id }, text);
		await view.update(copy, copy.name, 'New instructions', []);
		await view.openProject(source.id);
		assert.deepEqual(view.state.get().selected, source);
		assert.equal(await view.duplicate(source.id), true);
		assert.equal(view.state.get().selected?.name, 'Research copy 2');
	});

	test('a pending duplicate respects later navigation and keeps a long name valid', async () => {
		using fixture = new ProjectsFixture();
		const view = fixture.projectsView;
		const prefix = 'a'.repeat(194);
		await view.create('original', prefix + '🚀data', '', []);
		const copying = view.duplicate('original');
		view.openConversationProject('remote');
		assert.equal(await copying, true);
		assert.equal(view.state.get().conversationProjectId, 'remote');
		assert.equal(view.state.get().selectedId, undefined);
		assert.equal(fixture.projects[1].name, prefix + ' copy');
	});

	test('keeps saved offline PDF bytes under a separate project resource', async () => {
		using fixture = new ProjectsFixture();
		using files = new FileService();
		using provider = new class extends InMemoryFileSystemProvider {
			override async writeFile(uri: URI, bytes: Uint8Array, options: IFileWriteOptions) {
				await this.createDirectory(dirname(uri));
				return super.writeFile(uri, bytes, options);
			}
		}();
		using registration = files.registerProvider(projectMaterialFilesScheme, provider);
		using operations = new ProjectMaterialFileOperations(files);
		const directory = { root: URI.file('/profile'), authority: projectMaterialFilesKey('/profile') };
		const copies = (key: string) => new ProjectMaterialFiles(operations, directory, key);
		const unused = async (): Promise<never> => assert.fail('Duplication must not move or remove the original');
		fixture.services.registerInstance(IFileService, files);
		fixture.services.registerInstance(IProjectMaterialFileService, {
			_serviceBrand: undefined,
			directory: constObservable(directory), copies, removeCopy: unused, readCopyForTransfer: unused,
		});
		const material = { kind: 'file' as const, name: 'Title', resource: URI.file('/unavailable/paper.pdf'), sizeBytes: 5 };
		const file = projectMaterialFile(material);
		using original = copies('local:original');
		const resource = await original.ensure(file, async () => new Blob(['saved']));
		const view = fixture.projectsView;
		await view.create('original', 'Research', '', [material]);
		assert.equal(await view.duplicate('original'), true, view.state.get().message);
		using duplicate = copies('local:' + view.state.get().selectedId);
		const target = await duplicate.ensure(file, undefined);
		assert.notEqual(target.toString(), resource.toString());
		assert.equal((await files.readFile(target)).content, 'saved');
		await duplicate.remove(file, async () => { });
		assert.equal((await files.readFile(resource)).content, 'saved');
	});

	test('a copy has its own Bots and preserves the coordinator without sharing team history', async () => {
		using fixture = new ProjectsFixture();
		const view = fixture.projectsView;
		await view.create('original', 'Research', '', []);
		fixture.projects[0] = { ...fixture.projects[0], defaultTeamId: 'source' };
		const source: Team = {
			teamId: 'source', name: 'Research', description: '', revision: 3, status: 'active', coordinatorId: 'advisor',
			members: [
				{ agentId: 'advisor', name: 'Advisor', role: { type: 'exact', name: 'advisor', source: { type: 'builtIn' } }, responsibility: 'Plan' },
				{ agentId: 'ash', name: 'Ash', role: { type: 'default' }, responsibility: 'Assist' },
			],
		};
		let destination: Team;
		fixture.services.get(IProjectService).ensureDefaultTeam = async (projectId, responsibility) => {
			const project = fixture.projects.find(item => item.id === projectId)!;
			assert.notEqual(projectId, 'original');
			destination = {
				...source, teamId: 'destination', name: project.name, revision: 1, coordinatorId: 'new-ash',
				members: [{ agentId: 'new-ash', name: 'Ash', role: { type: 'default' }, responsibility }]
			};
			const saved = { ...project, defaultTeamId: 'destination', revision: project.revision + 1 };
			fixture.projects = fixture.projects.map(item => item === project ? saved : item);
			return saved;
		};
		const unused = async (): Promise<never> => assert.fail('Unexpected team operation');
		fixture.services.registerInstance(ITeamsManagementService, {
			_serviceBrand: undefined,
			teams: constObservable([]), read: async id => id === 'source' ? source : destination,
			addMember: async (team, name, responsibility, role) => destination = {
				...team, members: [...team.members, { agentId: 'new-advisor', name, responsibility, role: role! }],
			},
			setCoordinator: async (team, coordinatorId) => destination = { ...team, coordinatorId },
			updateMember: unused, updateDetails: unused, removeMember: unused, archive: unused, restore: unused, create: unused,
			refresh: unused, startRun: unused, listRuns: unused, listMessages: unused, postMessage: unused,
		});
		assert.equal(await view.duplicate('original'), true, view.state.get().message);
		assert.equal(view.state.get().selected?.defaultTeamId, 'destination');
		assert.equal(destination!.coordinatorId, 'new-advisor');
		assert.deepEqual(destination!.members, [{ ...source.members[1], agentId: 'new-ash' }, { ...source.members[0], agentId: 'new-advisor' }]);
	});

	test('copies every page of Chat and Code memories and rolls back a failed copy', async () => {
		using fixture = new ProjectsFixture();
		const view = fixture.projectsView;
		const saved = new Map<string, Memory>();
		let fail = true;
		const unused = async (): Promise<never> => assert.fail('Unexpected memory operation');
		fixture.services.registerInstance(IMemoriesService, {
			_serviceBrand: undefined,
			onDidChange: fixture.changed.event,
			scopes: unused, readModelMemoryEnabled: unused, setModelMemoryEnabled: unused, setPolicy: unused, readReference: unused, update: unused,
			list: async (scope, _query, cursor) => {
				assert.ok('projectId' in scope && scope.projectId === 'original');
				assert.equal(saved.size, 0, 'Writes invalidate the source pagination cursor');
				const title = scope.type + (cursor ?? '1');
				return {
					memories: [{ scope, title, id: title, source: 'user', revision: 1 }],
					cursor: !cursor && scope.type === 'chatProject' ? '2' : undefined,
				};
			},
			read: async summary => ({ ...summary, body: summary.title + ' body' }),
			add: async (scope, title, body, id) => {
				if (fail && scope.type === 'project') throw new Error('Cannot save memory');
				const memory = { scope, title, id, body, revision: 1, source: 'user' as const };
				saved.set(id, memory);
				return memory;
			},
			delete: async memory => { assert.ok(saved.delete(memory.id)); },
		});
		await view.create('original', 'Research', '', []);
		assert.equal(await view.duplicate('original'), false);
		assert.equal(view.state.get().message, 'Cannot save memory');
		assert.equal(view.state.get().selectedId, 'original');
		assert.equal(saved.size, 0);
		assert.deepEqual(fixture.projects.map(project => project.id), ['original']);
		fail = false;
		assert.equal(await view.duplicate('original'), true);
		const projectId = view.state.get().selectedId;
		assert.notEqual(projectId, 'original');
		assert.deepEqual([...saved.values()].map(memory => [memory.scope, memory.body]), [
			[{ type: 'chatProject', projectId }, 'chatProject1 body'],
			[{ type: 'chatProject', projectId }, 'chatProject2 body'],
			[{ type: 'project', projectId }, 'project1 body'],
		]);
	});

	test('ignores older reads after a creation and keeps the new project selected', async () => {
		using fixture = new ProjectsFixture();
		const previous = fixture.pending = new DeferredPromise<readonly Project[]>();
		const reading = fixture.projectsView.reload();
		fixture.pending = undefined;
		await fixture.projectsView.create('new', 'New work', '', []);
		await previous.complete([]);
		await reading;
		assert.deepEqual({ names: fixture.projectsView.getProjects().map(project => project.name), selected: fixture.projectsView.state.get().selectedId, loading: fixture.projectsView.state.get().loading }, { names: ['New work'], selected: 'new', loading: false });
	});

	test('sorts by backend update time, creation time or name while preserving pins', async () => {
		using fixture = new ProjectsFixture();
		await fixture.projectsView.create('z', 'Zebra', '', []);
		await fixture.projectsView.create('a', 'Alpha', '', []);
		await fixture.projectsView.create('m', 'Middle', '', []);
		await fixture.projectsView.create('early', 'Early', '', []);
		const times = { z: { createdAtMs: 100, updatedAtMs: 500 }, a: { createdAtMs: 200, updatedAtMs: 400 }, m: { createdAtMs: 300, updatedAtMs: 300 }, early: { createdAtMs: undefined, updatedAtMs: undefined } };
		fixture.projects = fixture.projects.map(project => ({ ...project, ...times[project.id as keyof typeof times] }));
		await fixture.projectsView.reload();
		assert.deepEqual(fixture.projectsView.getProjects().map(project => project.name), ['Zebra', 'Alpha', 'Middle', 'Early']);
		fixture.projectsView.setSortOrder('created');
		assert.deepEqual(fixture.projectsView.getProjects().map(project => project.name), ['Middle', 'Alpha', 'Zebra', 'Early']);
		fixture.projectsView.setSortOrder('name');
		assert.deepEqual(fixture.projectsView.getProjects().map(project => project.name), ['Alpha', 'Early', 'Middle', 'Zebra']);
		fixture.projectsView.togglePinned('early');
		for (const order of ['updated', 'created', 'name'] as const) {
			fixture.projectsView.setSortOrder(order);
			assert.equal(fixture.projectsView.getProjects()[0].id, 'early');
		}
	});

	test('failed saves preserve the backend projection and expose a retryable error', async () => {
		using fixture = new ProjectsFixture();
		await fixture.projectsView.create('research', 'Research', '', []);
		fixture.failure = new Error('Connection lost');
		assert.equal(await fixture.projectsView.update(fixture.projects[0], 'Lost edit', '', []), false);
		assert.deepEqual({ name: fixture.projectsView.state.get().selected?.name, busy: fixture.projectsView.state.get().busy, message: fixture.projectsView.state.get().message }, { name: 'Research', busy: false, message: 'Connection lost' });
	});

	test('missing project registration fails during production service construction', () => {
		using services = new InstantiationService();
		assert.throws(() => services.createInstance(ProjectsViewService), /projectService/);
	});
});
