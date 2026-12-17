import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IDocsService } from '../common/docsService.js';
import { DocsService } from './docsService.js';
import { documentConnectorAction, IDocumentConnection, DocumentConnection } from './documentConnection.js';
import { DocsCommentsFocused } from './docsCommentsWidget.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { KeybindingWeight, KeybindingsRegistry } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { Schemas } from '../../../../base/common/network.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { basename, extUri } from '../../../../base/common/resources.js';
import { FileNotFoundError, IFileService } from '../../../../platform/files/common/files.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IArtifactCatalogService } from '../../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { isRetainedDocsInput } from './docsArtifactCatalog.js';
import { URI } from '../../../../base/common/uri.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { Menus } from '../../../browser/menus.js';
import { localize, localize2 } from '../../../../nls.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { isResourceDiffEditorInput } from '../../../../workbench/common/editor.js';
import { EDIT_CHAT_WRITING_COMMAND_ID } from '../../../../workbench/contrib/chat/common/model/chatMarkdownRichContent.js';
import { DocumentTypes } from '../../../../workbench/services/documentEditor/common/documentTypes.js';
import { DOCS_EDITOR_ID, DOCX_CONTENT_TYPE, isDocsResource, isLocalDocx } from '../common/docs.js';
import { registerLocalPluginConnection } from '../../../../workbench/contrib/extensions/browser/agentPluginEditor/pluginConnections.js';
import { registerPluginToolPreview } from '../../../../workbench/contrib/extensions/browser/agentPluginEditor/pluginToolPreview.js';
import { registerArtifactEditorRestorer } from '../../artifact/common/artifactWorkspace.js';
import { docsEntry, CONNECT_LOCAL_DOCX_COMMAND_ID, createDocsDraftFile, createDocsOpener, createDocsDocument, restoredDocsResource } from './documentActions.js';
import { readArtifactSessionBindings, saveArtifactSessionBinding } from '../../../common/artifactSessionBinding.js';
import { CREATE_DOCS_ARTIFACT_DRAFT_COMMAND_ID, OPEN_DOCS_ARTIFACT_COMMAND_ID } from '../../../common/sessionCommands.js';
import { convertActiveTextToDocument, exportActiveDocument, exportDocumentArtifact, importDocumentArtifact, openWritingDraft } from './docsImportExport.js';
import { createDocsInput } from './docsEditorInput.js';
import { createDocsBackupContribution } from './docsBackupContribution.js';

registerLocalPluginConnection('document-provider', documentConnectorAction);
function registerOfficeTools(packageId: string, version: string, appVersion: string, application: string, format: string, create: string, live: readonly string[]): void {
	const id = application.toLowerCase();
	const connectorName = 'Microsoft ' + application;
	const names = (actions: readonly string[]) => actions.map(action => `mcp_ash_${id}_${action}`);
	const files = {
		label: localize({ bundle: 'ash.docs', key: 'fileEditing' }, '{0} file editing', application),
		description: localize({ bundle: 'ash.docs', key: 'fileTools' }, 'Read local {0} files, create files and edit copies', format),
		tools: names(['read_file', create, 'edit_copy']),
	};
	const editor = {
		label: localize({ bundle: 'ash.docs', key: 'liveEditing' }, '{0} live editing', application),
		description: localize({ bundle: 'ash.docs', key: 'liveTools' }, 'Read and edit the document open in {0} on Windows', connectorName),
		tools: names(live),
	};
	registerLocalPluginConnection(id, documentConnectorAction);
	registerPluginToolPreview(packageId, {
		version, connector: 'document-provider', connectorName,
		servers: new Map([[id + '-files', files], [id + '-live', editor]]),
	});
	registerPluginToolPreview(packageId, {
		version: appVersion, connector: id, connectorName,
		servers: new Map([[id + '-files', files], [id, editor]]),
	});
}

