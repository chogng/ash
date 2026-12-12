import { promiseWithResolvers, raceCancellationError } from '../../../../../base/common/async.js';
import { canceled } from '../../../../../base/common/errors.js';
import { Emitter } from '../../../../../base/common/event.js';
import type { JsonValue } from '../../../../../base/common/jsonValue.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { pageRules, type BrowserPageRules, type BrowserPageSnapshot } from '../../../../../platform/browserView/common/browserPage.js';
import { BrowserViewStorageScope, IBrowserViewService } from '../../../../../platform/browserView/common/browserView.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IBrowserViewWorkbenchService, type IBrowserViewModel } from '../../../browserView/common/browserView.js';
import type { ChatSessionRequest, OpenChatBrowser } from '../../common/chatSessionsService.js';
import { invalid, record, text, type ChatSessionData } from './chatSessionData.js';

type Route = (path: string) => { project?: string; session?: string; } | undefined;

// Only literal segments and two single-segment captures are accepted. Routes
// classify links already present on the page, never synthesize a destination.
function route(template: JsonValue, kind: 'project' | 'session'): Route {
	const parts = text(template, 256).split('/');
	if (parts.shift() !== '' || !parts.length || parts.length > 12) throw invalid();
	const fields = new Set<string>();
	for (const part of parts) {
		if (/^[a-zA-Z0-9_-]+$/u.test(part)) continue;
		const field = /^[a-zA-Z0-9_-]*\{(session|project)\}$/u.exec(part)?.[1];
		if (!field || fields.has(field)) throw invalid();
		fields.add(field);
	}
	if (!fields.has(kind) || kind === 'project' && fields.has('session')) throw invalid();
	return path => {
		const segments = path.replace(/\/$/u, '').split('/').slice(1);
		if (segments.length !== parts.length) return;
		const result: { project?: string; session?: string; } = {};
		for (const [i, part] of parts.entries()) {
			const segment = segments[i]!;
			const index = part.indexOf('{');
			if (index < 0) {
				if (segment !== part) return;
			} else {
				if (!segment.startsWith(part.slice(0, index)) || segment.length <= index || segment.length > 512) return;
				if (part.endsWith('{project}')) result.project = segment;
				else result.session = segment;
			}
		}
		return result;
	};
}

interface Row { readonly id: string; readonly title: string; readonly path: string; readonly projectId?: string; }

export function browserChatRules(input: JsonValue) {
	const data = record(input);
	if (data.version !== 1 || !Array.isArray(data.sessions) || !data.sessions.length || data.sessions.length > 8) throw invalid();
	const rules = pageRules(data);
	const project = route(data.project, 'project');
	const sessions = data.sessions.map(value => route(value, 'session'));
	const chat = (path: string) => {
		for (const match of sessions) {
			const result = match(path);
			if (result) return result;
		}
		return undefined;
	};
	return { rules, project, chat };
}

interface Page {
	readonly view: IBrowserViewModel;
	readonly lifetime: AbortController;
	readonly listeners: DisposableStore;
	readonly binding: string;
}

/** An opt-in projection of a single ephemeral tab. The package supplies only
 * declarative rules. Page data and composed messages never go to the MCP process. */
export class BrowserChat extends Disposable {
	private page?: Page;
	private scope = generateUuid();
	private readonly projects = new Map<string, Row>();
	private readonly chats = new Map<string, Row>();
	private snapshot?: BrowserPageSnapshot;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private writing?: string;
	private failed?: string;

	constructor(
		private readonly title: string,
		private readonly config: ReturnType<typeof browserChatRules>,
		private readonly authorize: (signal: AbortSignal) => Promise<void>,
		@IDialogService private readonly dialogs: IDialogService,
		@IBrowserViewWorkbenchService private readonly browsers: IBrowserViewWorkbenchService,
		@IBrowserViewService private readonly views: IBrowserViewService,
	) { super(); }

	private get rules(): BrowserPageRules { return this.config.rules; }

	list(): ChatSessionData {
		const snapshot = this.snapshot;
		const sessionId = snapshot && this.config.chat(snapshot.path)?.session;
		const selected = snapshot && this.config.project(snapshot.path)?.project;
		return {
			projects: [...this.projects.values()], sessions: [...this.chats.values()], models: [],
			sync: {
				scope: this.scope, state: snapshot ? 'on' : this.page ? 'waiting' : 'off',
				projectNavigation: { selected },
				current: snapshot && sessionId && snapshot.messages.length ? { sessionId, messages: snapshot.messages } : undefined,
			},
		};
	}

