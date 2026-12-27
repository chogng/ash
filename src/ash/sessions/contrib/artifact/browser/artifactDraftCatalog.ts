import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { mainWindow } from '../../../../base/browser/window.js';
import type { IShareSource } from '../../share/browser/shareService.js';
import { shareCommand } from '../../share/browser/shareActions.js';
import { rememberArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { Event } from '../../../../base/common/event.js';
import { activeDraftKey } from './artifactStorage.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { creationIcons, getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { entryOpenOptions, IAgentWindowService, type IAgentWindowEntry, type IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { URI } from '../../../../base/common/uri.js';
import { extUri } from '../../../../base/common/resources.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { registerArtifactCatalogSource } from './artifactWorkspaceRegistry.js';
import { registerArtifactEditorRestorer } from '../../../common/artifactEditors.js';
import { artifactDetailEntry, artifactPropertiesContainerId, openArtifactCommands } from '../common/artifactWorkspace.js';
import { IArtifactDraftService, artifactUnavailable, draftCodec, type ArtifactDraft } from '../common/artifactDraftService.js';
import { boundArtifactSessionEntry } from './artifactSessionEntry.js';

type DraftShareSource<T extends ArtifactDraft> = (services: IInstantiationService, draft: T, active?: () => boolean) => IShareSource;

export function shareDraft<K extends ArtifactDraft['kind']>(kind: K, source: DraftShareSource<Extract<ArtifactDraft, { kind: K; }>>) {
	return async (accessor: ServicesAccessor, resource: URI, _title: string, isCurrent: () => boolean): Promise<void> => {
		const services = accessor.get(IInstantiationService);
		const draft = await resolveDraft(accessor.get(IArtifactDraftService), kind, resource.toString());
		if (!draft || !isCurrent()) throw artifactUnavailable();
		await services.get(ICommandService).executeCommand(shareCommand.id, source(services, draft, isCurrent));
	};
}

export function draftShareSource<T extends ArtifactDraft>(render: (draft: T, title: string, owner: Document) => ReturnType<IShareSource['render']>): DraftShareSource<T> {
	return (services, draft, active) => {
		const store = services.get(IArtifactDraftService);
		const resource = store.resource(draft);
		const isCurrent = () => (active?.() ?? true) && store.forKind(draft.kind).drafts.get().get(draft.id) === draft;
		const { exportFormat: format, editorId } = draftCodec(draft.kind);
		return {
			resource, isCurrent, icon: creationIcons[draft.kind],
			get title() { return draft.title.get() ?? getDraftTitle(draft.kind); },
			get description() { return getArtifactTitle(draft.kind); },
			canRender: () => !draft.isBlank,
			render() { return render(draft, this.title, mainWindow.document); },
			exportActions: [{
				id: editorId + '.export', label: format.label, tooltip: '', enabled: true,
				async run() {
					const target = await services.get(IFileDialogService).showSaveDialog({
						title: format.label, filters: [{ name: format.name, extensions: [format.extension] }],
					});
					if (!target || !isCurrent()) return;
					if (extUri.isEqual(target, resource)) throw new Error(localize('document.output.sourceTarget', 'Choose a separate output file to preserve the open document.'));
					await services.get(IFileService).writeFile({ resource: target, content: draft.exportText() });
				},
			}],
		};
	};
}

export function registerArtifactDraftCatalog<K extends ArtifactDraft['kind']>(kind: K,
	preview: (owner: Document, source: Extract<ArtifactDraft, { kind: K; }>) => HTMLElement,
	share: DraftShareSource<Extract<ArtifactDraft, { kind: K; }>>): void {
	const openDraftCommand = openArtifactCommands[kind];
	const codec = draftCodec(kind);
	CommandsRegistry.register(openDraftCommand, async (accessor, value, source) => {
		if (typeof value !== 'string') return false;
		const draft = await resolveDraft(accessor.get(IArtifactDraftService), kind, value);
		if (!draft) return false;
		await openDraft(accessor, draft, entryOpenOptions(source));
		return true;
	});
	CommandsRegistry.register(codec.restoreCommand, async accessor => {
		const stored = accessor.get(IStorageService).get(activeDraftKey(kind), StorageScope.WORKSPACE);
		if (!stored) return;
		const draft = await resolveDraft(accessor.get(IArtifactDraftService), kind, stored);
		if (draft) await openDraft(accessor, draft, { source: 'restore' });
	});
	registerArtifactEditorRestorer(codec.editorId, async (services, input) => {
		const draft = await resolveDraft(services.get(IArtifactDraftService), kind, input.resource.toString());
		return draft && services.invokeFunction(draftEntry, draft);
	});
	registerArtifactCatalogSource(accessor => {
		const services = accessor.get(IInstantiationService);
		const store = accessor.get(IArtifactDraftService);
		const catalog = store.forKind(kind);
		return {
			cards: catalog.drafts.map((drafts, reader) => [...drafts.values()].filter((draft): draft is Extract<ArtifactDraft, { kind: K; }> => draft.kind === kind && draft.revision !== undefined).map(draft => {
				const resource = store.resource(draft);
				return {
					kind, title: draft.title.read(reader) ?? getDraftTitle(kind), detail: getArtifactTitle(kind), owner: 'you' as const, resource, createdAt: draft.createdAt,
					shareSource: share(services, draft),
					workspaceKey: `${kind}:${draft.id}`,
					rename: (title: string) => store.rename(draft, title),
					duplicate: async (title: string) => { await store.create(kind, structuredClone(draft.content), title); },
					delete: () => store.delete(draft),
					previewLayout: 'page' as const, previewVersion: draft.version,
					createPreview: (owner: Document) => preview(owner, draft),
					command: { id: openDraftCommand, args: [resource.toString()] },
				};
			})),
			isRestoring: catalog.isRestoring,
		};
	});
}

function openDraft(accessor: ServicesAccessor, source: ArtifactDraft, options?: IAgentWindowEntryOpenOptions): Promise<void> {
	return accessor.get(IAgentWindowService).openEntry(draftEntry(accessor, source), undefined, options);
}

function draftEntry(accessor: ServicesAccessor, source: ArtifactDraft): IAgentWindowEntry {
	const resource = accessor.get(IArtifactDraftService).resource(source);
	const storage = accessor.get(IStorageService);
	const sessionEntry = boundArtifactSessionEntry(accessor, resource);
	return {
		...artifactDetailEntry, ...sessionEntry, id: draftCodec(source.kind).entryId, restoreCommand: draftCodec(source.kind).restoreCommand,
		detailsContainerId: artifactPropertiesContainerId(source.kind),
		editorInput: {
			resource, editorId: draftCodec(source.kind).editorId, showBreadcrumbs: false, getIcon: () => creationIcons[source.kind],
			get label() { return source.title.get() ?? getDraftTitle(source.kind); },
			onDidChangeLabel: Event.map(source.title.onDidChange, () => undefined),
		},
		onDidActivateEditor: () => rememberArtifact(storage, activeDraftKey(source.kind), resource),
	};
}

async function resolveDraft<K extends ArtifactDraft['kind']>(store: IArtifactDraftService, kind: K, value: string) {
	const catalog = store.forKind(kind);
	await catalog.ready;
	const drafts = catalog.drafts.get();
	const id = value.startsWith(kind + ':') ? value.slice(kind.length + 1) : value;
	let draft: ArtifactDraft | undefined;
	if (isUUID(id)) draft = drafts.get(id);
	else {
		let resource: URI;
		try { resource = URI.parse(value); } catch { return undefined; }
		draft = [...drafts.values()].find(item => extUri.isEqual(store.resource(item), resource));
	}
	return draft?.kind === kind ? draft as Extract<ArtifactDraft, { kind: K; }> : undefined;
}

function getDraftTitle(kind: ArtifactDraft['kind']): string {
	return localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle(kind));
}
