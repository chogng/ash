import { dirname, extUri } from '../../../../../base/common/resources.js';
import { Schemas } from '../../../../../base/common/network.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { FileSystemProviderErrorCode, IFileService, toFileSystemProviderErrorCode, type IFileContent } from '../../../../../platform/files/common/files.js';
import { HookEvents } from '../../common/promptSyntax/hookTypes.js';
import type { AgentToolRuntime, HookDeclaration, HookEvent, HookRecipe, HookSource } from '../../../../../platform/agentHost/common/appServerApi.js';
import { IPromptsService } from '../../common/promptSyntax/service/promptsService.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { filterQuickPickItems } from '../../../../../platform/quickinput/browser/quickInputList.js';
import { createSshRemoteWorkspaceUri } from '../../../../../platform/remote/common/remote.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { EditorPartModalVisibleContext, ResourceContext } from '../../../../common/contextkeys.js';
import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { IEditorService, type EditorOpenTarget } from '../../../../services/editor/common/editorService.js';
import { IAppServerRemoteAgentService } from '../../../../services/remote/common/appServerRemoteAgentService.js';

/** Project files can be opened before discovery supplies their backend namespace. */
export interface HookConfigurationTarget {
	readonly configPath: string;
	readonly namespace: string | undefined;
	/** The backend supplies this only when this Session can write the discovered Hook file. */
	readonly setEnablement?: HookSource['setEnablement'];
}

export interface IHookQuickPickOptions {
	readonly editorTarget?: EditorOpenTarget;
}

const userHooksResource = URI.from({ scheme: Schemas.vscodeUserData, path: '/user/hooks.toml' });
const userHooksConfiguration: HookConfigurationTarget = { namespace: 'user', configPath: userHooksResource.path };
const builtinHooksScheme = 'ash-builtin-hooks';

export function projectHooksResource(folder: URI): URI {
	return URI.joinPath(folder, '.ash', 'hooks.toml');
}

export function getHookConfigurationResource(accessor: ServicesAccessor, source: HookConfigurationTarget): URI | undefined {
	const connection = accessor.get(IAppServerRemoteAgentService).connection;
	if (source.namespace === 'user') { return connection?.kind === 'local' ? userHooksResource : undefined; }
	return connection?.kind === 'ssh' ? createSshRemoteWorkspaceUri(connection.host, source.configPath)
		: connection?.kind === 'remote' ? URI.from({ scheme: Schemas.ashRemote, authority: connection.authority, path: source.configPath })
			: URI.file(source.configPath);
}

export function canEditHookConfiguration(accessor: ServicesAccessor, source: HookConfigurationTarget): boolean {
	const resource = getHookConfigurationResource(accessor, source);
	if (!resource) { return false; }
	if (source.namespace === 'user') {
		return accessor.get(IFileService).hasProvider(resource);
	}
	return accessor.get(IWorkspaceContextService).getWorkspaceFolder(resource) !== null
		|| (!!source.setEnablement && accessor.get(IFileService).hasProvider(resource));
}

function canCreateHookConfiguration(source: HookConfigurationTarget): boolean {
	return !!source.namespace && /(?:^|[/\\])hooks\.toml$/.test(source.configPath);
}

/** Both templates and drafts start disabled, independent of existing group settings. */
export type HookDraft = {
	readonly id: string;
	readonly event: HookEvent;
	readonly toolNames?: readonly string[];
} & (
		| { readonly recipe: HookRecipe; readonly message?: string; }
		| { readonly program: string; readonly args: readonly string[]; readonly runtime?: AgentToolRuntime; }
	);

function disabledDeclaration(draft: HookDraft, eol: string): string {
	const id = JSON.stringify(draft.id);
	return [
		`[${id}]`, `id = ${id}`, `event = "${draft.event}"`, 'enablement = "disabled"',
		...(draft.toolNames?.length ? [`matcher.toolNames = ${JSON.stringify(draft.toolNames)}`] : []),
		`[${id}.action]`,
		...('recipe' in draft
			? ['type = "recipe"', `recipe = ${JSON.stringify(draft.recipe)}`, ...(draft.message ? [`message = ${JSON.stringify(draft.message)}`] : [])]
			: [...(draft.runtime ? ['type = "runtime"', `runtime = ${JSON.stringify(draft.runtime)}`] : ['type = "process"', `program = ${JSON.stringify(draft.program)}`]), `args = ${JSON.stringify(draft.args)}`]),
		'',
	].join(eol);
}

