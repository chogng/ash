import { localize } from '../../../../nls.js';
import type { ResourceCommentThread } from '../../../../platform/comments/common/comments.js';
import { toCsv } from '../../../common/delimitedText.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { automaticLayout, hasDataTarget, withoutSourceItems, type DataContent, dataDestinations, validDataLink } from './dataDocument.js';
import { executeQuery, profile, type DataFilter, type DataProfile, type DataQuery, type DataWidget, type QueryResult } from './dataQuery.js';
import type { DataSet, DataSource, SourceInput } from './dataSources.js';

interface CardLinkChange { readonly id: string; readonly before?: string; readonly after?: string; }

export class DataModel {
	private readonly linkUndo: CardLinkChange[] = [];
	private readonly linkRedo: CardLinkChange[] = [];
	public readonly kind = 'data' as const;
	private readonly titleValue;
	private readonly versionValue = observableValue(this, 0);
	public readonly version: IObservable<number> = this.versionValue;
	public readonly title: IObservable<string | undefined>;
	public selectedWidgetId: string | undefined;
	private readonly profiles = new Map<string, DataProfile>();
	private readonly results = new Map<DataQuery, QueryResult>();

	constructor(
		public readonly id: string, private document: DataContent, public revision: string | undefined,
		private readonly onChange: (draft: DataModel) => void, title?: string, public readonly createdAt?: number,
	) {
		this.titleValue = observableValue(this, title);
		this.title = this.titleValue;
	}

	public exportText(): string { return toCsv(this.rows); }
	public serializeContent() { return { data: this.content }; }
	public get isBlank(): boolean {
		return !Object.keys(this.content.comments ?? {}).length && this.datasets.length === 1 && !this.current.source && !this.dashboard.controls.length
			&& !this.dashboard.widgets.length && !this.content.queries.length
			&& this.rows.length === 1 && this.columnCount === 1 && this.rows[0][0] === '';
	}

	public get content(): DataContent { return this.document; }
	public get datasets(): readonly DataSet[] { return this.document.sources; }
	public get current(): DataSet { return this.datasets.find(item => item.id === this.document.activeSourceId)!; }
	public get dashboard() { return this.document.dashboard; }
	public get rows(): readonly (readonly string[])[] { return this.current.rows; }
	public get columnCount(): number { return this.current.rows[0].length; }
	public get analysis(): DataProfile { return this.profileFor(this.document.activeSourceId); }

	public profileFor(sourceId: string): DataProfile {
		let value = this.profiles.get(sourceId);
		if (!value) {
			const source = this.datasets.find(item => item.id === sourceId)!;
			const filters = this.dashboard.controls.find(item => item.sourceId === sourceId)?.filters ?? [];
			value = profile(source.rows, source.header, filters);
			this.profiles.set(sourceId, value);
		}
		return value;
	}

	public queryFor(widget: DataWidget): DataQuery | undefined {
		return this.document.queries.find(item => item.id === widget.queryId);
	}

	public result(query: DataQuery): QueryResult {
		let value = this.results.get(query);
		if (!value) {
			value = executeQuery(this.profileFor(query.sourceId), query);
			this.results.set(query, value);
		}
		return value;
	}

	public setComment(id: string, thread: ResourceCommentThread | undefined): void {
		if (!hasDataTarget(id, new Set(this.dashboard.widgets.map(item => item.id)), new Set(this.datasets.map(item => item.id)))) {
			throw new Error(localize('comments.unavailable', 'The comment target is no longer available.'));
		}
		const comments = { ...this.document.comments };
		if (thread) comments[id] = thread;
		else delete comments[id];
		this.restore({ ...this.document, comments });
	}

	public cardLink(id: string): string | undefined {
		const links = this.document.links;
		return links && Object.hasOwn(links, id) ? links[id] : undefined;
	}

	public setCardLink(id: string, href?: string): void {
		const before = this.cardLink(id);
		if (before === href || !this.dashboard.widgets.some(widget => widget.id === id)) return;
		if (href !== undefined && !validDataLink(href, dataDestinations(this.dashboard.widgets.map(item => item.id), this.datasets.map(item => item.id)))) return;
		this.linkUndo.push({ id, before, after: href });
		if (this.linkUndo.length > 40) this.linkUndo.shift();
		this.linkRedo.length = 0;
		this.writeLink(id, href);
	}

	private writeLink(id: string, href?: string): void {
		const links = { ...this.document.links, [id]: href ?? '' };
		if (!href) delete links[id];
		this.document = { ...this.document, links: Object.keys(links).length ? links : undefined };
		this.changed();
	}

