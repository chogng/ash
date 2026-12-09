import { dirname, extUri } from '../../../../../base/common/resources.js';
import { Schemas } from '../../../../../base/common/network.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { FileSystemProviderErrorCode, IFileService, toFileSystemProviderErrorCode } from '../../../../../platform/files/common/files.js';
import { HookEvents } from '../../common/promptSyntax/hookTypes.js';
import type { HookEvent } from '../../../../../platform/agentHost/common/appServerApi.js';
import { IPromptsService } from '../../common/promptSyntax/service/promptsService.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { filterQuickPickItems } from '../../../../../platform/quickinput/browser/quickInputList.js';
import { createSshRemoteWorkspaceUri } from '../../../../../platform/remote/common/remote.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { IEditorService, type EditorOpenTarget } from '../../../../services/editor/common/editorService.js';
import { IAppServerRemoteAgentService } from '../../../../services/remote/common/appServerRemoteAgentService.js';

/** Project files can be opened before discovery supplies their backend namespace. */
export interface HookConfigurationTarget {
	readonly configPath: string;
	readonly namespace: string | undefined;
}

export interface IHookQuickPickOptions {
	readonly editorTarget?: EditorOpenTarget;
}

const userHooksResource = URI.from({ scheme: Schemas.vscodeUserData, path: '/user/hooks.toml' });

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
	return accessor.get(IWorkspaceContextService).getWorkspaceFolder(resource) !== null;
}

export function canAddHook(source: HookConfigurationTarget): boolean {
	return !!source.namespace && /(?:^|[/\\])hooks\.toml$/.test(source.configPath);
}

/** Opens the owning TOML, optionally drafting a disabled declaration in the editor. */
export async function openHookConfiguration(accessor: ServicesAccessor, source: HookConfigurationTarget, options?: IHookQuickPickOptions, event?: HookEvent): Promise<void> {
	if (!canEditHookConfiguration(accessor, source)) {
		throw new Error(localize({ bundle: 'ash.settings', key: 'hooks.editUnavailable' }, 'Edit this configuration on its owning host, or ask Ash to configure it.'));
	}
	if (event && !canAddHook(source)) {
		throw new Error(localize({ bundle: 'ash.settings', key: 'hooks.addUnavailable' }, 'Load the Hook configuration before adding a Hook.'));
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
	const models = event ? accessor.get(ITextModelService) : undefined;
	try {
		await files.stat(resource);
	} catch (error) {
		if (!(error instanceof Error) || toFileSystemProviderErrorCode(error) !== FileSystemProviderErrorCode.FileNotFound) throw error;
		if (!canAddHook(source)) {
			throw new Error(localize({ bundle: 'ash.settings', key: 'hooks.createUnavailable' }, 'Connect to the configuration source before creating hooks.toml.'));
		}
		checkContext();
		await files.createDirectory(dirname(resource));
		checkContext();
		await files.createFile(resource, 'ignore');
	}
	checkContext();
	const input = { resource, languageId: 'toml' };
	if (!models || !event) {
		await editors.openEditor(input, { pinned: true, ignoreError: true }, options?.editorTarget);
		return;
	}
	using reference = await models.createModelReference(resource);
	checkContext();
	const model = reference.object.textEditorModel;
	const id = JSON.stringify(`${source.namespace}:hook:${event}-${generateUuid()}`);
	const program = 'echo';
	const beforeProgram = [
		`[${id}]`, `id = ${id}`, `event = "${event}"`, 'enablement = "disabled"',
		'', `[${id}.action]`, 'type = "process"', 'program = "',
	].join('\n');
	const separator = model.getValueLength() ? '\n\n' : '';
	const end = model.getFullModelRange().getEndPosition();
	const programLine = end.lineNumber + (separator ? 2 : 0) + beforeProgram.split('\n').length - 1;
	const programColumn = 'program = "'.length + 1;
	model.pushStackElement();
	model.pushEditOperations(null, [{ range: Range.fromPositions(end), text: separator + beforeProgram + program + '"\nargs = []\n' }], () => null);
	model.pushStackElement();
	const selection = new Range(programLine, programColumn, programLine, programColumn + program.length);
	await editors.openEditor(input, { pinned: true, ignoreError: true, selection }, options?.editorTarget);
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
		const targets = new Map<IQuickPickItem, { source: HookConfigurationTarget; event?: HookEvent; }>();
		const entries: IQuickPickItem[] = [];
		for (const source of sources) {
			if (!instantiation.invokeFunction(canEditHookConfiguration, source)) { continue; }
			for (const hook of source.hooks.filter(hook => hook.event === event)) {
				const item = { label: hook.id, description: hook.enabled ? localize({ bundle: 'ash.settings', key: 'hooks.enabled' }, 'Enabled') : localize({ bundle: 'ash.settings', key: 'hooks.disabled' }, 'Disabled'), detail: `${hook.program} ${JSON.stringify(hook.args)} · ${source.configPath}` };
				entries.push(item);
				targets.set(item, { source });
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
			const add = canAddHook(source);
			const item = {
				label: add ? localize({ bundle: 'ash.settings', key: 'hooks.addInScope' }, 'Add Hook in {0}', scope) : localize('hooks.configureScope', 'Configure in {0}', scope),
				detail: localize('hooks.configureScopeDetail', 'Open TOML for {0}. Save your changes, then refresh Hooks.', selectedEvent.label),
			};
			entries.push(item);
			targets.set(item, { source, event: add ? event : undefined });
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
		const target = targets.get(chosen)!;
		await instantiation.invokeFunction(openHookConfiguration, target.source, options, target.event);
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