/** Append only to the snapshot we read. Keep comments, unknown formatting and line endings intact. */
export async function installHookTemplate(accessor: ServicesAccessor, source: HookSource, template: HookDraft, checkCurrent: () => void): Promise<void> {
	if (!source.setEnablement || !canCreateHookConfiguration(source) || !canEditHookConfiguration(accessor, source)) {
		throw new Error(localize({ bundle: 'ash.settings', key: 'hooks.editUnavailable' }, 'Edit this configuration on its owning host, or ask Ash to configure it.'));
	}
	const resource = getHookConfigurationResource(accessor, source)!;
	const files = accessor.get(IFileService);
	const id = `${source.namespace}:hook:${template.id}`;
	let current: IFileContent | undefined;
	try {
		current = await files.readFile(resource);
	} catch (error) {
		if (!(error instanceof Error) || toFileSystemProviderErrorCode(error) !== FileSystemProviderErrorCode.FileNotFound) throw error;
		checkCurrent();
		await files.createDirectory(dirname(resource));
	}
	checkCurrent();
	const original = current?.content ?? '';
	if (source.hooks.some(hook => hook.id === id) || original.includes(JSON.stringify(id)) || original.includes(`'${id}'`)) {
		throw new Error(localize({ bundle: 'ash.settings', key: 'hooks.duplicate' }, 'This Hook ID is already in use.'));
	}
	const eol = original.includes('\r\n') ? '\r\n' : '\n';
	const separator = !original ? '' : original.endsWith('\n') ? eol : eol + eol;
	const content = original + separator + disabledDeclaration({ ...template, id }, eol);
	await files.writeFile({ resource, content, encoding: current?.encoding, expectedRevision: current?.revision }, { create: !current, overwrite: !!current });
}

/** Opening an existing declaration only selects it. Explicit additions are undoable, disabled drafts. */
export async function openHookConfiguration(accessor: ServicesAccessor, source: HookConfigurationTarget, options?: IHookQuickPickOptions, declaration?: string | HookDraft): Promise<void> {
	if (!canEditHookConfiguration(accessor, source)) {
		throw new Error(localize({ bundle: 'ash.settings', key: 'hooks.editUnavailable' }, 'Edit this configuration on its owning host, or ask Ash to configure it.'));
	}
	const remote = accessor.get(IAppServerRemoteAgentService);
	const workspace = accessor.get(IWorkspaceContextService);
	const connection = remote.connection;
	const workspaceSnapshot = workspace.getWorkspace();
	// File IO can outlive a workspace or connection; do not create or focus an old host's file.
	const checkContext = (): void => {
		if (connection !== remote.connection || workspaceSnapshot !== workspace.getWorkspace()) throw new CancellationError();
	};
	const resource = getHookConfigurationResource(accessor, source)!;
	const files = accessor.get(IFileService);
	const editors = accessor.get(IEditorService);
	const models = declaration ? accessor.get(ITextModelService) : undefined;
	try {
		await files.stat(resource);
	} catch (error) {
		if (!(error instanceof Error) || toFileSystemProviderErrorCode(error) !== FileSystemProviderErrorCode.FileNotFound) throw error;
		if (!canCreateHookConfiguration(source)) {
			throw new Error(localize({ bundle: 'ash.settings', key: 'hooks.createUnavailable' }, 'Connect to the configuration source before creating hooks.toml.'));
		}
		checkContext();
		await files.createDirectory(dirname(resource));
		checkContext();
		await files.createFile(resource, 'ignore');
	}
	checkContext();
	const input = { resource, languageId: 'toml' };
	if (!models || !declaration) {
		await editors.openEditor(input, { pinned: true, ignoreError: true }, options?.editorTarget);
		return;
	}
	using reference = await models.createModelReference(resource);
	checkContext();
	const model = reference.object.textEditorModel;
	if (typeof declaration !== 'string') {
		const id = JSON.stringify(declaration.id);
		if (model.findMatches(id, false, false, true, null, false, 1).length) {
			throw new Error(localize({ bundle: 'ash.settings', key: 'hooks.duplicate' }, 'This Hook ID is already in use.'));
		}
		const eol = model.getEOL();
		const end = model.getFullModelRange().collapseToEnd();
		const prefix = model.getValueLength() === 0 ? '' : end.startColumn === 1 ? eol : eol + eol;
		const text = prefix + disabledDeclaration(declaration, eol);
		model.pushStackElement();
		model.pushEditOperations(null, [{ range: end, text }], () => null);
		model.pushStackElement();
	}
	const hookId = typeof declaration === 'string' ? declaration : declaration.id;
	const selection = model.findMatches(hookId, false, false, true, null, false, 1)[0]?.range;
	await editors.openEditor(input, { pinned: true, ignoreError: true, selection }, options?.editorTarget);
}