	public get canUndoLink(): boolean { return !!this.linkUndo.length; }
	public get canRedoLink(): boolean { return !!this.linkRedo.length; }

	public restoreLink(redo: boolean): void {
		const change = (redo ? this.linkRedo : this.linkUndo).pop();
		if (!change) return;
		(redo ? this.linkUndo : this.linkRedo).push(change);
		this.selectedWidgetId = change.id;
		this.writeLink(change.id, redo ? change.after : change.before);
	}

	public restore(content: DataContent): void {
		// A new layout or a restored document must not replay actions against replaced cards.
		if (content.dashboard.widgets !== this.dashboard.widgets || content.links !== this.document.links || content.sources !== this.datasets) {
			this.linkUndo.length = this.linkRedo.length = 0;
		}
		if (content.comments || content.links) {
			const widgets = new Set(content.dashboard.widgets.map(item => item.id));
			const sources = new Set(content.sources.map(item => item.id));
			if (content.comments) {
				const entries = Object.entries(content.comments).filter(([id]) => hasDataTarget(id, widgets, sources));
				content = { ...content, comments: entries.length ? Object.fromEntries(entries) : undefined };
			}
			if (content.links) {
				const destinations = dataDestinations(widgets, sources);
				const entries = Object.entries(content.links).filter(([id, href]) => widgets.has(id) && validDataLink(href, destinations));
				if (entries.length !== Object.keys(content.links).length) content = { ...content, links: entries.length ? Object.fromEntries(entries) : undefined };
			}
		}
		// Link metadata has no effect on query results, even when undoing or redoing it.
		if (content.sources !== this.datasets || content.dashboard.controls !== this.dashboard.controls || content.queries !== this.document.queries) {
			this.profiles.clear();
			this.results.clear();
		}
		this.document = content;
		if (!this.dashboard.widgets.some(item => item.id === this.selectedWidgetId)) this.selectedWidgetId = undefined;
		this.changed();
	}

	public selectSource(id: string): boolean {
		if (!this.datasets.some(source => source.id === id)) return false;
		this.restore({ ...this.document, activeSourceId: id });
		return true;
	}

	public replaceSource(input: SourceInput, add = false, id: string = generateUuid()): void {
		const source: DataSet = { ...input, id: add ? id : this.current.id, header: input.header ?? null, automatic: true };
		const next = add ? this.document : withoutSourceItems(this.document, source.id, true);
		const sources = add ? [...next.sources, source] : next.sources.map(item => item.id === source.id ? source : item);
		this.restore(automaticLayout({ ...next, sources, activeSourceId: source.id }, source));
	}

	public removeSource(): void {
		if (this.datasets.length < 2) return;
		const current = this.current;
		const sources = this.datasets.filter(source => source !== current);
		const activeSourceId = sources[Math.min(this.datasets.indexOf(current), sources.length - 1)].id;
		this.restore({ ...withoutSourceItems(this.document, current.id, true), sources, activeSourceId });
	}

	private updateCurrent(change: Partial<DataSet>, regenerate: boolean): void {
		const current = { ...this.current, ...change };
		const next = { ...this.document, sources: this.datasets.map(source => source.id === current.id ? current : source) };
		this.restore(regenerate && current.automatic ? automaticLayout(next, current) : next);
	}

	public updateSource(source: DataSource): void { this.updateCurrent({ source }, false); }
	public setHeader(header: boolean): void { this.updateCurrent({ header }, true); }
	public resetLayout(id: string): void { this.restore(automaticLayout(this.document, this.datasets.find(item => item.id === id)!)); }

	public setFilters(filters: DataFilter[]): void {
		const sourceId = this.current.id;
		const controls = this.dashboard.controls.filter(item => item.sourceId !== sourceId);
		if (filters.length) controls.push({ sourceId, filters });
		this.restore({ ...this.document, dashboard: { ...this.dashboard, controls } });
	}

	public setDashboard(queries: readonly DataQuery[], widgets: readonly DataWidget[], editedSource?: string): void {
		// Rebinding a card customizes both its previous and its new source.
		const changed = new Set<string>();
		if (editedSource) {
			changed.add(editedSource);
			const previous = new Set(this.document.queries);
			for (const query of queries) if (!previous.has(query)) changed.add(query.sourceId);
		}
		const sources = this.datasets.map(source => !editedSource || changed.has(source.id) ? { ...source, automatic: false } : source);
		this.restore({ ...this.document, sources, queries, dashboard: { ...this.dashboard, widgets } });
	}

	public rename(title: string): void {
		this.titleValue.set(title, undefined);
		this.changed();
	}

	private changed(): void {
		this.versionValue.set(this.versionValue.get() + 1, undefined);
		this.onChange(this);
	}
}
