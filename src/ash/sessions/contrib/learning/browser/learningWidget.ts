import { h } from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILearningService, type LearningAction, type LearningPage, type LearningSpace, type LearningSummary, type LearningView } from '../../../../platform/learning/common/learningService.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import type { ILibrarySectionHost, ILibrarySectionWidget } from '../../library/browser/library.js';
import { LibraryItem } from '../../library/browser/libraryWidgets.js';
import { block, heading, LearningControls, note, sameSpace, spaceLabel, stateLabel } from './learningControls.js';
import { LearningDetail, LearningEditor } from './learningPage.js';
import { loadDraftChoices, type LearningDraft } from './learningSources.js';
import { hasActiveLearning, queueLabel, renderLearningSettings } from './learningSettings.js';
import './media/learning.css';

type Screen = 'library' | 'settings' | 'editor';

export class LearningWidget extends Disposable implements ILibrarySectionWidget {
	static readonly id = 'knowledge';
	static get title(): string { return localize('learning.knowledge', 'Knowledge'); }

	private readonly rendered = this._register(new DisposableStore());
	private readonly search: InputBox;
	private readonly tools: HTMLElement;
	private readonly status: HTMLElement;
	private readonly body: HTMLElement;
	private readonly reload = this._register(new RunOnceScheduler(() => void this.load(), 180));
	private screen: Screen = 'library';
	private space: LearningSpace = { mode: 'chat', project: null };
	private pageId?: string;
	private revision?: number;
	private offset = 0;
	private epoch = 0;
	private visible = false;
	private writing = false;
	private changed = false;
	private view?: LearningView;
	private editor?: LearningEditor;

	constructor(
		private readonly host: ILibrarySectionHost,
		@IInstantiationService private readonly services: IInstantiationService,
		@ILearningService private readonly learning: ILearningService,
		@IContextViewService private readonly context: IContextViewService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super();
		host.content.classList.add('ash-learning');
		this.tools = block(host.actions, 'tools');
		this.tools.classList.add('ash-catalog-tools');
		this.search = this._register(new InputBox(host.search, {
			presentation: 'search',
			ariaLabel: localize('learning.search', 'Search knowledge'),
			ariaControls: host.panelId,
		}));
		const state = host.getViewState<{
			query?: string; space?: LearningSpace; pageId?: string; revision?: number; offset?: number;
			edit?: ReturnType<LearningEditor['snapshot']> & { view: LearningView; };
		}>({});
		this.space = state.space ?? this.space;
		this.pageId = state.pageId;
		this.revision = state.revision;
		this.offset = state.offset ?? 0;
		this.search.value = state.query ?? '';
		this.search.element.classList.add('ash-learning-search');
		this.status = h(host.content.ownerDocument, 'div', { className: 'ash-learning-status', attributes: { role: 'status', 'aria-live': 'polite' } });
		host.content.append(this.status);
		this.body = block(host.content, 'body');
		if (state.edit) {
			this.view = state.edit.view;
			this.edit(this.view, state.edit.page, state.edit.draft, false);
			state.edit = undefined;
		}
		this._register(toDisposable(() => {
			state.space = this.space;
			state.query = this.search.value;
			state.pageId = this.pageId;
			state.revision = this.revision;
			state.offset = this.offset;
			if (this.view && this.editor?.dirty) state.edit = { view: this.view, ...this.editor.snapshot() };
		}));
		this._register(this.search.onDidChange(() => {
			if (this.screen !== 'library' || this.writing) return;
			this.pageId = undefined;
			this.revision = undefined;
			this.offset = 0;
			this.epoch++;
			this.reload.schedule();
		}));
		this._register(learning.onDidChange(() => {
			this.changed = true;
			if (!this.visible || this.writing) return;
			if (this.screen === 'editor') {
				this.status.textContent = localize('learning.newData', 'Knowledge changed. The current draft is preserved.');
			} else this.reload.schedule();
		}));
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		if (!visible) {
			this.epoch++;
			this.reload.cancel();
		} else if (this.screen !== 'editor' && !this.writing) {
			void this.load();
		}
	}