registerOfficeTools('ash.docs@ash', '0.9.0', '0.8.0', 'Word', 'DOCX', 'create_document', [
	'read_document', 'list_comments', 'list_revisions', 'replace_text', 'delete_text',
	'append_text', 'batch_edit_text', 'format_text', 'set_paragraph_style', 'insert_table',
	'set_cell', 'add_row', 'add_column', 'delete_row', 'delete_column',
	'add_comment', 'delete_comment', 'suggest_edit', 'track_changes', 'accept_revision',
	'reject_revision', 'set_header', 'set_footer', 'insert_image',
]);
registerOfficeTools('ash.sheets@ash', '0.4.0', '0.3.0', 'Excel', 'XLSX', 'create_workbook', [
	'read_range', 'set_values', 'set_formula', 'set_formulas', 'clear_range', 'format_range',
]);
registerOfficeTools('ash.slides@ash', '0.4.0', '0.3.0', 'PowerPoint', 'PPTX', 'create_presentation', [
	'read_presentation', 'add_slide', 'add_blank_slide', 'move_slide', 'set_slide_hidden', 'set_background',
	'add_text_box', 'add_image', 'add_shape', 'move_shape', 'add_table', 'set_table_cell', 'replace_text', 'format_text',
]);
registerPluginToolPreview('marketplace.docs@ash', {
	version: '0.2.0', connector: 'word-app', servers: new Map([['docs', { tools: ['docs_read'] }]]),
});

registerSingleton(IDocsService, DocsService, InstantiationType.Delayed);
registerSingleton(IDocumentConnection, DocumentConnection, InstantiationType.Delayed);

// Comment controls own their undo history.
for (const keybinding of [KeyMod.CtrlCmd | KeyCode.KeyZ, KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyZ, KeyMod.CtrlCmd | KeyCode.KeyY]) {
	KeybindingsRegistry.registerKeybindingPassThrough({
		keybinding,
		when: DocsCommentsFocused.isEqualTo(true),
		priority: KeybindingWeight.WorkbenchContrib + 10,
	});
}

DocumentTypes.enableFileEditors();

registerWorkbenchContribution('sessions.docs.backup', WorkbenchPhase.BlockRestore, createDocsBackupContribution);

registerWorkbenchContribution('sessions.docs.resourceOpener', WorkbenchPhase.BlockRestore, accessor => {
	const generated = accessor.get(IArtifactCatalogService);
	const docs = accessor.get(IDocsService);
	const open = createDocsOpener(accessor);
	const contextKeys = accessor.get(IContextKeyService);
	return accessor.get(IOpenerService).registerOpener({
		open: async (target, options) => {
			if (options?.openExternal) return false;
			const resource = typeof target === 'string' ? URI.parse(target) : target;
			if (!docs.isProfileDocumentPath(resource) && !generated.hasResource(resource)) return false;
			await generated.refresh();
			const file = generated.files.find(file => file.resource.toString() === resource.toString());
			if (!file) throw new Error(localize({ bundle: 'ash.artifacts', key: 'artifactUnavailable' }, 'This artifact is unavailable.'));
			if (file.contentType !== DOCX_CONTENT_TYPE || !isDocsResource(file.resource)) { return false; }
			// Resolve the current presentation after the account-scoped catalog refresh.
			if (contextKeys.getValue(AgentWindowModeContext.key) === 'code') return false;
			await open(file.resource, { label: file.title });
			return true;
		}
	});
});

registerEditorPane({
	id: DOCS_EDITOR_ID,
	get name() { return localize('sessions.artifacts.docs', 'Docs'); },
	canOpen: input => input.editorId === DOCS_EDITOR_ID && !isResourceDiffEditorInput(input) && (isDocsResource(input.resource) || /\.md$/iu.test(input.resource.path)) ? EditorPaneMatch.Default : EditorPaneMatch.None,
	createInput: createDocsInput,
	async create(options) {
		if (!options.instantiationService) throw new Error('Docs requires the Workbench instantiation service');
		const { DocsEditorPane } = await import('./docsEditorPane.js');
		return options.instantiationService.createInstance(DocsEditorPane, options.onSave);
	},
});

