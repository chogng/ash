import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { ISymphonyBackendService, type ISymphonyBackend } from '../../../../platform/symphony/common/symphonyService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import type { SymphonyControl, SymphonyMessage, SymphonySnapshot, SymphonySubmitMode, SymphonyTaskTarget } from '../../../../platform/symphony/common/symphonyService.js';

export const SymphonyNavigationId = 'sessions.navigation.symphony';
export const SymphonyMonitorResource = URI.from({ scheme: 'ash-symphony', path: '/monitor' });
const workflowSelectionKey = 'sessions.symphony.workflowId';
export interface SymphonyViewState extends SymphonySnapshot {
	readonly workflowId: string | undefined;
	readonly loaded: boolean;
	readonly selected: string | undefined;
	readonly description: string;
	readonly messages: readonly SymphonyMessage[];
	readonly loading: boolean;
	readonly error: string | undefined;
}
export interface ISymphonyService {
	readonly state: IObservable<SymphonyViewState>;
	readonly available: boolean;
	readonly onDidRevealIssue: Event<string>;
	watch(): IDisposable;
	refresh(): Promise<void>;
	selectWorkflow(id: string | undefined): void;
	select(id: string): void;
	revealIssue(id: string): void;
	configure(path: string): Promise<boolean>;
	submit(target: SymphonyTaskTarget, title: string, prompt: string, mode?: SymphonySubmitMode): Promise<boolean>;
	control(id: string, control: SymphonyControl): Promise<void>;
	enable(workflowId: string, enabled: boolean): Promise<void>;
	pull(workflowId: string): Promise<void>;
}
export const ISymphonyService = createServiceIdentifier<ISymphonyService>('symphonyService');

/** Window-local presentation cache. Core owns messages/usage and Symphony owns scheduling. */
export class SymphonyService extends Disposable implements ISymphonyService {
	private readonly view = observableValue<SymphonyViewState>(this, { workflows: [], conversations: [], workflowId: undefined, loaded: false, selected: undefined, description: '', messages: [], loading: false, error: undefined });
	public readonly state = this.view;
	private readonly issueRevealed = this._register(new Emitter<string>());
	public readonly onDidRevealIssue = this.issueRevealed.event;
	public readonly available: boolean;
	private watchers = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private refreshing: Promise<void> | undefined;
	private commandError: string | undefined;
	private selectionGeneration = 0;
	private pollingGeneration = 0;
	private selected: string | undefined;
	private selectedWorkflow: string | undefined;

	constructor(@ISymphonyBackendService private readonly backend: ISymphonyBackend | undefined, @IStorageService private readonly storage: IStorageService) {
		super();
		this.available = !!backend;
		this.selected = storage.get('sessions.symphony.selected', StorageScope.WORKSPACE);
		this.selectedWorkflow = storage.get(workflowSelectionKey, StorageScope.WORKSPACE);
		if (backend) { this._register(backend.onDidChange(() => { if (this.watchers) { void this.refresh(); } })); }
		this._register(toDisposable(() => clearTimeout(this.timer)));
	}