	focus(): void {
		if (this.editor) this.editor.focus();
		else if (this.pageId || this.screen === 'settings') this.focusTitle();
		else this.search.focus();
	}

	getAccessibilityHelp(): string {
		return localize('learning.help', 'Choose Chat or Code and a project. Search pages and skills, then press Enter to open an entry. Learning settings include the latest background activity.');
	}

	getAccessibleContent(): string {
		return [this.status.textContent, this.body.innerText].filter(Boolean).join('\n');
	}

	private focusTitle(): void {
		this.body.querySelector<HTMLElement>('.ash-learning-heading')?.focus();
	}

	openTarget(project: string): void {
		void this.openSpace({ mode: 'chat', project });
	}

	async openSpace(space: LearningSpace, page?: string): Promise<void> {
		if (this.writing || this.isDisposed) return;
		if (this.editor?.dirty) {
			this.status.textContent = localize('learning.saveFirst', 'Save or cancel this draft before opening another project.');
			this.editor.focus();
			return;
		}
		this.search.value = '';
		this.screen = 'library';
		this.offset = 0;
		this.space = space;
		this.pageId = page;
		this.revision = undefined;
		this.view = undefined;
		this.clear();
		await this.load(true);
	}

	private async load(focus = false): Promise<void> {
		if (!this.visible || this.isDisposed || this.screen === 'editor') return;
		this.reload.cancel();
		const epoch = ++this.epoch;
		this.changed = false;
		if (!this.view) this.status.textContent = localize('learning.loading', 'Loading knowledge…');
		this.body.setAttribute('aria-busy', 'true');
		try {
			const view = await this.learning.read(this.space, { query: this.search.value, page: this.pageId, revision: this.revision, offset: this.offset });
			if (this.isDisposed || epoch !== this.epoch) return;
			if (view.total <= this.offset && this.offset > 0) {
				this.offset = Math.max(0, this.offset - 50);
				return void this.load(focus);
			}
			this.view = view;
			this.status.textContent = '';
			this.render(view);
			if (focus) {
				this.host.viewport.scrollTop = 0;
				this.focusTitle();
			}
		} catch (error) {
			if (this.isDisposed || epoch !== this.epoch) return;
			this.status.textContent = String(error);
			this.view = undefined;
			this.clear();
			const ui = this.rendered.add(new LearningControls(this.context));
			ui.button(this.tools, localize('learning.back', 'All knowledge'), () => void this.openSpace({ mode: this.space.mode, project: null }));
			ui.button(this.tools, localize('learning.retry', 'Try again'), () => void this.load());
		} finally {
			if (epoch === this.epoch) this.body.removeAttribute('aria-busy');
		}
	}

	private show(id?: string, revision?: number): void {
		if (this.writing) return;
		this.screen = 'library';
		this.pageId = id;
		this.revision = revision;
		this.editor = undefined;
		void this.load(true);
	}

	private clear(): void {
		this.rendered.clear();
		this.body.replaceChildren();
		this.tools.replaceChildren();
		this.editor = undefined;
	}

	private async write(expected: number, action: LearningAction): Promise<void> {
		if (this.writing || !this.visible || this.isDisposed) return;
		this.writing = true;
		this.epoch++;
		this.reload.cancel();
		this.status.textContent = localize('learning.saving', 'Saving…');
		this.body.inert = this.tools.inert = true;
		try {
			const receipt = await this.learning.write(this.space, expected, action);
			if (this.isDisposed) return;
			if (this.screen !== 'settings') {
				this.screen = 'library';
				this.pageId = receipt.page ?? undefined;
				this.revision = undefined;
			}
			this.editor = undefined;
			await this.load();
		} catch (error) {
			if (!this.isDisposed) {
				if (this.screen === 'settings' && this.view) this.render(this.view);
				this.status.textContent = String(error);
			}
		} finally {
			this.writing = false;
			this.body.inert = this.tools.inert = false;
			if (!this.isDisposed && this.visible && this.screen !== 'editor') this.focusTitle();
			if (this.changed && this.screen !== 'editor') this.reload.schedule();
		}
	}

