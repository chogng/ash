import { h } from '../../../../../../base/browser/dom.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { extname } from '../../../../../../base/common/path.js';
import { basename, extUriBiasedIgnorePathCase } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { getBuiltinFileIcon } from '../../../../../common/fileIcons.js';
import type { IChatListItem } from '../../../common/model/chatViewModel.js';
import { ChatArtifactCard } from './chatArtifactCard.js';
import type { ChatFileLink } from './chatMarkdownFileReferences.js';

interface Delivery {
	readonly resource: URI;
	readonly label: string;
	readonly published: boolean;
}

function key(resource: URI): string {
	return extUriBiasedIgnorePathCase.getComparisonKey(extUriBiasedIgnorePathCase.normalizePath(resource));
}

/** The original links remain in the Markdown tree for incremental updates, copy and fallback. */
function duplicateBlocks(links: readonly ChatFileLink[], delivered: ReadonlySet<string>): Set<HTMLElement> {
	const anchors = new Set(links.filter(link => delivered.has(key(link.resource))).map(link => link.anchor));
	const blocks = new Set<HTMLElement>();
	for (const anchor of anchors) {
		const block = anchor.parentElement;
		if (!block?.matches('p, li')) continue;
		if (Array.from(block.childNodes).every(node => node.nodeType === 3 ? !node.textContent?.trim()
			: node.nodeName === 'BR' || anchors.has(node as HTMLAnchorElement))) {
			blocks.add(block);
		}
	}
	return blocks;
}

/** Reconcile the file controls for one reply, including late publication and history replay. */
export class ChatResponseFiles extends Disposable {
	private readonly cards = this._register(new DisposableMap<string, ChatArtifactCard>());
	private readonly container: HTMLElement;
	private hidden = new Set<HTMLElement>();
	private entries = new Map<string, Delivery>();

	constructor(
		private readonly parent: HTMLElement,
		private readonly message: HTMLElement,
		private readonly open: (resource: URI, published: boolean) => Promise<void>,
	) {
		super();
		this.container = h(parent.ownerDocument, 'div', { className: 'ash-chat-file-buttons' });
		this._register(toDisposable(() => {
			this.container.remove();
			for (const block of this.hidden) block.hidden = false;
		}));
	}

	render(item: IChatListItem, links: readonly ChatFileLink[] = []): void {
		const native = item.createdArtifactResource && key(URI.parse(item.createdArtifactResource));
		const entries = new Map<string, Delivery>();
		const add = (resource: URI, label: string, published: boolean) => {
			const id = key(resource);
			if (id !== native && !entries.has(id)) entries.set(id, { resource, label: label || basename(resource), published });
		};
		for (const file of item.files ?? []) add(URI.parse(file.resource), file.label, true);
		for (const link of links) if (link.purpose === 'output') add(link.resource, link.label, false);

		const document = this.parent.ownerDocument;
		const focused = this.container.contains(document.activeElement) ? document.activeElement : undefined;
		for (const id of this.cards.keys()) if (!entries.has(id)) this.cards.deleteAndDispose(id);
		let next = this.container.firstElementChild;
		for (const [id, entry] of entries) {
			let card = this.cards.get(id);
			if (!card || entry.label !== this.entries.get(id)?.label) {
				const name = basename(entry.resource);
				const content = {
					title: entry.label, detail: name === entry.label ? extname(name).slice(1).toUpperCase() || entry.resource.path : name,
					icon: getBuiltinFileIcon(name),
				};
				if (!card) card = this.cards.set(id, new ChatArtifactCard(document, content, () => { void this.openFile(id); }));
				else card.update(content);
				card.button.setAttribute('aria-label', localize({ bundle: 'ash.workbench', key: 'chatResourcePill.open' }, 'Open {0}', entry.label));
				card.button.title = entry.resource.path;
			}
			if (card.element !== next) this.container.insertBefore(card.element, next);
			next = card.element.nextElementSibling;
		}
		this.entries = entries;
		if (!entries.size) this.container.remove();
		else if (!this.container.parentNode) this.parent.prepend(this.container);

		const delivered = new Set(entries.keys());
		if (native) delivered.add(native);
		const hidden = duplicateBlocks(links, delivered);
		for (const block of this.hidden) if (!hidden.has(block)) block.hidden = false;
		for (const block of hidden) block.hidden = true;
		this.hidden = hidden;
		if (focused && document.activeElement !== focused) {
			const target = this.container.contains(focused) ? focused as HTMLElement : this.container.querySelector('button') ?? this.message;
			target.focus({ preventScroll: true });
		}
	}

	private async openFile(id: string): Promise<void> {
		const entry = this.entries.get(id);
		const button = this.cards.get(id)?.button;
		if (!entry || !button || button.hasAttribute('aria-busy')) return;
		button.setAttribute('aria-busy', 'true');
		try {
			await this.open(entry.resource, entry.published);
		} finally {
			button.removeAttribute('aria-busy');
		}
	}
}
