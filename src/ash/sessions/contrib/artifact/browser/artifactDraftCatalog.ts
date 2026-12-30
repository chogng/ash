import type { CreateArtifactOperation } from '../../../../platform/agentHost/common/appServerApi.js';
import type { Constructor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { isResourceDiffEditorInput } from '../../../../workbench/common/editor.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { ArtifactDraftEditor } from './artifactDraftEditor.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { mainWindow } from '../../../../base/browser/window.js';
import type { IShareSource } from '../../share/browser/shareService.js';
import { shareCommand } from '../../share/browser/shareActions.js';
import { rememberArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { Event } from '../../../../base/common/event.js';
import { activeArtifactKey } from '../common/artifactStorage.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { creationIcons, getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { entryOpenOptions, IAgentWindowService, type IAgentWindowEntry, type IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { URI } from '../../../../base/common/uri.js';
import { extUri } from '../../../../base/common/resources.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { catalogEntries, registerArtifactCatalogSource } from './artifactCatalog.js';
import { registerArtifactEditorRestorer } from '../../../common/artifactEditors.js';
import { artifactDetailEntry, artifactPropertiesContainerId, openArtifactCommands } from '../common/artifactWorkspace.js';
import { IArtifactDraftService, artifactUnavailable, draftCodec, registerArtifactDraftProvider, type ArtifactDraft, type ArtifactDraftModels, type ArtifactDraftProvider, type DraftCodec, type DraftKind } from '../common/artifactDraftService.js';
import { artifactChatEntry } from './artifactSessionEntry.js';

type DraftShareSource<T extends ArtifactDraft> = (services: IInstantiationService, draft: T, active?: () => boolean) => IShareSource;

interface StoredDraft<K extends DraftKind> {
	readonly kind: K;
	readonly codec: DraftCodec<K>;
	readonly share: DraftShareSource<ArtifactDraftModels[K]>;
}

/** One provider owns the file codec and the commands used by Chat, the editor and Library. */
export function registerStoredDraft<K extends DraftKind>(kind: K, codec: DraftCodec<K>, options: {
	readonly share: DraftShareSource<ArtifactDraftModels[K]>;
	initialContent(content: CreateArtifactOperation['content'], title?: string): ArtifactDraftModels[K]['content'] | undefined;
	readonly withContent: ArtifactDraftProvider['withContent'];
}): StoredDraft<K> {
	const { share, initialContent, withContent } = options;
	registerArtifactDraftProvider(kind, {
		codec, withContent,
		async create(accessor, content, title) {
			const store = accessor.get(IArtifactDraftService);
			const draft = await store.create(kind, initialContent(content, title), title);
			return { resource: store.resource(draft), discard: () => store.delete(draft) };
		},
		open: (commands, resource, _title, source) => commands.executeCommand(openArtifactCommands[kind], resource.toString(), source),
		async share(accessor, resource, _title, isCurrent) {
			const services = accessor.get(IInstantiationService);
			const draft = await resolveDraft(accessor.get(IArtifactDraftService), kind, resource.toString());
			if (!draft || !isCurrent()) throw artifactUnavailable();
			await services.get(ICommandService).executeCommand(shareCommand.id, share(services, draft, isCurrent));
		},
	});
	return { kind, codec, share };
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

export function registerArtifactDraftEditor<K extends DraftKind>(
	{ kind, codec, share }: StoredDraft<K>, pane: Constructor<ArtifactDraftEditor>,
	preview: (owner: Document, source: ArtifactDraftModels[K]) => HTMLElement,
): void {
	registerEditorPane({
		id: codec.editorId,
		get name() { return getArtifactTitle(kind); },
		canOpen: input => input.editorId === codec.editorId && !isResourceDiffEditorInput(input) ? EditorPaneMatch.Default : EditorPaneMatch.None,
		create: options => options.instantiationService!.createInstance(pane, kind),
	});
	const openDraftCommand = openArtifactCommands[kind];
	CommandsRegistry.register(openDraftCommand, async (accessor, value, source, location) => {
		if (typeof value !== 'string') return false;
		const draft = await resolveDraft(accessor.get(IArtifactDraftService), kind, value);
		if (!draft) return false;
		const editors = typeof location === 'string' && accessor.get(IEditorService);
		await openDraft(accessor, draft, entryOpenOptions(source), source === 'chat');
		if (!editors) return true;
		const pane = editors.activeEditorPane;
		const widget = pane instanceof ArtifactDraftEditor && pane.editorWidget;
		return !!widget && widget.source === draft && widget.revealLocation('#' + location);
	});
	CommandsRegistry.register(codec.restoreCommand, async accessor => {
		const stored = accessor.get(IStorageService).get(activeArtifactKey(kind), StorageScope.WORKSPACE);
		if (!stored) return;
		const draft = await resolveDraft(accessor.get(IArtifactDraftService), kind, stored);
		if (draft) await openDraft(accessor, draft, { source: 'restore' });
	});
	registerArtifactEditorRestorer(codec.editorId, async (services, input) => {
		const draft = await resolveDraft(services.get(IArtifactDraftService), kind, input.resource.toString());
		return draft && services.invokeFunction(draftEntry, draft);
	});
	registerArtifactCatalogSource((accessor, ids) => {
		const services = accessor.get(IInstantiationService);
		const store = accessor.get(IArtifactDraftService);
		const catalog = store.forKind(kind);
		if (ids) {
			for (const id of ids) void catalog.resolve(id);
		} else {
			void catalog.ready;
		}
		return {
			cards: catalog.drafts.map((drafts, reader) => catalogEntries(drafts, ids).filter((draft): draft is ArtifactDraftModels[K] => draft.kind === kind && draft.revision !== undefined).map(draft => {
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
	}, kind);
}

function openDraft(accessor: ServicesAccessor, source: ArtifactDraft, options?: IAgentWindowEntryOpenOptions, fromChat = false): Promise<void> {
	return accessor.get(IAgentWindowService).openEntry(draftEntry(accessor, source, fromChat), undefined, options);
}

function draftEntry(accessor: ServicesAccessor, source: ArtifactDraft, fromChat = false): IAgentWindowEntry {
	const resource = accessor.get(IArtifactDraftService).resource(source);
	const storage = accessor.get(IStorageService);
	const sessionEntry = artifactChatEntry(accessor, { resource, kind: source.kind, documentId: source.id }, fromChat);
	const codec = draftCodec(source.kind);
	return {
		...artifactDetailEntry, ...sessionEntry, id: codec.entryId, restoreCommand: codec.restoreCommand,
		detailsContainerId: artifactPropertiesContainerId(source.kind),
		editorInput: {
			resource, editorId: codec.editorId, showBreadcrumbs: false, getIcon: () => creationIcons[source.kind],
			get label() { return source.title.get() ?? getDraftTitle(source.kind); },
			onDidChangeLabel: Event.map(source.title.onDidChange, () => undefined),
		},
		onDidActivateEditor: () => rememberArtifact(storage, activeArtifactKey(source.kind), resource),
	};
}

async function resolveDraft<K extends ArtifactDraft['kind']>(store: IArtifactDraftService, kind: K, value: string) {
	const catalog = store.forKind(kind);
	const id = value.startsWith(kind + ':') ? value.slice(kind.length + 1) : value;
	let draft: ArtifactDraft | undefined;
	if (isUUID(id)) draft = await catalog.resolve(id);
	else {
		let resource: URI;
		try { resource = URI.parse(value); } catch { return undefined; }
		draft = await catalog.resolve(resource);
	}
	return draft?.kind === kind ? draft as ArtifactDraftModels[K] : undefined;
}

function getDraftTitle(kind: ArtifactDraft['kind']): string {
	return localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle(kind));
}