	private render(view: LearningView): void {
		const focused = this.host.content.ownerDocument.activeElement;
		const previous = focused && (this.body.contains(focused) || this.tools.contains(focused)) ? focused.getAttribute('aria-label') ?? focused.textContent : undefined;
		this.clear();
		this.search.element.hidden = this.screen !== 'library' || !!view.page;
		const ui = this.rendered.add(new LearningControls(this.context));
		if (this.screen === 'settings' || view.page) {
			ui.button(this.tools, localize('learning.back', 'All knowledge'), () => this.show(), 'quiet', Lxicon.chevronLeft);
			note(this.body, spaceLabel(this.space, view.projects), 'scope');
			if (this.screen === 'settings') {
				renderLearningSettings(this.body, ui, this.services, view, this.space, action => void this.write(view.policyRevision, action));
			} else if (view.page) {
				const page = view.page;
				this.rendered.add(this.services.createInstance(LearningDetail, this.body, ui, this.space, view, page, {
					show: (id: string, revision?: number) => this.show(id, revision),
					edit: () => this.edit(view, page),
					write: (action: LearningAction) => void this.write(action.type === 'restore' ? page.history[0].revision : page.summary.revision, action),
					error: (error: unknown) => this.status.textContent = String(error),
				}));
			}
		} else this.overview(view, ui);
		if (previous) {
			const buttons = [...this.host.content.querySelectorAll('button'), ...this.tools.querySelectorAll('button')];
			buttons.find(b => (b.getAttribute('aria-label') ?? b.textContent) === previous)?.focus({ preventScroll: true });
		}
	}

	private overview(view: LearningView, ui: LearningControls): void {
		ui.button(this.tools, localize('learning.settings', 'Learning settings'), () => {
			this.screen = 'settings';
			this.render(view);
			this.focusTitle();
		}, 'quiet', Lxicon.settings);
		ui.button(this.tools, localize('learning.new', 'New page'), () => this.edit(view), 'primary', Lxicon.add);
		const bar = block(this.body, 'bar');
		const filters = block(bar);
		ui.picker(filters, localize('learning.mode', 'Mode'), [
			{ label: localize('learning.chat', 'Chat'), value: 'chat' }, { label: localize('learning.code', 'Code'), value: 'code' },
		], this.space.mode, value => this.changeSpace({ project: null, mode: value === 'chat' ? 'chat' : 'code' }));
		ui.picker(filters, localize('learning.project', 'Project'), [
			{ label: localize('learning.personal', 'Personal'), value: '' }, ...view.projects.filter(p => p.mode === this.space.mode).map(p => ({ value: p.id, label: p.name })),
		], this.space.project ?? '', value => this.changeSpace({ ...this.space, project: value || null }));
		const quick = this.services.getOptional(IQuickInputService);
		if (quick) ui.button(filters, localize('learning.import', 'From source or template…'), () => void this.fromSource(view, quick), 'quiet');
		const enabled = hasActiveLearning(view);
		const info = block(bar);
		note(info, view.running ? localize('learning.running', 'Organizing…') : enabled ? queueLabel(view.queued) : view.policy.maintainMemory ? localize('learning.pausedMemory', 'Learning paused until memory access is enabled') : localize('learning.off', 'Automatic learning is off'));
		if (enabled || view.running) ui.button(info, view.running ? localize('learning.stop', 'Stop') : localize('learning.run', 'Organize now'),
			() => void this.write(view.policyRevision, { type: view.running ? 'cancel' : 'organize' })).enabled = view.running || view.callsToday < view.policy.dailyCalls;
		if (view.connected.length) {
			const section = block(this.body, 'group');
			heading(section, localize('learning.connected', 'Connected pages'));
			for (const link of view.connected) {
				const row = block(section);
				ui.button(row, link.title, () => void this.openSpace(link.space, link.page), 'quiet', Lxicon.book);
				note(row, spaceLabel(link.space, view.projects));
				if (link.paused) note(row, localize('learning.paused', 'Paused pending correction'));
			}
		}
		if (view.pages.length === 0 && view.connected.length === 0) {
			const empty = block(this.body, 'empty');
			heading(empty, this.search.value ? localize('learning.noResults', 'No matches') : localize('learning.empty', 'Keep what matters across conversations'));
			note(empty, this.search.value ? localize('learning.trySearch', 'Try another phrase or project.') : localize('learning.intro', 'Create a page for decisions, brand guidelines or references. Enable learning to turn future work into pages and reviewed skills.'));
			return;
		}
		const groups: [string, LearningSummary[]][] = [
			[localize('learning.review', 'For review'), []], [localize('learning.pages', 'Pages'), []],
			[localize('learning.skills', 'Skills'), []], [localize('learning.archived', 'Archived'), []],
		];
		for (const item of view.pages) {
			const group = item.status === 'archived' ? 3 : item.pending || item.status === 'suggested' || item.status === 'exploring' ? 0 : item.kind === 'skill' ? 2 : 1;
			groups[group][1].push(item);
		}
		for (const [title, entries] of groups) {
			if (!entries.length) continue;
			const section = block(this.body, 'group');
			heading(section, title);
			const list = this.host.createItems('list');
			section.append(list);
			for (const entry of entries) {
				const detail = [entry.collection, stateLabel(entry), new Date(entry.updatedAt).toLocaleDateString()].filter(Boolean).join(' · ');
				this.rendered.add(this.services.createInstance(LibraryItem, list, {
					title: entry.title, detail, icon: entry.kind === 'skill' ? Lxicon.sparkle : Lxicon.book,
					onOpen: () => this.show(entry.id),
				}));
			}
		}
		if (view.total > 50) {
			const pager = block(this.body);
			const page = (delta: number) => { this.offset += delta; void this.load(true); };
			ui.button(pager, localize('learning.prev', 'Previous'), () => page(-50)).enabled = this.offset > 0;
			note(pager, localize('learning.count', '{0}–{1} of {2}', this.offset + 1, this.offset + view.pages.length, view.total));
			ui.button(pager, localize('learning.next', 'Next'), () => page(50)).enabled = this.offset + view.pages.length < view.total;
		}
	}