/** Shows the server's current built-in declarations in the shared read-only text editor. */
export function openBuiltinHookConfiguration(
	accessor: ServicesAccessor,
	event: HookEvent,
	label: string,
	paused: boolean,
	hooks: readonly { readonly title: string; readonly hook: HookDeclaration; }[],
	options?: IHookQuickPickOptions,
): Promise<void> {
	const lines = [`# ${localize({ bundle: 'ash.settings', key: 'hooks.builtinConfigurationHint' }, 'Ash supplies these built-in Hooks. Use the switches in Global to change their enablement.')}`];
	if (paused) {
		lines.push(`# ${localize({ bundle: 'ash.settings', key: 'hooks.eventPaused' }, 'This event’s Hook group is paused.')}`);
	}
	for (const { title, hook } of hooks) {
		const id = JSON.stringify(hook.id);
		lines.push('', `# ${title}`, `[${id}]`, `id = ${id}`, `event = "${hook.event}"`, `enablement = "${hook.enabled ? 'enabled' : 'disabled'}"`);
		if (hook.toolNames.length) {
			lines.push('', `[${id}.matcher]`, `toolNames = ${JSON.stringify(hook.toolNames)}`);
		}
		lines.push('', `[${id}.action]`, 'type = "process"', `program = ${JSON.stringify(hook.program)}`, `args = ${JSON.stringify(hook.args)}`);
	}
	const authority = canEditHookConfiguration(accessor, userHooksConfiguration) ? 'local' : 'remote';
	return accessor.get(IEditorService).openEditor({
		resource: URI.from({ scheme: builtinHooksScheme, authority, path: `/${event}.toml`, query: generateUuid() }),
		label, languageId: 'toml', readOnly: true, showBreadcrumbs: false, initialText: lines.join('\n') + '\n',
	}, { pinned: true, ignoreError: true }, options?.editorTarget);
}

