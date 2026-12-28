import { addDisposableListener } from '../../../../../../base/browser/dom.js';
import { appendIcon, getRegisteredIcon } from '../../../../../../base/browser/ui/lxicons/lxicon.js';
import { appendLabelIcon } from '../../../../../../base/browser/ui/iconlabel/iconLabels.js';
import { AnchorAlignment, AnchorPosition } from '../../../../../../base/browser/ui/contextview/contextview.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../../base/common/lxicons.js';
import { equals } from '../../../../../../base/common/objects.js';
import { localize } from '../../../../../../nls.js';
import { ILinkPresentationService } from '../../../../../../platform/dataChannel/common/dataChannel.js';
import { IHoverService, type IManagedHover } from '../../../../../../platform/hover/browser/hoverService.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { chatCitationClass, chatCitationLinkClass, chatExternalLinkClass, chatSourcePreviewClass } from '../chatMarkdownRichContent.js';
import { InlineAnchorWidget, renderFileAnchor } from './chatInlineAnchorWidget.js';
import { bindChatLinkPreviewActivation, ChatRichLinkDecorator, createChatLinkPreview, createChatLinkPreviewRow } from './chatRichLink.js';

export const chatCitationButtonClass = 'ash-chat-citation-button';
const paragraphCitationClass = 'ash-chat-paragraph-citation';
const citationMarkerClass = 'ash-chat-citation-marker';
const sourceScopeSelector = 'p, li, td, th, h1, h2, h3, h4, h5, h6';

export interface ChatParagraphSource {
	readonly href: string;
	readonly title: string;
	readonly preview?: string;
}

export type ChatParagraphSourcesOpener = (request: {
	readonly sources: readonly ChatParagraphSource[];
	readonly anchor: HTMLButtonElement;
}) => IDisposable;

/** Tracks the decorations attached to one response's sanitized Markdown. */
export class ChatMarkdownDecorationsRenderer extends Disposable {
	private readonly bindings = this._register(new DisposableMap<HTMLElement>());
	private readonly paragraphBindings = this._register(new DisposableMap<Element, ParagraphCitation>());
	private readonly richLinks: ChatRichLinkDecorator;

	constructor(
		private readonly root: HTMLElement,
		private readonly openLink: (href: string) => void,
		private readonly openParagraphSources: ChatParagraphSourcesOpener | undefined,
		@ILinkPresentationService private readonly links: ILinkPresentationService,
		@IHoverService private readonly hoverService: IHoverService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		this.richLinks = this._register(instantiation.createInstance(ChatRichLinkDecorator, openLink));
		this._register(links.onDidChangeLinkPresentationRules(() => {
			for (const element of this.bindings.keys()) {
				if (element.tagName === 'A' && !element.classList.contains(InlineAnchorWidget.className)) this.bindings.deleteAndDispose(element);
			}
			this.reconcile();
		}));
		this.reconcile();
	}

	reconcile(): void {
		for (const anchor of this.bindings.keys()) {
			if (!this.root.contains(anchor)) this.bindings.deleteAndDispose(anchor);
		}
		this.bind(this.root.querySelectorAll<HTMLElement>(this.selector));
		this.reconcileParagraphSources();
	}

	applyPatch(removed: readonly ChildNode[], added: readonly ChildNode[]): void {
		if (this.bindings.size) {
			for (const element of matchingElements(removed, `a, .${chatCitationClass}`)) this.bindings.deleteAndDispose(element);
		}
		this.bind(matchingElements(added, this.selector));
		this.reconcileParagraphSources();
	}

	decorateLink(anchor: HTMLAnchorElement): void {
		if (this.bindings.has(anchor)) return;
		const href = anchor.getAttribute('href');
		if (!href) return;
		const binding = this.bindAnchor(anchor, href);
		if (binding) this.bindings.set(anchor, binding);
	}

	/** Bind citations in a rendered copy, with a lifetime independent of the transcript. */
	bindCitations(root: HTMLElement): IDisposable {
		const bindings = new DisposableStore();
		for (const chip of root.querySelectorAll(`.${paragraphCitationClass}`)) chip.remove();
		for (const citation of root.querySelectorAll<HTMLElement>(`.${chatCitationClass}`)) {
			citation.classList.remove(citationMarkerClass);
			const binding = this.bindCitation(citation);
			if (binding) bindings.add(binding);
		}
		return bindings;
	}

	private get selector(): string {
		return this.links.linkPresentationRules.length
			? `a[href], .${chatCitationClass}`
			: `a[href^="file:" i], a[href].${chatSourcePreviewClass}[title], a[href].${chatExternalLinkClass}, .${chatCitationClass}`;
	}

