import { Event } from '../../../../base/common/event.js';
import { activeTableKey, readArtifactState } from '../../artifact/browser/artifactStorage.js';
import { h } from '../../../../base/browser/dom.js';
import { isUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { creationIcons, getArtifactTitle } from '../../artifact/browser/artifactKindPresentation.js';
import { entryOpenOptions, IAgentWindowService, type IAgentWindowEntry, type IAgentWindowEntryOpenOptions } from '../../../services/agentWindow/common/agentWindowService.js';
import { URI } from '../../../../base/common/uri.js';
import { extUri } from '../../../../base/common/resources.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { registerArtifactCatalogSource } from '../../artifact/browser/artifactWorkspaceRegistry.js';
import { artifactDetailEntry, artifactPropertiesContainerId, openArtifactCommands, registerArtifactEditorRestorer } from '../../artifact/common/artifactWorkspace.js';
import { ArtifactTableEditor } from './artifactTableEditor.js';
import { IArtifactTableService } from '../common/artifactTableService.js';
import type { ArtifactTableModel, ArtifactTableKind } from '../common/artifactTableModel.js';
import { boundArtifactSessionEntry } from '../../artifact/browser/artifactSessionEntry.js';

const openTableCommand = openArtifactCommands.table;

export function registerArtifactTableCatalog(kind: ArtifactTableKind): void {
	registerArtifactCatalogSource(accessor => {
		const tables = accessor.get(IArtifactTableService);
		return {
			cards: tables.drafts.map((drafts, reader) => [...drafts.values()].filter(draft => draft.kind === kind).map(draft => {
				const resource = tables.resource(draft);
				return {
					kind, title: draft.title.read(reader) ?? getTableTitle(kind), detail: getArtifactTitle(kind), owner: 'you' as const, resource, createdAt: draft.createdAt,
					workspaceKey: `table:${draft.id}`,
					rename: (title: string) => tables.rename(draft, title),
					duplicate: async (title: string) => { await tables.create(kind, draft.rows.map(row => [...row]), title); },
					delete: () => tables.delete(draft),
					previewVersion: draft.version,
					createPreview: (owner: Document) => {
						const table = h(owner, 'span', { className: 'ash-artifacts-table' });
						const columns = Math.min(5, draft.columnCount);
						for (let row = 0; row < 8; row++) {
							const cells = Array.from({ length: columns }, (_, column) => h(owner, 'span', {}, draft.rows[row]?.[column]?.slice(0, 64) ?? ''));
							table.append(h(owner, 'span', {}, ...cells));
						}
						return table;
					},
					command: { id: openTableCommand, args: [resource.toString()] },
				};
			})),
			isRestoring: tables.isRestoring,
		};
	});
}

function openTableArtifact(accessor: ServicesAccessor, source: ArtifactTableModel, options?: IAgentWindowEntryOpenOptions): Promise<void> {
	return accessor.get(IAgentWindowService).openEntry(tableEntry(accessor, source), undefined, options);
}

registerArtifactEditorRestorer(ArtifactTableEditor.ID, async (services, input) => {
	const tables = services.get(IArtifactTableService);
	await tables.ready;
	const draft = [...tables.drafts.get().values()].find(item => extUri.isEqual(tables.resource(item), input.resource));
	return draft && services.invokeFunction(tableEntry, draft);
});

function tableEntry(accessor: ServicesAccessor, source: ArtifactTableModel): IAgentWindowEntry {
	const resource = accessor.get(IArtifactTableService).resource(source);
	const storage = accessor.get(IStorageService);
	const sessionEntry = boundArtifactSessionEntry(accessor, resource);
	return {
		...artifactDetailEntry, ...sessionEntry, id: `artifacts.table.${source.kind}`, restoreCommand: 'sessions.restore.artifactsTable',
		detailsContainerId: artifactPropertiesContainerId(source.kind),
		editorInput: {
			resource, editorId: ArtifactTableEditor.ID, showBreadcrumbs: false, getIcon: () => creationIcons[source.kind],
			get label() { return source.title.get() ?? getTableTitle(source.kind); },
			onDidChangeLabel: Event.map(source.title.onDidChange, () => undefined),
		},
		onDidActivateEditor: () => storage.store(activeTableKey, resource.toString(), StorageScope.WORKSPACE, StorageTarget.MACHINE),
	};
}

CommandsRegistry.register(openTableCommand, async (accessor, value, source) => {
	if (typeof value !== 'string') return false;
	const tables = accessor.get(IArtifactTableService);
	await tables.ready;
	// Links and pins pass an ID. Existing workspace keys and catalog resource URIs also remain valid.
	const id = value.startsWith('table:') ? value.slice('table:'.length) : value;
	let draft: ArtifactTableModel | undefined;
	if (isUuid(id)) {
		draft = tables.drafts.get().get(id);
	} else {
		let resource: URI;
		try { resource = URI.parse(value); } catch { return false; }
		draft = [...tables.drafts.get().values()].find(item => extUri.isEqual(tables.resource(item), resource));
	}
	if (!draft) return false;
	await openTableArtifact(accessor, draft, entryOpenOptions(source));
	return true;
});

CommandsRegistry.register('sessions.restore.artifactsTable', async accessor => {
	const stored = readArtifactState(accessor.get(IStorageService), activeTableKey);
	if (!stored) return;
	let resource: URI;
	try { resource = URI.parse(stored); } catch { return; }
	const tables = accessor.get(IArtifactTableService);
	await tables.ready;
	const draft = [...tables.drafts.get().values()].find(item => extUri.isEqual(tables.resource(item), resource));
	if (draft) await openTableArtifact(accessor, draft, { source: 'restore' });
});

function getTableTitle(kind: ArtifactTableKind): string {
	return localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle(kind));
}
