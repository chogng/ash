import { Event } from '../../../../base/common/event.js';
import { activeWorkbookKey, readArtifactState } from '../../artifact/browser/artifactStorage.js';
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
import { SheetsEditor } from './sheetsEditor.js';
import { ISheetsService } from '../common/sheetsService.js';
import type { WorkbookModel, WorkbookKind } from '../common/workbookModel.js';
import { boundArtifactSessionEntry } from '../../artifact/browser/artifactSessionEntry.js';

const openSheetsCommand = openArtifactCommands.table;

export function registerSheetsCatalog(kind: WorkbookKind): void {
	registerArtifactCatalogSource(accessor => {
		const sheets = accessor.get(ISheetsService);
		return {
			cards: sheets.drafts.map((drafts, reader) => [...drafts.values()].filter(draft => draft.kind === kind).map(draft => {
				const resource = sheets.resource(draft);
				return {
					kind, title: draft.title.read(reader) ?? getWorkbookTitle(kind), detail: getArtifactTitle(kind), owner: 'you' as const, resource, createdAt: draft.createdAt,
					workspaceKey: `table:${draft.id}`,
					rename: (title: string) => sheets.rename(draft, title),
					duplicate: async (title: string) => { await sheets.create(kind, structuredClone(draft.content), title); },
					delete: () => sheets.delete(draft),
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
					command: { id: openSheetsCommand, args: [resource.toString()] },
				};
			})),
			isRestoring: sheets.isRestoring,
		};
	});
}

function openWorkbook(accessor: ServicesAccessor, source: WorkbookModel, options?: IAgentWindowEntryOpenOptions): Promise<void> {
	return accessor.get(IAgentWindowService).openEntry(workbookEntry(accessor, source), undefined, options);
}

registerArtifactEditorRestorer(SheetsEditor.ID, async (services, input) => {
	const sheets = services.get(ISheetsService);
	await sheets.ready;
	const draft = [...sheets.drafts.get().values()].find(item => extUri.isEqual(sheets.resource(item), input.resource));
	return draft && services.invokeFunction(workbookEntry, draft);
});

function workbookEntry(accessor: ServicesAccessor, source: WorkbookModel): IAgentWindowEntry {
	const resource = accessor.get(ISheetsService).resource(source);
	const storage = accessor.get(IStorageService);
	const sessionEntry = boundArtifactSessionEntry(accessor, resource);
	return {
		...artifactDetailEntry, ...sessionEntry, id: `artifacts.sheets.${source.kind}`, restoreCommand: 'sessions.restore.artifactsSheets',
		detailsContainerId: artifactPropertiesContainerId(source.kind),
		editorInput: {
			resource, editorId: SheetsEditor.ID, showBreadcrumbs: false, getIcon: () => creationIcons[source.kind],
			get label() { return source.title.get() ?? getWorkbookTitle(source.kind); },
			onDidChangeLabel: Event.map(source.title.onDidChange, () => undefined),
		},
		onDidActivateEditor: () => storage.store(activeWorkbookKey, resource.toString(), StorageScope.WORKSPACE, StorageTarget.MACHINE),
	};
}

CommandsRegistry.register(openSheetsCommand, async (accessor, value, source) => {
	if (typeof value !== 'string') return false;
	const sheets = accessor.get(ISheetsService);
	await sheets.ready;
	// Links and pins pass an ID. Existing workspace keys and catalog resource URIs also remain valid.
	const id = value.startsWith('table:') ? value.slice('table:'.length) : value;
	let draft: WorkbookModel | undefined;
	if (isUuid(id)) {
		draft = sheets.drafts.get().get(id);
	} else {
		let resource: URI;
		try { resource = URI.parse(value); } catch { return false; }
		draft = [...sheets.drafts.get().values()].find(item => extUri.isEqual(sheets.resource(item), resource));
	}
	if (!draft) return false;
	await openWorkbook(accessor, draft, entryOpenOptions(source));
	return true;
});

CommandsRegistry.register('sessions.restore.artifactsSheets', async accessor => {
	const stored = readArtifactState(accessor.get(IStorageService), activeWorkbookKey);
	if (!stored) return;
	let resource: URI;
	try { resource = URI.parse(stored); } catch { return; }
	const sheets = accessor.get(ISheetsService);
	await sheets.ready;
	const draft = [...sheets.drafts.get().values()].find(item => extUri.isEqual(sheets.resource(item), resource));
	if (draft) await openWorkbook(accessor, draft, { source: 'restore' });
});

function getWorkbookTitle(kind: WorkbookKind): string {
	return localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle(kind));
}