	private bind(elements: Iterable<HTMLElement>): void {
		for (const element of elements) {
			if (this.bindings.has(element)) continue;
			if (element.classList.contains(chatCitationClass)) {
				if (this.openParagraphSources) continue;
				const binding = this.bindCitation(element);
				if (binding) this.bindings.set(element, binding);
			} else if (element.tagName === 'A' && !element.closest(`.${chatCitationClass}`)) {
				this.decorateLink(element as HTMLAnchorElement);
			}
		}
	}

	private reconcileParagraphSources(): void {
		const open = this.openParagraphSources;
		if (!open) return;
		const groups = new Map<Element, HTMLElement[]>();
		for (const citation of this.root.querySelectorAll<HTMLElement>(`.${chatCitationClass}:not(.${paragraphCitationClass})`)) {
			const scope = citation.closest(sourceScopeSelector) ?? citation;
			const group = groups.get(scope) ?? [];
			group.push(citation);
			groups.set(scope, group);
		}
		for (const scope of this.paragraphBindings.keys()) {
			if (!groups.has(scope)) this.paragraphBindings.deleteAndDispose(scope);
		}
		for (const [scope, markers] of groups) {
			const sources = new Map<string, ChatParagraphSource>();
			for (const marker of markers) {
				for (const link of marker.querySelectorAll<HTMLAnchorElement>(`a.${chatCitationLinkClass}[href]`)) {
					addParagraphSource(sources, link);
				}
			}
			if (!sources.size) {
				this.paragraphBindings.deleteAndDispose(scope);
				for (const marker of markers) marker.classList.remove(citationMarkerClass);
				continue;
			}
			for (const link of scope.querySelectorAll<HTMLAnchorElement>('a[href]')) {
				if (link.closest(sourceScopeSelector) === scope && !link.closest(`.${chatCitationClass}`)) {
					addParagraphSource(sources, link);
				}
			}
			for (const marker of markers) marker.classList.add(citationMarkerClass);
			let citation = this.paragraphBindings.get(scope);
			if (!citation) {
				citation = new ParagraphCitation(this.root.ownerDocument, open, this.openLink, this.richLinks, this.hoverService);
				this.paragraphBindings.set(scope, citation);
			}
			citation.update([...sources.values()]);
			if (scope === markers[0]) {
				if (scope.nextSibling !== citation.element) scope.after(citation.element);
			} else {
				// A tight list item can end in a child list with its own citations.
				const childList = scope.querySelector(':scope > :is(ol, ul)');
				if (childList ? childList.previousSibling !== citation.element : scope.lastChild !== citation.element) {
					scope.insertBefore(citation.element, childList);
				}
			}
		}
	}

	private bindCitation(element: HTMLElement): IDisposable | undefined {
		// A rendered copy already has a button, but needs fresh state and listeners.
		const label = element.querySelector(`:scope > .ash-chat-citation-label, :scope > button.${chatCitationButtonClass}`);
		const sources = element.querySelectorAll<HTMLAnchorElement>(`:scope > .ash-chat-citation-list > a.${chatCitationLinkClass}[href]`);
		if (!label || !sources.length) return undefined;
		const binding = new DisposableStore();
		const document = element.ownerDocument;
		const button = document.createElement('button');
		button.type = 'button';
		button.className = chatCitationButtonClass;
		button.setAttribute('aria-haspopup', 'dialog');
		button.setAttribute('aria-expanded', 'false');
		button.append(...[...label.childNodes].map(node => node.cloneNode(true)));
		if (label.classList.contains('ash-chat-citation-label')) {
			const chevron = document.createElement('span');
			chevron.className = 'ash-chat-citation-chevron';
			appendIcon(getRegisteredIcon(Lxicon.chevronDownMicro.id, document) ?? Lxicon.chevronDown, chevron);
			button.append(chevron);
		}
		label.replaceWith(button);
		binding.add(toDisposable(() => button.replaceWith(label)));
		const active = binding.add(new MutableDisposable<DisposableStore>());
		const hover = binding.add(this.hoverService.setupHover({
			target: button,
			content: () => {
				const scope = active.value = new DisposableStore();
				const anchors = [...sources].map(source => source.cloneNode(true) as HTMLAnchorElement);
				const preview = createChatLinkPreview(document, anchors);
				this.richLinks.loadPreviewIcons(preview, scope);
				scope.add(bindChatLinkPreviewActivation(preview, button, () => hover.hide(), this.openLink));
				for (const anchor of anchors) {
					const href = anchor.getAttribute('href')!;
					scope.add(this.bindAnchor(anchor, href));
				}
				return preview;
			},
			dialogLabel: button.textContent ?? '',
			anchorAlignment: AnchorAlignment.Left,
			anchorPosition: AnchorPosition.Below,
			trapFocus: true,
			onDidHide: () => active.clear(),
		}));
		binding.add(addDisposableListener(button, 'click', () => hover.show(true)));
		return binding;
	}