/** Selects a lifecycle event, then opens an existing Hook or its configuration scope. */
export async function showConfigureHooksQuickPick(accessor: ServicesAccessor, options?: IHookQuickPickOptions): Promise<void> {
	const instantiation = accessor.get(IInstantiationService);
	const prompts = accessor.get(IPromptsService);
	const remote = accessor.get(IAppServerRemoteAgentService);
	const workspace = accessor.get(IWorkspaceContextService);
	const chats = accessor.get(IChatSessionNavigationService);
	const notifications = accessor.get(INotificationService);
	using lifetime = new DisposableStore();
	const picker = lifetime.add(accessor.get(IQuickInputService).createQuickPick<IQuickPickItem>());
	let items: readonly IQuickPickItem[] = HookEvents.map(event => ({ label: event[0].toUpperCase() + event.slice(1) }));
	picker.items = items;
	picker.ariaLabel = picker.placeholder = localize('hooks.selectEvent', 'Select a lifecycle event');
	let cancelled = false;
	let opening = false;
	let accept: (item: IQuickPickItem | undefined) => void = () => { };
	lifetime.add(picker.onDidAccept(() => {
		const item = picker.selectedItems[0];
		if (!item) return;
		return accept(item);
	}));
	const dismissed = new Promise<undefined>(resolve => {
		lifetime.add(picker.onDidHide(() => { cancelled = true; accept(undefined); resolve(undefined); }));
	});
	lifetime.add(picker.onDidChangeValue(value => { picker.items = filterQuickPickItems(items, value); }));
	const next = (): Promise<IQuickPickItem | undefined> => new Promise(resolve => { accept = resolve; });
	const eventChoice = next();
	picker.show();
	const selectedEvent = await eventChoice;
	if (!selectedEvent || cancelled) { return; }
	const event = HookEvents[items.indexOf(selectedEvent)];
	const connection = remote.connection;
	const sessionId = chats.getActiveConversation()?.sessionId;
	const workspaceSnapshot = workspace.getWorkspace();
	const current = (): boolean => connection === remote.connection && workspaceSnapshot === workspace.getWorkspace() && sessionId === chats.getActiveConversation()?.sessionId;
	picker.busy = true;
	picker.items = [];
	try {
		// Backend reads cannot be cancelled. Release the picker immediately on dismissal and ignore late results.
		const sources = await Promise.race([prompts.getHooks(CancellationToken.None, sessionId), dismissed]);
		if (!sources || cancelled || !current()) { return; }
		const targets = new Map<IQuickPickItem, HookConfigurationTarget>();
		const entries: IQuickPickItem[] = [];
		for (const source of sources) {
			if (!instantiation.invokeFunction(canEditHookConfiguration, source)) { continue; }
			for (const hook of source.hooks.filter(hook => hook.event === event && !hook.builtin)) {
				const item = { label: hook.id, description: hook.enabled ? localize({ bundle: 'ash.settings', key: 'hooks.enabled' }, 'Enabled') : localize({ bundle: 'ash.settings', key: 'hooks.disabled' }, 'Disabled'), detail: `${hook.program} ${JSON.stringify(hook.args)} · ${source.configPath}` };
				entries.push(item);
				targets.set(item, source);
			}
		}
		const scopes: HookConfigurationTarget[] = sources.filter(source => source.namespace === 'user' && instantiation.invokeFunction(canEditHookConfiguration, source));
		for (const folder of workspace.getWorkspace().folders) {
			const resource = projectHooksResource(folder.uri);
			const discovered = sources.find(source => extUri.isEqual(instantiation.invokeFunction(getHookConfigurationResource, source), resource));
			scopes.push(discovered ?? { configPath: resource.scheme === Schemas.file ? resource.fsPath : resource.path, namespace: undefined });
		}
		for (const source of scopes) {
			const scope = source.namespace === 'user' ? localize({ bundle: 'ash.settings', key: 'hooks.user' }, 'User configuration') : source.configPath;
			const item = {
				label: localize('hooks.configureScope', 'Configure in {0}', scope),
				detail: localize('hooks.configureScopeDetail', 'Open TOML for {0}. Save your changes, then refresh Hooks.', selectedEvent.label),
			};
			entries.push(item);
			targets.set(item, source);
		}
		items = entries;
		picker.ariaLabel = picker.placeholder = localize('hooks.selectHook', 'Select a Hook or configuration scope');
		picker.value = '';
		const choice = next();
		picker.items = items;
		picker.busy = false;
		const chosen = await choice;
		if (!chosen || cancelled || !current()) { return; }
		opening = true;
		picker.hide();
		await instantiation.invokeFunction(openHookConfiguration, targets.get(chosen)!, options);
	} catch (error) {
		if ((!cancelled || opening) && !isCancellationError(error)) { notifications.error(localize({ bundle: 'ash.settings', key: 'hooks.actionFailed' }, 'Could not configure Hooks: {0}', error instanceof Error ? error.message : String(error))); }
	} finally {
		picker.hide();
	}
}

export function registerHookActions(): void {
	registerAction2(class ManageHooksAction extends Action2 {
		constructor() { super({ id: 'workbench.action.chat.configure.hooks', title: localize2('hooks.configure', 'Chat: Configure Hooks…'), f1: true }); }
		public override run(accessor: ServicesAccessor): Promise<void> { return showConfigureHooksQuickPick(accessor); }
	});
}

export function registerHookConfigurationEditorActions(): void {
	const builtinPreview = ContextKeyExpr.and(EditorPartModalVisibleContext.isEqualTo(true), ContextKeyExpr.regex(ResourceContext.key, /^ash-builtin-hooks:\/\/local\//));
	registerAction2(class EditGlobalHooksFileAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.editGlobalHooksFile',
				title: localize2({ bundle: 'ash.settings', key: 'hooks.editGlobalFile' }, 'Edit Global hooks.toml'),
				icon: Lxicon.edit,
				precondition: builtinPreview,
				menu: { id: MenuId.ModalEditorTitle, group: 'navigation', order: 90, when: builtinPreview },
			});
		}
		override async run(accessor: ServicesAccessor): Promise<void> {
			const active = accessor.get(IEditorService).activeEditor?.resource;
			if (active?.scheme !== builtinHooksScheme || active.authority !== 'local') return;
			await openHookConfiguration(accessor, userHooksConfiguration, { editorTarget: 'modalGroup' });
		}
	});
}