	private accept(snapshot: BrowserPageSnapshot): void {
		if (this.snapshot && this.snapshot.identity !== snapshot.identity) {
			this.disconnect();
			return;
		}
		this.snapshot = snapshot;
		this.projects.clear();
		this.chats.clear();
		for (const { path, title, collection } of snapshot.links) {
			const id = !collection && this.config.project(path)?.project;
			if (id && this.projects.size < 1024) this.projects.set(id, { id, title, path });
		}
		const active = this.config.project(snapshot.path)?.project;
		const add = (path: string, title: string, collection: boolean) => {
			const match = this.config.chat(path);
			if (!match?.session || this.chats.size >= 4096) return;
			const id = match.session;
			const prior = this.chats.get(id);
			const group = match.project ?? (collection ? active : undefined);
			const projectId = group && this.projects.has(group) ? group : prior?.projectId;
			this.chats.set(id, { id, title: prior?.title ?? title, projectId, path });
		};
		for (const link of snapshot.links) {
			if (!link.collection || active) add(link.path, link.title, link.collection);
		}
		add(snapshot.path, snapshot.title || this.title, false);
		this.changed.fire();
	}

	async setSync(enabled: boolean, signal: AbortSignal, open: OpenChatBrowser): Promise<void> {
		if (!enabled) { this.disconnect(); return; }
		if (this.page || this.isDisposed) return;
		const { origin } = this.rules;
		const choice = await this.dialogs.prompt({
			custom: true,
			message: localize('chat.browser.allow', 'Sync {0} with a new Ash browser tab?', this.title),
			detail: localize('chat.browser.detail', 'Ash will read visible chats and projects at {0} and submit messages you send. Use the temporary tab to sign in. Close it or stop syncing to disconnect.', origin),
			buttons: [{ label: localize('chat.browser.start', 'Allow sync'), run: () => true }],
			cancelButton: localize('chat.browser.cancel', 'Cancel'),
		});
		if (!choice.result || this.isDisposed) return;
		await this.authorize(signal);
		await open(async target => {
			signal.throwIfAborted();
			if (this.isDisposed || this.page) throw canceled();
			const input = await this.browsers.createBrowserView({
				initialUrl: origin + '/', owner: { type: 'user' }, session: { scope: BrowserViewStorageScope.Ephemeral },
			}, undefined, { target });
			try {
				const view = await input.resolve();
				if (signal.aborted || this.isDisposed) throw canceled();
				const binding = this.scope;
				const listeners = new DisposableStore();
				this.page = { view, binding, listeners, lifetime: new AbortController() };
				listeners.add(view.onDidClose(() => this.disconnect(false)));
				listeners.add(view.onWillDispose(() => this.disconnect()));
				listeners.add(view.onDidEvent(event => {
					if (this.page?.view !== view) return;
					if (event.type === 'renderProcessGone') { this.disconnect(); return; }
					if (event.type !== 'pageUpdate' || event.data.binding !== binding) return;
					const update = event.data;
					if (update.type === 'snapshot') this.accept(update.snapshot);
					else if (update.type === 'inactive' && this.snapshot) this.disconnect();
					else if (update.type === 'failed' && this.writing === update.request) {
						this.failed = update.request;
						this.changed.fire();
					}
				}));
				await this.views.controlPage(view.id, { type: 'watch', binding, rules: this.rules });
			} catch (error) {
				this.disconnect(false);
				await this.views.destroyBrowserView(input.id).catch(() => { });
				throw error;
			}
		});
	}

	private disconnect(close = true): void {
		const page = this.page;
		if (!page) return;
		this.page = undefined;
		page.listeners.dispose();
		page.lifetime.abort();
		this.scope = generateUuid();
		this.snapshot = undefined;
		this.projects.clear();
		this.chats.clear();
		this.writing = undefined;
		this.failed = undefined;
		if (close) void this.views.destroyBrowserView(page.view.id).catch(() => { });
		this.changed.fire();
	}