	public watch(): IDisposable {
		if (++this.watchers === 1) { void this.poll(++this.pollingGeneration); }
		return toDisposable(() => { if (--this.watchers === 0) { this.pollingGeneration++; clearTimeout(this.timer); this.timer = undefined; } });
	}
	private async poll(generation: number): Promise<void> {
		await this.refresh();
		if (!this.isDisposed && this.watchers && this.available && generation === this.pollingGeneration) { this.timer = setTimeout(() => { void this.poll(generation); }, 1000); }
	}
	public refresh(): Promise<void> {
		if (this.refreshing) { return this.refreshing; }
		this.refreshing = this.read().finally(() => { this.refreshing = undefined; });
		return this.refreshing;
	}
	private async read(): Promise<void> {
		const backend = this.backend;
		if (!backend) { this.view.set({ ...this.view.get(), error: localize('symphony.unavailable', 'Connect Ash to an App Server with Symphony support to schedule tasks.') }); return; }
		const generation = this.selectionGeneration;
		try {
			const snapshot = await backend.read();
			if (this.isDisposed || generation !== this.selectionGeneration) { return; }
			const selected = snapshot.conversations.some(item => item.id === this.selected) ? this.selected : snapshot.conversations[0]?.id;
			this.selected = selected;
			const previous = this.view.get();
			const workflowId = snapshot.workflows.some(workflow => workflow.id === this.selectedWorkflow) ? this.selectedWorkflow : undefined;
			this.view.set({ ...previous, ...snapshot, loaded: true, workflowId, selected, ...(previous.selected !== selected ? { description: '', messages: [] } : {}), error: this.commandError });
			const feed = selected ? await backend.messages(selected) : undefined;
			if (this.isDisposed || generation !== this.selectionGeneration || selected !== this.selected) { return; }
			const conversations = feed ? snapshot.conversations.map(item => item.id === selected ? feed.conversation : item) : snapshot.conversations;
			this.view.set({ ...this.view.get(), conversations, description: feed?.description ?? '', messages: feed?.messages ?? [], error: this.commandError });
		} catch (error) { if (!this.isDisposed && generation === this.selectionGeneration) { this.view.set({ ...this.view.get(), error: String(error) }); } }
	}
	public selectWorkflow(id: string | undefined): void {
		const state = this.view.get();
		if (id !== undefined && !state.workflows.some(workflow => workflow.id === id)) return;
		this.selectedWorkflow = id;
		this.storage.store(workflowSelectionKey, id, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		this.view.set({ ...state, workflowId: id });
	}
	public select(id: string): void {
		if (this.selected === id) { return; }
		this.selected = id;
		this.selectionGeneration++;
		this.storage.store('sessions.symphony.selected', id, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		this.view.set({ ...this.view.get(), selected: id, description: '', messages: [] });
		void (this.refreshing ?? Promise.resolve()).then(() => this.refresh());
	}
	public revealIssue(id: string): void {
		this.select(id);
		this.issueRevealed.fire(id);
	}
	private async mutate(action: () => Promise<unknown>): Promise<boolean> {
		if (this.view.get().loading || this.isDisposed || !this.available) return false;
		this.commandError = undefined;
		this.view.set({ ...this.view.get(), loading: true, error: undefined });
		try { await action(); await (this.refreshing ?? Promise.resolve()); await this.refresh(); return true; }
		catch (error) { if (!this.isDisposed) { this.commandError = String(error); this.view.set({ ...this.view.get(), error: this.commandError }); } return false; }
		finally { if (!this.isDisposed) { this.view.set({ ...this.view.get(), loading: false }); } }
	}
	public async configure(path: string): Promise<boolean> {
		const existing = new Set(this.view.get().workflows.map(workflow => workflow.id));
		let imported: string | undefined;
		const configured = await this.mutate(async () => {
			const snapshot = await this.backend!.configure(path);
			const added = snapshot.workflows.filter(workflow => !existing.has(workflow.id));
			if (added.length === 1) imported = added[0]?.id;
		});
		if (configured && imported) this.selectWorkflow(imported);
		return configured;
	}
	public async submit(target: SymphonyTaskTarget, title: string, prompt: string, mode?: SymphonySubmitMode): Promise<boolean> {
		let createdWorkflow: string | undefined;
		const submitted = await this.mutate(async () => {
			const conversation = await this.backend!.submit(target, title, prompt, mode);
			createdWorkflow = conversation.workflowId;
			this.select(conversation.id);
		});
		if (submitted && 'directory' in target && createdWorkflow) this.selectWorkflow(createdWorkflow);
		return submitted;
	}
	public async control(id: string, control: SymphonyControl): Promise<void> { await this.mutate(() => this.backend!.control(id, control)); }
	public async enable(workflowId: string, enabled: boolean): Promise<void> { await this.mutate(() => this.backend!.enable(workflowId, enabled)); }
	public async pull(workflowId: string): Promise<void> { await this.mutate(() => this.backend!.pull(workflowId)); }
}
