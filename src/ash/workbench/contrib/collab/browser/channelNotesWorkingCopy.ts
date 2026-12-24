import { CancellationError } from '../../../../base/common/errors.js';
import { Event, Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import { TextModel } from '../../../../editor/common/model/textModel.js';
import { localize } from '../../../../nls.js';
import { IChannelService, type ChannelSpace, type ChannelRole } from '../../../../platform/collab/common/channelService.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import { BufferCollabSession } from '../../../services/collab/browser/bufferCollabSession.js';
import { BufferCollabState, type BufferCollabProfile } from '../../../services/collab/common/bufferCollabService.js';
import type { IWorkingCopy } from '../../../services/workingCopy/common/workingCopy.js';
import { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import { channelNotesResource, CHANNEL_NOTES_EDITOR_ID } from '../common/collab.js';

/** Views share one server-backed replica. Keep an offline replica alive until its last edit is acknowledged. */
export class ChannelNotesWorkingCopy extends Disposable implements IWorkingCopy {
	readonly model: TextModel;
	readonly session: BufferCollabSession;
	readonly typeId = CHANNEL_NOTES_EDITOR_ID;
	readonly backupKind = 'text';
	readonly backupLanguageId = 'markdown';
	readonly hasExternalChange = false;
	readonly onDidChangeExternalChange = Event.None;
	private readonly dirty = this._register(new Emitter<void>());
	readonly onDidChangeDirty = this.dirty.event;
	readonly onDidChangeContent: Event<void>;
	private readonly ready: Promise<boolean>;
	private views = 0;
	private lastDirty = false;

	static async acquire(input: IResourceEditorInput, profile: BufferCollabProfile, signal: AbortSignal, lifetime: DisposableStore, services: IInstantiationService): Promise<ChannelNotesWorkingCopy> {
		const channels = services.get(IChannelService);
		if (!channels.space) await channels.refresh();
		signal.throwIfAborted();
		const space = channels.space;
		const channel = space?.channels.find(entry => channelNotesResource(space, entry.id).toString() === input.resource.toString());
		const role = space?.members.find(entry => entry.id === space.memberId)?.role;
		if (!space || !channel || !role) throw new Error(localize('collaboration.notesDenied', 'Channel notes are unavailable for this account.'));
		const copies = services.get(IWorkingCopyService);
		const existing = copies.get({ resource: input.resource, typeId: CHANNEL_NOTES_EDITOR_ID });
		const copy = existing instanceof ChannelNotesWorkingCopy ? existing : new ChannelNotesWorkingCopy(input.resource, profile, services, space, channel.id, role);
		copy.views++;
		const release = toDisposable(() => { copy.views--; copy.releaseIfIdle(); });
		lifetime.add(release);
		const cancel = () => release.dispose();
		signal.addEventListener('abort', cancel, { once: true });
		try {
			if (!await copy.ready || signal.aborted || copy.isDisposed) throw new CancellationError();
		} finally { signal.removeEventListener('abort', cancel); }
		return copy;
	}

	private constructor(readonly resource: URI, profile: BufferCollabProfile, private readonly services: IInstantiationService, space: ChannelSpace, channelId: string, role: ChannelRole) {
		super();
		const channels = services.get(IChannelService);
		const reference = { serverUrl: space.serverUrl, spaceId: space.id, channelId };
		this.model = this._register(new TextModel('', { resource, languageId: 'markdown' }));
		this.session = this._register(services.createInstance(BufferCollabSession, this.model, profile, { channel: reference }));
		this.onDidChangeContent = listener => this.model.onDidChangeContent(() => listener());
		this._register(this.onDidChangeContent(() => this.updateDirty()));
		this._register(this.session.onDidConfirm(() => { this.updateDirty(); this.releaseIfIdle(); }));
		const copies = services.get(IWorkingCopyService);
		this._register(copies.register(this));
		this._register(copies.registerAutoSave(this));
		this._register(channels.watch());
		this._register(channels.onDidChange(() => {
			const current = channels.space;
			if (!current || current.id !== space.id || current.memberId !== space.memberId || current.serverUrl !== space.serverUrl
				|| !current.channels.some(entry => entry.id === channelId)
				|| !current.members.some(entry => entry.id === space.memberId && entry.role === role)) {
				this.session.invalidate();
			}
		}));
		const abort = new AbortController();
		this._register(toDisposable(() => abort.abort()));
		this.ready = this.session.connect(abort.signal);
	}

	private releaseIfIdle(): void { if (!this.views && !this.isDirty) this.dispose(); }
	private updateDirty(): void {
		if (this.lastDirty !== this.isDirty) { this.lastDirty = this.isDirty; this.dirty.fire(); }
	}
	get isDirty(): boolean { return this.session.hasPendingChanges; }
	backup(): string { return this.model.getValue(); }
	async restoreBackup(content: string): Promise<void> {
		await this.ready;
		if (content === this.backup()) return;
		throw new Error(localize('collaboration.notesRecovery', 'Save the recovered Markdown separately to avoid overwriting shared notes.'));
	}
	async save(signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
		if (!this.isDirty) return;
		using listeners = new DisposableStore();
		await new Promise<void>((resolve, reject) => {
			const check = () => {
				if (!this.isDirty) resolve();
				else if (this.session.state !== BufferCollabState.Connected) reject(new Error(localize('collaboration.notesPending', 'The server has not confirmed the changes yet.')));
			};
			const cancel = () => reject(new CancellationError());
			signal.addEventListener('abort', cancel, { once: true });
			listeners.add(toDisposable(() => signal.removeEventListener('abort', cancel)));
			listeners.add(this.onDidChangeDirty(check));
			listeners.add(this.session.onDidChangeState(check));
			check();
		});
	}
	async saveAs(resource: URI, signal: AbortSignal): Promise<void> {
		await this.services.get(IFileService).writeFile({ resource, content: this.backup() }, { create: true, overwrite: false }, signal);
	}
	async revert(): Promise<void> {
		if (this.isDirty) throw new Error(localize('collaboration.notesPending', 'The server has not confirmed the changes yet.'));
	}
}