	private changeSpace(next: LearningSpace): void {
		if (this.writing || sameSpace(next, this.space)) return;
		void this.openSpace(next);
	}

	private async fromSource(view: LearningView, quick: IQuickInputService): Promise<void> {
		const epoch = this.epoch;
		try {
			const selected = await quick.pick(loadDraftChoices(this.services, this.space), {
				title: localize('learning.importTitle', 'Create a knowledge page'),
				placeHolder: localize('learning.importHint', 'Choose saved text, project text or a template'), sortByLabel: false,
			});
			if (selected && !this.isDisposed && epoch === this.epoch) this.edit(view, undefined, selected);
		} catch (error) {
			if (epoch === this.epoch && !this.isDisposed) this.status.textContent = String(error);
		}
	}

	private edit(view: LearningView, page?: LearningPage, draft?: LearningDraft, focus = true): void {
		this.epoch++;
		this.reload.cancel();
		this.clear();
		this.screen = 'editor';
		this.search.element.hidden = true;
		const ui = this.rendered.add(new LearningControls(this.context));
		note(this.body, spaceLabel(this.space, view.projects), 'scope');
		const editor = this.editor = this.rendered.add(new LearningEditor(this.body, ui, page, view.pages, action => void this.write(page?.summary.revision ?? 0, action), draft));
		ui.button(this.tools, localize('learning.cancel', 'Cancel'), async () => {
			if (editor.dirty && !(await this.dialogs.confirm({
				message: localize('learning.discard', 'Discard unsaved changes?'), primaryButton: localize('learning.discardAction', 'Discard'), destructive: true,
			})).confirmed) return;
			if (this.editor === editor) this.show(page?.summary.id);
		});
		if (focus) editor.focus();
	}
}
