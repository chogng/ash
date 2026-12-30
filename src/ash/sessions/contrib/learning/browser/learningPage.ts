import { h } from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ISessionProviderScopeService } from '../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { ILearningService, type LearningAction, type LearningContent, type LearningPage, type LearningSpace, type LearningSummary, type LearningView } from '../../../../platform/learning/common/learningService.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IAssetLibraryService } from '../../assets/browser/assetLibraryService.js';
import { openLibraryAsset } from '../../assets/browser/assetEditor.js';
import type { LearningDraft } from './learningSources.js';
import { block, heading, LearningControls, note, outcomesLabel, sameSpace, spaceLabel, stateLabel } from './learningControls.js';

interface PageActions {
	show(id: string, revision?: number): void;
	edit(): void;
	write(action: LearningAction): void;
	error(error: unknown): void;
}

export class LearningDetail extends Disposable {
	constructor(
		parent: HTMLElement, private readonly ui: LearningControls, space: LearningSpace, view: LearningView,
		private readonly page: LearningPage, private readonly actions: PageActions,
		@IInstantiationService private readonly services: IInstantiationService,
		@IDialogService private readonly dialogs: IDialogService,
		@IChatSessionNavigationService private readonly navigation: IChatSessionNavigationService,
	) {
		super();
		const { summary, content, suggestion, history } = page;
		const { id, title, collection, revision, kind, status } = summary;
		const historical = revision !== history[0]?.revision;
		const document = block(parent, 'document');
		heading(document, title);
		const author = summary.owner === 'user' ? localize('learning.protected', 'Protected from automatic edits') : localize('learning.byAsh', 'Organized by Ash');
		note(document, [collection, stateLabel(summary), author, new Date(summary.updatedAt).toLocaleString()].filter(Boolean).join(' · '));
		const bar = block(document);
		if (history.length > 1) {
			ui.picker(bar, localize('learning.history', 'Version history'), history.map(item => ({
				value: String(item.revision), label: localize('learning.version', 'Version {0}', item.revision), description: new Date(item.updatedAt).toLocaleString(),
			})), String(revision), value => actions.show(id, Number(value)));
		}
		if (historical) {
			ui.button(bar, localize('learning.latest', 'Show latest'), () => actions.show(id));
			ui.button(bar, localize('learning.restore', 'Restore version'), () => actions.write({ type: 'restore', id, revision }), 'primary');
		} else {
			if (kind === 'page' && status !== 'archived') ui.button(bar, localize('learning.edit', 'Edit page'), actions.edit);
			if (status !== 'archived') {
				for (const vote of ['up', 'down'] as const) {
					const up = vote === 'up';
					const button = ui.button(bar, up ? localize('learning.useful', 'Useful') : localize('learning.incorrect', 'Needs correction'),
						() => actions.write({ type: 'rate', id, vote }), 'quiet', up ? Lxicon.thumbsup : Lxicon.thumbsdown);
					button.element.setAttribute('aria-pressed', String(page.vote === vote));
					button.enabled = page.vote !== vote;
				}
			}
		}
		if (suggestion) {
			const compare = block(document, 'compare');
			for (const [label, version] of [[localize('learning.existing', 'Current version'), content], [localize('learning.proposed', 'Proposed version'), suggestion]] as const) {
				const column = block(compare, 'version');
				heading(column, label);
				this.showText(column, version);
			}
		} else this.showText(document, content);
		const candidate = suggestion ?? content;
		this.evaluation(document, candidate);
		if (!historical && (suggestion || status === 'suggested' || status === 'exploring' || status === 'archived')) {
			const review = block(document);
			const label = status === 'archived' ? localize('learning.unarchive', 'Restore') : kind === 'skill'
				? localize('learning.enable', 'Approve and enable') : localize('learning.approve', 'Approve page');
			const accept = ui.button(review, label, () => actions.write({ type: 'accept', id, pending: !!suggestion }), 'primary');
			accept.enabled = kind === 'page' || !!candidate.evaluation?.passed;
			if (status !== 'archived') ui.button(review, localize('learning.dismiss', 'Dismiss'), () => actions.write({ type: 'dismiss', id }));
		}
		const usage = page.impact;
		if (usage.exposures > 0) {
			const feedback = block(document, 'section');
			heading(feedback, localize('learning.revisionImpact', 'Use of this version'));
			note(feedback, localize('learning.revisionUse', '{0} loaded · {1} cited · {2} applied', usage.exposures, usage.citations, usage.applied));
			note(feedback, outcomesLabel(usage));
			note(feedback, localize('learning.localUse', 'These estimates cover this scope only. Unclear results leave ranking unchanged.'));
		}
		this.sources(document, candidate, view.pages);
		if (!historical && kind === 'page' && status === 'current') this.connections(document, space, view);
		if (!historical) {
			const manage = block(document, 'manage');
			if (status === 'current' || status === 'enabled') {
				ui.button(manage, kind === 'skill' ? localize('learning.disable', 'Disable and archive') : localize('learning.archive', 'Archive'), () => actions.write({ type: 'archive', id }));
			}
			ui.button(manage, localize('learning.delete', 'Delete'), async () => {
				const confirm = await this.dialogs.confirm({
					message: localize('learning.deleteTitle', 'Delete “{0}”?', title),
					detail: localize('learning.deleteDetail', 'All versions and project connections will be removed. Original conversations are kept.'),
					primaryButton: localize('learning.delete', 'Delete'), destructive: true,
				});
				if (confirm.confirmed && !this.isDisposed) actions.write({ type: 'remove', id });
			}, 'danger');
		}
	}