CommandsRegistry.register(EDIT_CHAT_WRITING_COMMAND_ID, (accessor, html, title) => {
	if (typeof html !== 'string' || title !== undefined && typeof title !== 'string') {
		throw new TypeError(localize('sessions.artifacts.writingImportFailed', 'This writing block could not be opened in Docs.'));
	}
	return openWritingDraft(accessor, html, title);
});

const chatWorkspace = ContextKeyExpr.notEquals(AgentWindowModeContext.key, 'code');

registerAction2(class ConnectLocalDocx extends Action2 {
	constructor() {
		super({
			id: CONNECT_LOCAL_DOCX_COMMAND_ID, title: localize2({ bundle: 'ash.docs', key: 'connectLocal' }, 'Connect Local Word Document…'),
			icon: Lxicon.docxBlue, f1: true, precondition: chatWorkspace,
			menu: [
				{ id: MenuId.MenubarFileMenu, when: chatWorkspace, group: '2_files', order: 9 },
				{ id: Menus.EditorAddTab, when: chatWorkspace, group: 'navigation', order: 2 },
			],
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const context = accessor.get(IContextKeyService);
		if (!context.contextMatchesRules(chatWorkspace)) return;
		const storage = accessor.get(IStorageService);
		const sessions = accessor.get(ISessionsManagementService);
		const open = createDocsOpener(accessor);
		const resource = (await accessor.get(IFileDialogService).showOpenDialog({
			canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
			filters: [{ name: localize('document.output.docx', 'Word document (DOCX)'), extensions: ['docx'] }],
		}))?.[0];
		if (!resource || !context.contextMatchesRules(chatWorkspace)) return;
		if (!isLocalDocx(resource)) throw new Error(localize('document.output.unsupportedInput', 'The selected file format is not supported by this document provider.'));
		const title = basename(resource);
		const existing = readArtifactSessionBindings(storage).find(item => item.kind === 'docs' && extUri.isEqual(item.resource, resource));
		if (!existing) {
			const { session, threadId } = await sessions.startNewSession(title, {
				workspace: { type: 'current' }, providerId: LOCAL_AGENT_HOST_PROVIDER_ID,
				creation: { kind: 'chat', catalogOnly: true, token: CancellationToken.None },
			});
			await saveArtifactSessionBinding(storage, { resource, kind: 'docs', sessionId: session.sessionId, threadId });
		}
		if (context.contextMatchesRules(chatWorkspace)) await open(existing?.resource ?? resource, { label: title });
	}
});

CommandsRegistry.register(CREATE_DOCS_ARTIFACT_DRAFT_COMMAND_ID, accessor => createDocsDraftFile(accessor, 'document.docx'));

CommandsRegistry.register(OPEN_DOCS_ARTIFACT_COMMAND_ID, (accessor, value, label) => {
	const bound = readArtifactSessionBindings(accessor.get(IStorageService)).find(binding => binding.kind === 'docs' && binding.resource.toString() === value);
	if (bound) return createDocsOpener(accessor)(bound.resource, { label: typeof label === 'string' ? label : isLocalDocx(bound.resource) ? basename(bound.resource) : localize('sessions.artifacts.untitledDocument', 'Untitled document') });
	const draft = accessor.get(IDocsService).drafts.find(resource => resource.toString() === value);
	if (draft) return createDocsOpener(accessor)(draft, { label: basename(draft) });
	// Other card targets must still belong to a retained document editor.
	const generated = accessor.get(IArtifactCatalogService);
	const input = accessor.get(IEditorPart).groups.flatMap(group => group.editors.map(editor => editor.input)).find(input =>
		input.resource.toString() === value && isRetainedDocsInput(input, generated, accessor.get(IDocsService)));
	if (!input) { throw new TypeError(localize('sessions.artifacts.unavailableDocument', 'This document is no longer open.')); }
	return createDocsOpener(accessor)(input.resource, { label: input.label });
});
async function resolveDocsResource(accessor: ServicesAccessor, resource: URI, label?: string) {
	if (!isDocsResource(resource) && !([Schemas.file, Schemas.untitled, Schemas.vscodeUserData].includes(resource.scheme) && /\.md$/iu.test(resource.path))) return undefined;
	if (resource.scheme === Schemas.vscodeUserData && accessor.get(IDocsService).isProfileDocumentPath(resource)) {
		const generated = accessor.get(IArtifactCatalogService);
		await generated.refresh().catch(() => undefined);
		const file = generated.files.find(file => file.resource.toString() === resource.toString());
		return file && { resource, label: file.title };
	}
	return { resource, label };
}

registerArtifactEditorRestorer(DOCS_EDITOR_ID, async (services, input) => {
	const source = await services.invokeFunction(resolveDocsResource, input.resource, input.label);
	if (!source) return undefined;
	try { await services.get(IFileService).stat(source.resource); }
	catch (error) {
		if (error instanceof FileNotFoundError) return undefined;
		throw error;
	}
	return services.invokeFunction(docsEntry, source);
});

CommandsRegistry.register('sessions.restore.docs', async (accessor, source) => {
	const resource = restoredDocsResource(accessor.get(IStorageService));
	const commands = accessor.get(ICommandService);
	const open = createDocsOpener(accessor);
	const input = resource && await resolveDocsResource(accessor, resource);
	if (!input) return commands.executeCommand('sessions.show.artifacts', source);
	return open(input.resource, { label: input.label, source: source === 'restore' ? source : undefined });
});

registerAction2(class NewDocumentAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.document.new', title: localize2('document.new', 'New Document'), icon: Lxicon.fileText, f1: true, precondition: chatWorkspace,
			menu: [
				{ id: MenuId.MenubarFileMenu, when: chatWorkspace, group: '1_file', order: -0.5 },
				{ id: Menus.EditorAddTab, when: chatWorkspace, group: 'navigation', order: 1 },
			],
		});
	}
	override async run(accessor: ServicesAccessor): Promise<void> {
		if (!accessor.get(IContextKeyService).contextMatchesRules(chatWorkspace)) return;
		await createDocsDocument(accessor);
	}
});

