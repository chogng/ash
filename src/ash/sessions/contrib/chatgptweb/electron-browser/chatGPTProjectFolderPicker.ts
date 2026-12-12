import type { IAction } from '../../../../base/common/actions.js';
import { streamToBuffer } from '../../../../base/common/buffer.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { getMediaOrTextMime } from '../../../../base/common/mime.js';
import { autorun, derived, type IObservable } from '../../../../base/common/observable.js';
import { basename } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { FileSystemProviderErrorCode, IFileService, toFileSystemProviderErrorCode } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ChatDraftProjectPicker, type ChatDraftProjectPickerSource, type ChatDraftProjectPickerState, type ChatDraftProjectRef } from '../../chat/browser/chatDraftProjectPicker.js';
import { IProjectsViewService } from '../../projects/browser/projectsViewService.js';
import { chatGPTAttachmentLimitMessage, chatGPTAttachmentLimits, chatGPTProjectPreferenceKey, IChatGPTService, isChatGPTNewDraft, type ChatGPTState } from '../browser/chatGPTService.js';

/** A Web draft can group the chat and choose an attachment source independently. */
export class ChatGPTProjectFolderPicker extends Disposable {
	private readonly picker: ChatDraftProjectPicker;
	private readonly operation = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		footer: HTMLElement,
		visible: IObservable<boolean>,
		@IChatGPTService private readonly chat: IChatGPTService,
		@IFileDialogService private readonly dialogs: IFileDialogService,
		@IFileService private readonly files: IFileService,
		@INotificationService private readonly notifications: INotificationService,
		@IProjectsViewService projects: IProjectsViewService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const state = derived<ChatDraftProjectPickerState | undefined>(reader => {
			const current = chat.state.read(reader);
			if (!isChatGPTNewDraft(current)) return undefined;
			projects.state.read(reader);
			const { ashProjectId, projectId, folder } = current.draftTarget ?? {};
			return {
				identity: JSON.stringify([current.catalogScope, current.localConversationId, chat.newDraftRevision]),
				enabled: canChoose(current),
				project: ashProjectId ? { source: 'ash', id: ashProjectId } : projectId ? { source: 'provider', id: projectId } : undefined,
				providerProjects: current.projects.map(project => {
					const key = chatGPTProjectPreferenceKey(current.catalogScope, project.id);
					return { id: project.id, name: project.title, appearance: key ? projects.getCatalogProjectAppearance(key) : undefined };
				}),
				attachmentFolder: folder,
			};
		});
		this.picker = this._register(instantiation.createInstance(ChatDraftProjectPicker, footer, visible, {
			state,
			setProject: project => this.setProject(project),
			folderActions: context => this.folderActions(context),
		} satisfies ChatDraftProjectPickerSource));
		let previousIdentity: string | undefined;
		this._register(autorun(reader => {
			const current = state.read(reader);
			const identity = visible.read(reader) && current?.enabled ? current.identity : undefined;
			if (identity !== previousIdentity) this.operation.clear();
			previousIdentity = identity;
		}));
	}

	getAttachMenuProjectActions(): readonly IAction[] | undefined {
		return this.picker.getAttachMenuProjectActions();
	}

	private setProject(project: ChatDraftProjectRef | undefined): boolean {
		if (!canChoose(this.chat.state.get())) return false;
		this.chat.setDraftTarget({
			ashProjectId: project?.source === 'ash' ? project.id : undefined,
			projectId: project?.source === 'provider' ? project.id : undefined,
		});
		const target = this.chat.state.get().draftTarget;
		return project?.source === 'ash' ? target?.ashProjectId === project.id
			: project?.source === 'provider' ? target?.projectId === project.id
				: !target?.ashProjectId && !target?.projectId;
	}

	private folderActions({ isCurrent, focus, selectionChanged }: Parameters<NonNullable<ChatDraftProjectPickerSource['folderActions']>>[0]): IAction[] {
		const state = this.chat.state.get();
		const choose = (folder: URI | undefined) => {
			if (!isCurrent()) return;
			this.chat.setDraftTarget({ folder });
			selectionChanged();
		};
		const folder = state.draftTarget?.folder;
		const folders: IAction[] = [{
			id: 'folder.choose', label: localize('sessions.chatgpt.chooseFolder', 'Choose folder…'),
			tooltip: folder?.fsPath ?? '', icon: Lxicon.folder, enabled: true,
			run: () => this.runFileAction(isCurrent, focus, async (_cancellation, current) => {
				const [selected] = await this.dialogs.showOpenDialog({
					title: localize('sessions.chatgpt.chooseFolder', 'Choose folder…'),
					defaultUri: folder, canSelectFolders: true, canSelectFiles: false, availableFileSystems: ['file'],
				}) ?? [];
				if (selected && current()) choose(selected);
			}),
		}];
		if (folder) {
			folders.push({
				id: 'folder.attach', label: localize('sessions.chatgpt.attachFromFolder', 'Attach files from folder…'),
				tooltip: folder.fsPath, icon: Lxicon.add, enabled: state.connected && state.networkAvailable,
				run: () => this.runFileAction(isCurrent, focus, (cancellation, current) => this.attachFromFolder(folder, cancellation, current)),
			}, {
				id: 'folder.clear', label: localize('sessions.chatgpt.clearFolder', 'Clear folder'),
				tooltip: '', enabled: true, run: () => choose(undefined),
			});
		}
		return folders;
	}

	private async runFileAction(isCurrent: () => boolean, focus: () => void, run: (cancellation: CancellationTokenSource, current: () => boolean) => Promise<void>): Promise<void> {
		if (this.operation.value || !isCurrent()) return;
		focus();
		const operation = this.operation.value = new DisposableStore();
		const cancellation = new CancellationTokenSource();
		operation.add(toDisposable(() => cancellation.dispose(true)));
		const current = () => !cancellation.token.isCancellationRequested && isCurrent();
		try {
			await run(cancellation, current);
		} catch (error) {
			if (current()) this.notifications.error(error instanceof Error ? error : String(error));
		} finally {
			if (this.operation.value === operation) this.operation.clear();
		}
	}

	private async attachFromFolder(folder: URI, cancellation: CancellationTokenSource, isCurrent: () => boolean): Promise<void> {
		const resources = await this.dialogs.showOpenDialog({
			title: localize('sessions.chatgpt.attachFromFolder', 'Attach files from folder…'),
			defaultUri: folder, canSelectFolders: false, canSelectFiles: true, canSelectMany: true, availableFileSystems: ['file'],
		});
		if (!resources?.length || !isCurrent()) return;
		const state = this.chat.state.get();
		if (!state.connected || !state.networkAvailable || state.draftTarget?.folder !== folder) return;
		const attachments = state.attachments;
		const limits = chatGPTAttachmentLimits;
		if (attachments.length + resources.length > limits.count) throw new Error(chatGPTAttachmentLimitMessage());
		let remaining = limits.totalBytes - attachments.reduce((total, file) => total + file.size, 0);
		const files: File[] = [];
		for (const resource of resources) {
			if (!isCurrent() || resource.scheme !== 'file' || resource.authority) return;
			const name = basename(resource);
			try {
				const content = await this.files.readFileStream(resource, { limits: { size: Math.min(remaining, limits.fileBytes) } }, cancellation.token);
				const bytes = await streamToBuffer(content.value);
				remaining -= bytes.byteLength;
				files.push(new File([new Uint8Array(bytes.buffer)], name, { type: getMediaOrTextMime(name) }));
			} catch (error) {
				if (error instanceof Error && toFileSystemProviderErrorCode(error) === FileSystemProviderErrorCode.FileTooLarge) {
					throw new Error(chatGPTAttachmentLimitMessage());
				}
				throw error;
			}
		}
		if (isCurrent() && this.chat.state.get().draftTarget?.folder === folder) await this.chat.attachFiles(files);
	}
}

function canChoose(state: ChatGPTState): boolean {
	return isChatGPTNewDraft(state) && !state.busy && !state.sending && !state.managing && !state.uncertain && state.voice === 'idle';
}
