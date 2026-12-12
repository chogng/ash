import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { IGitHubService } from '../../../../platform/github/common/githubService.js';
import { defaultButtonStyles, defaultCheckboxStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';

/** A pull draft belongs to one repository. Only submitting the dialog changes the saved filter. */
export class SymphonyLabelPicker extends Disposable {
	private readonly request = this._register(new MutableDisposable<DisposableStore>());
	private readonly schedule = this._register(new RunOnceScheduler(() => void this.fetch(), 350));
	private readonly rows = this._register(new DisposableStore());
	private readonly selected = new Set<string>();
	private readonly missing = new Set<string>();
	private readonly container: HTMLElement;
	private readonly status: HTMLElement;
	private readonly list: HTMLElement;
	private readonly refresh: Button;
	private readonly all: Checkbox;
	private readonly search: InputBox;
	private readonly more: Button;
	private repository: string | undefined;
	private names: readonly string[] = [];
	private limit = 100;

	constructor(
		form: HTMLElement,
		private readonly github: Pick<IGitHubService, 'listLabels'>,
		private readonly automatic: boolean,
		private readonly initial: readonly string[] | undefined,
		private readonly changed: () => void,
	) {
		super();
		const document = form.ownerDocument;
		const title = localize('symphony.repositoryLabels', 'Repository labels');
		this.container = h(document, 'div', { className: 'ash-symphony-field ash-symphony-label-picker', attributes: { role: 'group', 'aria-label': title } });
		const header = h(document, 'div', { className: 'ash-symphony-field-header' }, h(document, 'span', {}, title));
		this.refresh = this._register(new Button(header, {
			...defaultButtonStyles, presentation: 'secondary', label: localize('symphony.fetchLabels', 'Fetch labels'),
			onClick: () => this.fetch(),
		}));
		this.status = h(document, 'p', { className: 'ash-symphony-muted', attributes: { role: 'status' } });
		this.container.append(header, this.status);
		this.all = this._register(new Checkbox(this.container, {
			...defaultCheckboxStyles, label: localize('symphony.pullAll', 'All open issues'),
			onChange: checked => {
				if (checked) this.selected.clear();
				this.render();
				this.changed();
			},
		}));
		const searchLabel = localize('symphony.searchLabels', 'Search labels');
		this.search = this._register(new InputBox(this.container, {
			inputBoxStyles: defaultInputBoxStyles, type: 'search', presentation: 'search', leadingIcon: Lxicon.search,
			ariaLabel: searchLabel, placeholder: searchLabel,
		}));
		this._register(this.search.onDidChange(() => {
			this.limit = 100;
			this.render();
			this.list.scrollTop = 0;
		}));
		this._register(addDisposableListener(this.search.inputElement, 'keydown', event => {
			if (event.key === 'Enter') event.preventDefault();
		}));
		this.list = h(document, 'div', { className: 'ash-symphony-label-list' });
		this.container.append(this.list);
		this.more = this._register(new Button(this.container, {
			...defaultButtonStyles, presentation: 'secondary', label: localize('symphony.moreLabels', 'Show more labels'),
			onClick: () => {
				const next = this.limit;
				this.limit += 100;
				this.render(next);
			},
		}));
		this.container.hidden = true;
		form.append(this.container);
	}

	get value(): readonly string[] { return [...this.selected]; }
	get valid(): boolean {
		return !!this.repository && !this.schedule.isScheduled() && !this.request.value
			&& ![...this.missing].some(name => this.selected.has(name))
			&& (this.all.checked || (this.selected.size > 0 && this.selected.size <= 32));
	}
	get dirty(): boolean {
		return this.all.checked !== (this.initial?.length === 0) || this.selected.size !== (this.initial?.length ?? 0)
			|| !!this.initial?.some(name => !this.selected.has(name));
	}

	setBusy(busy: boolean): void { this.container.inert = busy; }

	setRepository(repository: string | undefined): void {
		if (repository === this.repository) return;
		this.schedule.cancel();
		this.request.clear();
		this.repository = repository;
		this.container.hidden = !repository;
		this.selected.clear();
		this.missing.clear();
		for (const name of this.initial ?? []) this.selected.add(name);
		this.names = this.value;
		this.all.checked = this.initial?.length === 0;
		this.search.value = '';
		this.limit = 100;
		this.render();
		this.refresh.enabled = true;
		if (repository && this.automatic) {
			this.status.textContent = localize('symphony.fetchingLabels', 'Fetching labels…');
			this.schedule.schedule(this.initial ? 0 : this.schedule.delay);
		} else {
			this.status.textContent = this.selected.size
				? localize('symphony.savedLabels', 'Only saved labels are shown. Fetch labels to see the full list.')
				: localize('symphony.manualLabels', 'Fetch labels to choose which issues to pull.');
		}
	}

	private async fetch(): Promise<void> {
		if (!this.repository || this.request.value) return;
		this.schedule.cancel();
		const [owner, name] = this.repository.split('/');
		const request = this.request.value = new DisposableStore();
		this.refresh.enabled = false;
		this.status.textContent = localize('symphony.fetchingLabels', 'Fetching labels…');
		this.changed();
		try {
			const labels = await this.github.listLabels({ host: 'github.com', owner, name }, cancelOnDispose(request));
			if (request.isDisposed) return;
			// Silently dropping a deleted label would broaden the filter for automatic dispatch.
			const catalog = new Set(labels.map(label => label.name));
			this.missing.clear();
			for (const name of this.selected) if (!catalog.has(name)) this.missing.add(name);
			this.names = [...new Set([...this.selected, ...catalog])];
			this.status.textContent = labels.length
				? localize('symphony.labelMatch', 'Issues must have all selected labels. Select up to 32.')
				: localize('symphony.noLabels', 'This repository has no labels.');
			this.render();
		} catch {
			if (request.isDisposed) return;
			this.status.textContent = localize('symphony.labelsFailed', 'Could not fetch labels. Check repository access and try again.');
		} finally {
			if (!request.isDisposed) {
				this.request.clear();
				this.refresh.enabled = true;
				this.changed();
			}
		}
	}

	private render(focusIndex?: number): void {
		this.rows.clear();
		this.search.element.hidden = this.names.length <= 8 && !this.search.value;
		const query = this.search.value.trim().toLocaleLowerCase();
		const matches = query ? this.names.filter(name => name.toLocaleLowerCase().includes(query)) : this.names;
		this.more.element.hidden = matches.length <= this.limit;
		this.list.replaceChildren();
		if (!matches.length && query) this.list.textContent = localize('symphony.noMatchingLabels', 'No matching labels.');
		const boxes = new Map<string, Checkbox>();
		const updateLimit = () => {
			for (const [name, box] of boxes) box.enabled = this.selected.has(name) || (this.selected.size < 32 && !this.missing.has(name));
		};
		for (const name of matches.slice(0, this.limit)) {
			boxes.set(name, this.rows.add(new Checkbox(this.list, {
				...defaultCheckboxStyles, checked: this.selected.has(name),
				label: this.missing.has(name) ? localize('symphony.missingLabel', '{0} (unavailable, uncheck to remove)', name) : name,
				onChange: checked => {
					this.all.checked = false;
					if (checked) this.selected.add(name);
					else this.selected.delete(name);
					updateLimit();
					this.changed();
				},
			})));
		}
		updateLimit();
		if (focusIndex !== undefined) boxes.get(matches[focusIndex])?.focus();
	}
}