	private showText(parent: HTMLElement, content: LearningContent): void {
		if (content.reason) note(parent, content.reason);
		if (content.description) note(parent, content.description, 'label');
		// The body can contain unreviewed references and instructions. Render it as inert text.
		note(parent, content.body, 'text');
	}

	private evaluation(parent: HTMLElement, content: LearningContent): void {
		if (!content.evaluation) return;
		const { model, passed, checks } = content.evaluation;
		const section = block(parent, 'section');
		heading(section, passed ? localize('learning.passed', 'Evaluation passed') : localize('learning.failed', 'Evaluation did not pass'));
		note(section, localize('learning.evaluation', 'Simulated tasks with {0}. Tools were disabled.', model));
		const score = (ok: boolean) => ok ? localize('learning.pass', 'Pass') : localize('learning.fail', 'Fail');
		for (const check of checks) {
			const row = block(section, 'check');
			note(row, check.request, 'label');
			note(row, check.criterion);
			const trigger = check.shouldTrigger ? localize('learning.trigger', 'Should trigger') : localize('learning.exclude', 'Should stay inactive');
			const triggerScore = score(check.shouldTrigger === check.triggered);
			note(row, check.previous === null
				? localize('learning.firstScores', '{0} · {1}   /   No skill · {2}   /   Candidate · {3}', trigger, triggerScore, score(check.baseline), score(check.candidate))
				: localize('learning.scores', '{0} · {1}   /   No skill · {2}   /   Previous · {3}   /   Candidate · {4}', trigger, triggerScore, score(check.baseline), score(check.previous), score(check.candidate)));
			note(row, check.reason);
		}
	}