for (const format of ['text', 'markdown'] as const) {
	registerAction2(class ConvertToDocumentAction extends Action2 {
		constructor() {
			super({
				id: `workbench.action.document.import.${format}`, title: format === 'markdown'
					? localize2('document.importMarkdown', 'Convert Active Markdown to Document')
					: localize2('document.importText', 'Convert Active Text to Document'), f1: true
			});
		}
		override run(accessor: ServicesAccessor): Promise<void> { return convertActiveTextToDocument(accessor, format); }
	});
	registerAction2(class ExportDocumentAction extends Action2 {
		constructor() {
			super({
				id: `workbench.action.document.export.${format}`, title: format === 'markdown'
					? localize2('document.exportMarkdown', 'Export Document as Markdown')
					: localize2('document.exportText', 'Export Document as Plain Text'), f1: true
			});
		}
		override run(accessor: ServicesAccessor): Promise<void> { return exportActiveDocument(accessor, format); }
	});
}

for (const operation of ['import', 'export'] as const) registerAction2(class DocumentArtifactAction extends Action2 {
	constructor() {
		const importing = operation === 'import';
		const when = importing ? chatWorkspace : undefined;
		super({
			id: `workbench.action.document.${operation}.file`,
			title: importing ? localize2('document.output.import', 'Import Document File…') : localize2('document.output.export', 'Export Document File…'),
			f1: true,
			precondition: when,
			menu: { id: MenuId.MenubarFileMenu, when, group: '2_files', order: importing ? 10 : 11 },
		});
	}
	override async run(accessor: ServicesAccessor, format?: unknown): Promise<void> {
		if (operation === 'import') {
			if (accessor.get(IContextKeyService).contextMatchesRules(chatWorkspace)) await importDocumentArtifact(accessor);
		} else {
			await exportDocumentArtifact(accessor, typeof format === 'string' ? format : undefined);
		}
	}
});