	private async wait<T>(signal: AbortSignal, check: () => T | undefined): Promise<T> {
		const result = promiseWithResolvers<T>();
		const update = () => {
			try {
				const value = check();
				if (value !== undefined) result.resolve(value);
			} catch (error) { result.reject(error); }
		};
		using subscription = this.changed.event(update);
		update();
		// Keep the event listener alive until a later document update or cancellation.
		return await raceCancellationError(result.promise, signal);
	}

	private async select(page: Page, path: string, signal: AbortSignal, goal: 'read' | 'send' | 'project'): Promise<BrowserPageSnapshot> {
		try {
			await this.authorize(signal);
		} catch (error) {
			if (!signal.aborted && this.page === page) this.disconnect();
			throw error;
		}
		signal.throwIfAborted();
		if (!this.snapshot || this.page !== page) throw canceled();
		if (this.snapshot.path !== path) {
			if (this.snapshot.busy || this.snapshot.draft) throw invalid();
			await page.view.loadURL(this.rules.origin + path);
		}
		return this.wait(AbortSignal.any([signal, AbortSignal.timeout(25000)]), () => {
			const snapshot = this.snapshot;
			if (snapshot?.path === path && (goal === 'project' || (goal === 'read' ? snapshot.messages.length : snapshot.ready))) return snapshot;
			return undefined;
		});
	}

	async openProject(id: string, signal: AbortSignal): Promise<void> {
		const path = this.projects.get(id)?.path;
		const page = this.page;
		if (!page || !path || this.writing) throw invalid();
		await this.select(page, path, AbortSignal.any([signal, page.lifetime.signal]), 'project');
	}

	async read(id: string, signal: AbortSignal) {
		const path = this.chats.get(id)?.path;
		const page = this.page;
		if (!page || !path || this.writing && path !== this.snapshot?.path) throw invalid();
		return (await this.select(page, path, AbortSignal.any([signal, page.lifetime.signal]), 'read')).messages;
	}

	async respond(request: ChatSessionRequest, append: (value: string, replace: boolean) => void, caller: AbortSignal): Promise<string> {
		const page = this.page;
		const path = request.sessionId ? this.chats.get(request.sessionId)?.path : request.projectId ? this.projects.get(request.projectId)?.path : '/';
		if (!page || !path || this.writing) throw invalid();
		const signal = AbortSignal.any([caller, page.lifetime.signal, AbortSignal.timeout(600000)]);
		const id = this.writing = generateUuid();
		let submitted = false;
		let settle: ReturnType<typeof setTimeout> | undefined;
		try {
			const before = await this.select(page, path, signal, 'send');
			if (before.busy || before.draft) throw invalid();
			const outgoing = text(request.text, 131072);
			const result = promiseWithResolvers<string>();
			let session = request.sessionId;
			let lastText: string | undefined;
			const update = () => {
				const snapshot = this.snapshot;
				if (!snapshot || signal.aborted || this.writing !== id) return;
				clearTimeout(settle);
				if (this.failed === id) { result.reject(invalid()); return; }
				const active = this.config.chat(snapshot.path)?.session;
				if (!active && !session && snapshot.path === path) return;
				if (!active || session && active !== session) { result.reject(invalid()); return; }
				const messages = snapshot.messages;
				const user = [...messages].reverse().find(message => message.role === 'user');
				if (!user || before.messages.some(message => message.id === user.id)) return;
				if (user.text !== outgoing.trim()) { result.reject(invalid()); return; }
				session = active;
				const answer = messages.at(-1);
				if (answer?.role !== 'assistant') return;
				if (answer.text !== lastText) {
					lastText = answer.text;
					append(answer.text, true);
				}
				if (!snapshot.busy) settle = setTimeout(() => result.resolve(active), 450);
			};
			using subscription = this.changed.event(update);
			signal.throwIfAborted();
			await this.views.controlPage(page.view.id, { type: 'submit', binding: page.binding, request: id, path, text: outgoing });
			submitted = true;
			return await raceCancellationError(result.promise, signal);
		} catch (error) {
			if (submitted && signal.aborted && this.page === page) {
				void this.views.controlPage(page.view.id, { type: 'cancel', binding: page.binding, request: id }).catch(() => { });
			}
			throw error;
		} finally {
			clearTimeout(settle);
			if (this.writing === id) this.writing = undefined;
			if (this.failed === id) this.failed = undefined;
		}
	}

	override dispose(): void {
		this.disconnect();
		super.dispose();
	}
}