	private sources(parent: HTMLElement, content: LearningContent, pages: readonly LearningSummary[]): void {
		if (!content.origin && content.sources.length + content.links.length === 0) return;
		const section = block(parent, 'section');
		heading(section, localize('learning.sources', 'Sources and related pages'));
		const list = block(section);
		const origin = content.origin;
		if (origin) {
			const title = localize('learning.copiedFrom', 'Copied from {0}', origin.title);
			if (origin.kind === 'asset') this.ui.button(list, title, async () => {
				try {
					const asset = await this.services.get(IAssetLibraryService).getAsset(origin.id);
					if (this.isDisposed) return;
					if (asset?.kind !== 'text') throw new Error(localize('learning.sourceGone', 'The original text is unavailable.'));
					await openLibraryAsset(this.services, asset, []);
				} catch (error) {
					if (!this.isDisposed) this.actions.error(error);
				}
			});
			else note(list, title);
		}
		const scopes = this.services.getOptional(ISessionProviderScopeService);
		const learning = this.services.get(ILearningService);
		const provider = scopes?.getScopes().find(scope => scope.services.host.learning === learning);
		const sessions = this.navigation.getConversations();
		for (const [index, source] of content.sources.entries()) {
			const conversation = sessions.find(s => (!scopes || s.providerId === provider?.providerId) && s.sessionId === source.session && s.threadId === source.thread);
			const title = conversation?.title || localize('learning.conversation', 'Conversation {0}', index + 1);
			this.ui.button(list, title, async () => {
				try {
					provider?.assertCurrent();
					await this.navigation.openConversation(source.session, source.thread, provider?.providerId ?? conversation?.providerId);
				} catch (error) {
					if (!this.isDisposed) this.actions.error(error);
				}
			}).enabled = !scopes || !!provider;
		}
		for (const [index, id] of content.links.entries()) {
			const title = pages.find(p => p.id === id)?.title ?? localize('learning.link', 'Related page {0}', index + 1);
			this.ui.button(list, title, () => this.actions.show(id), 'quiet', Lxicon.book);
		}
	}

	private connections(parent: HTMLElement, space: LearningSpace, view: LearningView): void {
		const section = block(parent, 'section');
		heading(section, localize('learning.connections', 'Use in other projects'));
		note(section, localize('learning.shareInfo', 'Connected projects can retrieve this page and future versions when recall is on. Source conversations stay in the original project.'));
		const id = this.page.summary.id;
		const targets = [...(['chat', 'code'] as const).map(mode => ({ mode, project: null })), ...view.projects.map(p => ({ mode: p.mode, project: p.id }))]
			.filter(target => !sameSpace(target, space) && !this.page.sharedWith.some(dest => sameSpace(dest, target)));
		for (const destination of this.page.sharedWith) {
			const row = block(section);
			note(row, spaceLabel(destination, view.projects), 'label');
			this.ui.button(row, localize('learning.disconnect', 'Disconnect'), () => this.actions.write({ type: 'connect', id, destination, connected: false }));
		}
		if (!targets.length) return;
		const row = block(section);
		const picker = this.ui.picker(row, localize('learning.destination', 'Destination'),
			targets.map((target, i) => ({ value: String(i), label: spaceLabel(target, view.projects) })), '0', () => undefined);
		this.ui.button(row, localize('learning.connect', 'Connect'), async () => {
			const destination = targets[Number(picker.value)];
			const result = await this.dialogs.confirm({
				message: localize('learning.confirmShare', 'Allow {0} to use “{1}”?', spaceLabel(destination, view.projects), this.page.summary.title),
				primaryButton: localize('learning.connect', 'Connect'),
			});
			if (result.confirmed && !this.isDisposed) this.actions.write({ type: 'connect', id, destination, connected: true });
		});
	}
}

export class LearningEditor extends Disposable {
	private readonly title: InputBox;
	private readonly collection: InputBox;
	private readonly body: InputBox<true>;
	private readonly links: Set<string>;