	private bindAnchor(anchor: HTMLAnchorElement, href: string): DisposableStore | undefined {
		const binding = new DisposableStore();
		if (renderFileAnchor(anchor, this.instantiation, binding) || this.richLinks.decorate(anchor, href, binding)) return binding;
		binding.dispose();
		return undefined;
	}
}

class ParagraphCitation extends Disposable {
	readonly element: HTMLElement;
	private readonly button: HTMLButtonElement;
	private readonly active = this._register(new MutableDisposable());
	private readonly hover: IManagedHover;
	private sources: readonly ChatParagraphSource[] = [];

	constructor(document: Document, open: ChatParagraphSourcesOpener, openLink: (href: string) => void, richLinks: ChatRichLinkDecorator, hoverService: IHoverService) {
		super();
		this.element = document.createElement('span');
		this.element.className = `${chatCitationClass} ${paragraphCitationClass}`;
		this.button = document.createElement('button');
		this.button.type = 'button';
		this.button.className = chatCitationButtonClass;
		this.button.setAttribute('aria-expanded', 'false');
		this.button.setAttribute('aria-keyshortcuts', 'F2');
		this.element.append(this.button);
		const previewLifetime = this._register(new MutableDisposable<DisposableStore>());
		this.hover = this._register(hoverService.setupHover({
			target: this.button,
			delay: 'reduced',
			content: () => {
				const lifetime = previewLifetime.value = new DisposableStore();
				const rows = this.sources.map(source => createChatLinkPreviewRow(document, source.href, source.title));
				const preview = createChatLinkPreview(document, rows);
				richLinks.loadPreviewIcons(preview, lifetime);
				lifetime.add(bindChatLinkPreviewActivation(preview, this.button, () => this.hover.hide(), openLink));
				return preview;
			},
			dialogLabel: localize('chat.citation.paragraphPreview', 'Links from this paragraph'),
			anchorAlignment: AnchorAlignment.Left,
			anchorPosition: AnchorPosition.Below,
			onDidHide: () => previewLifetime.clear(),
		}));
		this._register(addDisposableListener(this.button, 'keydown', event => {
			if (event.key !== 'F2') return;
			event.preventDefault();
			event.stopPropagation();
			this.hover.show(true);
		}));
		this._register(addDisposableListener(this.button, 'click', () => {
			this.hover.hide();
			this.active.value = open({ sources: this.sources, anchor: this.button });
		}));
		this._register(toDisposable(() => this.element.remove()));
	}

	update(sources: readonly ChatParagraphSource[]): void {
		if (equals(this.sources, sources)) return;
		this.hover.hide();
		this.active.clear();
		this.sources = sources;
		const hostname = new URL(sources[0].href).hostname.replace(/^www\./u, '');
		const github = hostname === 'github.com';
		const site = github ? 'GitHub' : hostname;
		const remaining = sources.length - 1;
		this.button.replaceChildren();
		appendLabelIcon(this.button, github ? Lxicon.github : Lxicon.browserExplore);
		const label = this.button.ownerDocument.createElement('span');
		label.className = 'ash-chat-citation-site';
		label.textContent = site;
		this.button.append(label);
		if (remaining) this.button.append(`+${remaining}`);
		const visibleLabel = remaining ? `${site} +${remaining}` : site;
		this.button.setAttribute('aria-label', localize('chat.citation.paragraphSources', '{0}: Show links from this paragraph', visibleLabel));
	}
}

function addParagraphSource(sources: Map<string, ChatParagraphSource>, link: HTMLAnchorElement): void {
	const url = URL.parse(link.getAttribute('href') ?? '');
	if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || sources.has(url.href)) return;
	const title = (link.querySelector('.ash-chat-citation-title')?.textContent ?? link.textContent)?.trim();
	sources.set(url.href, { href: url.href, title: title || url.hostname, preview: link.getAttribute('title') ?? undefined });
}

function* matchingElements(nodes: readonly ChildNode[], selector: string): IterableIterator<HTMLElement> {
	for (const node of nodes) {
		if (node.nodeType !== 1) continue;
		const element = node as Element;
		if (element.matches(selector)) yield element as HTMLElement;
		yield* element.querySelectorAll<HTMLElement>(selector);
	}
}
