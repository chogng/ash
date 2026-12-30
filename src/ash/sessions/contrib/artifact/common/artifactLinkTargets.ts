import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { Icon } from '../../../../base/common/icon.js';
import { toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { isArtifactEmailLink, isArtifactWebLink } from './artifactWebLink.js';

export interface ArtifactLinkTarget {
	/** A document-local reference. Only the host can interpret or open it. */
	readonly href: string;
	readonly label: string;
	readonly description?: string;
	readonly aliases?: readonly string[];
	readonly icon?: Icon;
	open(): void;
}

interface AddressProvider {
	readonly label: string;
	readonly invalidMessage: string;
	accepts(value: string): boolean;
}

export type ArtifactLinkTargetProvider<T> = {
	readonly id: string;
	readonly order: number;
	readonly label: string;
	readonly when?: (context: T) => boolean;
} & (AddressProvider | {
	provide?(context: T): readonly ArtifactLinkTarget[];
	/** Resolve stored fragments without enumerating a potentially unbounded address space. */
	resolve?(context: T, href: string): ArtifactLinkTarget | undefined;
	search?(context: T, query: string, token: CancellationToken): readonly ArtifactLinkTarget[] | Promise<readonly ArtifactLinkTarget[]>;
});

export const artifactEmailLinkProvider = {
	id: 'email', label: localize('sessions.artifacts.links.email', 'Email address'), order: 5,
	accepts: isArtifactEmailLink,
	invalidMessage: localize({ bundle: 'ash.docs', key: 'invalidLinkUrl' }, 'Enter an HTTP, HTTPS or email link.'),
};

interface TargetSource extends LinkGroup {
	readonly resolve?: (href: string) => ArtifactLinkTarget | undefined;
	readonly search?: (query: string, token: CancellationToken) => readonly ArtifactLinkTarget[] | Promise<readonly ArtifactLinkTarget[]>;
}

export interface LinkGroup {
	readonly label: string;
	readonly targets: readonly ArtifactLinkTarget[];
}

/** The registry holds descriptors only. Each family supplies its own strongly typed editor context. */
export class ArtifactLinkTargetRegistry<T> {
	private readonly providers = new Map<string, ArtifactLinkTargetProvider<T>>();

	constructor() {
		this.register({
			id: 'web', order: 0, label: localize('sessions.artifacts.links.address', 'Web address'),
			accepts: isArtifactWebLink, invalidMessage: localize('sessions.artifacts.canvas.invalidUrl', 'Enter an HTTP or HTTPS URL.'),
		});
	}

	register(provider: ArtifactLinkTargetProvider<T>): IDisposable {
		if (this.providers.has(provider.id)) throw new Error('Duplicate link target provider ' + provider.id);
		this.providers.set(provider.id, provider);
		return toDisposable(() => this.providers.delete(provider.id));
	}

	getTargets(context: T, placeholder?: string): ArtifactLinkTargets {
		const providers = [...this.providers.values()]
			.filter(provider => !provider.when || provider.when(context))
			.sort((a, b) => a.order - b.order);
		const addresses = providers.filter(provider => 'accepts' in provider);
		const sources = providers.flatMap(provider => {
			if ('accepts' in provider) return [];
			const { label, provide, resolve, search } = provider;
			let cached: readonly ArtifactLinkTarget[] | undefined;
			return [{
				label,
				get targets() { return cached ??= provide?.(context) ?? []; },
				resolve: resolve && ((href: string) => resolve(context, href)),
				search: search && ((query: string, token: CancellationToken) => search(context, query, token)),
			}];
		});
		return new ArtifactLinkTargets(addresses, sources, placeholder);
	}
}

/** A short-lived snapshot. Reading a web link never has to enumerate a deck or document outline. */
export class ArtifactLinkTargets {
	private resolved?: readonly LinkGroup[];
	constructor(
		private readonly addresses: readonly AddressProvider[],
		private readonly sources: readonly TargetSource[],
		readonly placeholder = localize('sessions.artifacts.links.search', 'Paste a link or search destinations'),
	) { }

	get groups(): readonly LinkGroup[] { return this.resolved ??= this.sources.filter(source => source.targets.length); }

	/** Keep contribution order even when an address provider answers later than the outline. */
	async search(query: string, token: CancellationToken): Promise<readonly LinkGroup[]> {
		const terms = query.toLowerCase().split(/\s+/u);
		const groups = await Promise.all(this.sources.map(async source => {
			const matches = source.targets.filter(target => {
				const text = [target.label, target.description, target.href, ...target.aliases ?? []].join(' ').toLowerCase();
				return terms.every(term => text.includes(term));
			});
			const dynamic = await source.search?.(query, token) ?? [];
			const targets = [...dynamic, ...matches.filter(item => !dynamic.some(found => item.href === found.href))];
			return { label: source.label, targets };
		}));
		return token.isCancellationRequested ? [] : groups.filter(group => group.targets.length);
	}
	get invalidMessage(): string { return this.addresses.at(-1)!.invalidMessage; }

	address(href: string): string | undefined {
		return this.addresses.find(provider => provider.accepts(href))?.label;
	}

	find(href: string): ArtifactLinkTarget | undefined {
		if (!href.startsWith('#')) return;
		for (const group of this.sources) {
			const resolved = group.resolve?.(href);
			if (resolved) return resolved;
			const target = group.targets.find(item => item.href === href || item.aliases?.includes(href));
			if (target) return target;
		}
		return undefined;
	}

	label(href: string): string {
		return this.address(href) ? href : this.find(href)?.label ?? localize('sessions.artifacts.links.missing', 'Destination unavailable');
	}
}