	constructor(
		parent: HTMLElement, ui: LearningControls, private readonly page: LearningPage | undefined,
		pages: readonly LearningSummary[], write: (action: LearningAction) => void, private readonly draft?: LearningDraft & { readonly links?: readonly string[]; },
	) {
		super();
		const form = block(parent, 'document');
		heading(form, page ? localize('learning.edit', 'Edit page') : localize('learning.new', 'New page'));
		if (draft?.origin) note(form, localize('learning.copied', 'This page keeps a copy of the text. Later changes to the source will not affect it.'));
		const field = <T extends InputBox | InputBox<true>>(label: string, create: (wrapper: HTMLElement, ariaLabel: string) => T) => {
			const wrapper = block(form, 'field');
			const caption = h(form.ownerDocument, 'label', {}, label);
			wrapper.append(caption);
			const input = this._register(create(wrapper, label));
			caption.htmlFor = input.inputElement.id = generateUuid();
			return input;
		};
		const singleLine = (wrapper: HTMLElement, ariaLabel: string) => new InputBox(wrapper, {
			inputBoxStyles: defaultInputBoxStyles, ariaLabel, presentation: 'field',
		});
		this.title = field(localize('learning.title', 'Title'), singleLine);
		this.title.value = draft?.label ?? page?.summary.title ?? '';
		this.collection = field(localize('learning.collection', 'Collection'), singleLine);
		this.collection.value = draft?.collection ?? page?.summary.collection ?? '';
		this.body = field(localize('learning.content', 'Page content'), (wrapper, ariaLabel) => new InputBox(wrapper, {
			inputBoxStyles: defaultInputBoxStyles, ariaLabel, presentation: 'form', flexibleHeight: true, multiline: { sizing: 'auto', variant: 'instructions' },
		}));
		this.body.value = draft?.body ?? page?.content.body ?? '';
		this.links = new Set(draft?.links ?? page?.content.links);
		const related = pages.filter(p => p.kind === 'page' && p.id !== page?.summary.id && p.status !== 'archived');
		if (related.length || this.links.size) {
			const links = block(form, 'field');
			note(links, localize('learning.related', 'Related pages'), 'label');
			const selected = block(links);
			const options = [{ value: '', label: localize('learning.choose', 'Choose a page') }, ...related.map(p => ({ value: p.id, label: p.title }))];
			const add = ui.picker(links, localize('learning.related', 'Related pages'), options, '', value => {
				if (!value || this.links.has(value)) return;
				this.links.add(value);
				renderLink(value);
				add.value = '';
			});
			const renderLink = (id: string) => {
				const name = pages.find(p => p.id === id)?.title ?? id;
				const button = ui.button(selected, name, () => {
					this.links.delete(id);
					button.element.remove();
					add.focus();
				}, 'secondary', Lxicon.close);
				button.element.setAttribute('aria-label', localize('learning.unlink', 'Remove link to {0}', name));
			};
			for (const id of this.links) renderLink(id);
		}
		note(form, localize('learning.protection', 'Ash asks for approval before changing an edited page.'));
		const save = ui.button(block(form), localize('learning.save', 'Save page'), () => write({
			type: 'save', origin: draft?.origin ?? null, id: page?.summary.id ?? null, title: this.title.value, collection: this.collection.value,
			body: this.body.value, links: [...this.links],
		}), 'primary');
		const limit = note(form, '');
		const bytes = new TextEncoder();
		const validate = () => {
			const long = bytes.encode(this.title.value).length > 256 || bytes.encode(this.body.value).length > 65536 || bytes.encode(this.collection.value).length > 160;
			limit.textContent = long ? localize('learning.tooLong', 'Shorten the text to fit. Limits in UTF-8 bytes are 256 for the title, 160 for the collection and 65,536 for the page.') : '';
			limit.hidden = !long;
			save.enabled = !!this.title.value.trim() && !!this.body.value.trim() && !long;
		};
		for (const input of [this.title, this.collection, this.body]) this._register(input.onDidChange(validate));
		validate();
	}

	snapshot() {
		return {
			page: this.page,
			draft: {
				label: this.title.value, collection: this.collection.value, body: this.body.value,
				links: [...this.links], origin: this.draft?.origin ?? null,
			},
		};
	}

	get dirty(): boolean {
		return this.title.value !== (this.page?.summary.title ?? '') || this.collection.value !== (this.page?.summary.collection ?? '') ||
			this.body.value !== (this.page?.content.body ?? '') || JSON.stringify([...this.links]) !== JSON.stringify(this.page?.content.links ?? []);
	}

	focus(): void { this.title.focus(); }
}
