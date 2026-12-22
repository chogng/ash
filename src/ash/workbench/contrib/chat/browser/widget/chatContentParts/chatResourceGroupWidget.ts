import { bindChatDisclosure } from './chatDisclosure.js';
import './media/chatMarkdownPart.css';
import { addDisposableListener, h } from '../../../../../../base/browser/dom.js';
import { status } from '../../../../../../base/browser/ui/aria/aria.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { getMediaMime } from '../../../../../../base/common/mime.js';
import { localize } from '../../../../../../nls.js';
import { IAgentThreadService } from '../../../../../../platform/agentHost/common/agentService.js';
import { type AgentAttachmentSource, type ChatContentPart } from '../../../../../../platform/agentHost/common/agent.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IChatResponseResourceFileSystemProvider } from '../../../common/widget/chatResponseResourceFileSystemProvider.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ChatResourcePill } from '../../../../../browser/chatResourcePill.js';
import { IResourceLabelService, type ResourceLabels } from '../../../../../browser/labels.js';
import { reviveChatTreeData } from '../../../common/chatService/chatService.js';
import { ChatTreeContentPart } from './chatTreeContentPart.js';
import type { IChatFileTreeInfo } from '../../chat.js';

type Artifact = Extract<ChatContentPart, { readonly type: 'artifact'; }>['artifact'];

class ResourceRow extends Disposable {
	public tree: ChatTreeContentPart | undefined;
	public readonly lifetime = this._register(new MutableDisposable<DisposableStore>());
	public identity = '';
	constructor(public readonly node: HTMLDetailsElement, public readonly summary: HTMLElement) {
		super();
		this._register(toDisposable(() => node.remove()));
	}
}

/** Displays inert tool snapshots; opening a tree leaf uses the original file access boundary. */
export class ChatResourceGroupWidget extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly resourceLabels: ResourceLabels;
	private readonly rows = this._register(new DisposableMap<number, ResourceRow>());
	private readonly changedHeight = this._register(new Emitter<void>());
	private lastFocusedTree: number | undefined;
	public readonly onDidChangeHeight = this.changedHeight.event;

	constructor(document: Document,
		@IAgentThreadService private readonly threads: IAgentThreadService,
		@IChatResponseResourceFileSystemProvider private readonly files: IChatResponseResourceFileSystemProvider,
		@IEditorService private readonly editors: IEditorService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@INotificationService private readonly notifications: INotificationService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IResourceLabelService resourceLabels: IResourceLabelService,
	) {
		super();
		this.resourceLabels = this._register(resourceLabels.createGroup());
		this.domNode = h(document, 'div');
		this.domNode.className = 'ash-chat-resources';
		this._register(toDisposable(() => this.domNode.remove()));
	}

	public render(content: readonly ChatContentPart[], source: string, coordinate?: AgentAttachmentSource): void {
		const indices = new Set<number>();
		let previous: HTMLElement | undefined;
		for (const [index, part] of content.entries()) {
			if (part.type !== 'artifact' || part.artifact.source.type === 'mcpApp' || part.artifact.source.type === 'viewMetadata') continue;
			indices.add(index);
			const artifact = part.artifact;
			const identity = JSON.stringify([source, coordinate?.sessionId, coordinate?.threadId, coordinate?.itemId, index, artifact.source, artifact.mimeType, artifact.contentDigest, artifact.data.type, artifact.truncated]);
			const location = coordinate ? { sessionId: coordinate.sessionId, threadId: coordinate.threadId, itemId: coordinate.itemId, contentIndex: index } : undefined;
			let row = this.rows.get(index);
			if (!row) row = this.rows.set(index, this.renderResource(artifact, identity, location));
			else if (row.identity !== identity) this.renderResource(artifact, identity, location, row);
			const node = row.node;
			const next = previous ? previous.nextSibling : this.domNode.firstChild;
			if (node !== next) this.domNode.insertBefore(node, next);
			previous = node;
		}
		for (const [index] of this.rows) if (!indices.has(index)) this.rows.deleteAndDispose(index);
	}

	public getFileTreeInfos(): readonly IChatFileTreeInfo[] {
		return [...this.rows].flatMap(([, row]) => row.tree ? [{ tree: row.tree, identity: row.identity }] : []).map(({ tree, identity }, treeIndex) => ({
			treeDataId: identity, treeIndex, focus: () => tree.focus(),
		}));
	}

	public getLastFocusedFileTree(): IChatFileTreeInfo | undefined {
		const focused = this.lastFocusedTree === undefined ? undefined : this.rows.get(this.lastFocusedTree);
		return focused?.tree ? this.getFileTreeInfos().find(info => info.treeDataId === focused.identity) : undefined;
	}

	private renderResource(artifact: Artifact, identity: string, coordinate?: AgentAttachmentSource & { readonly contentIndex: number; }, previous?: ResourceRow): ResourceRow {
		const document = this.domNode.ownerDocument;
		const row = previous ?? new ResourceRow(h(document, 'details'), h(document, 'summary'));
		const { node, summary } = row;
		const active = document.activeElement;
		const focused = active === summary;
		const focusIndex = [...node.querySelectorAll('button, pre')].indexOf(active!);
		// Retire the old origin and its response bytes before binding updated content to the same disclosure.
		row.lifetime.clear();
		const lifetime = new DisposableStore();
		row.lifetime.value = lifetime;
		row.identity = identity;
		summary.textContent = 'uri' in artifact.source ? localize('chat.resource.title', 'Resource: {0}', artifact.source.uri) : localize('chat.resource.structured', 'Structured result');
		const metadata = h(document, 'p');
		metadata.textContent = artifact.truncated ? localize('chat.resource.truncated', '{0} · Truncated content', artifact.mimeType) : artifact.source.type === 'resourceLink' ? localize('chat.resource.linked', '{0} · Linked resource', artifact.mimeType) : artifact.mimeType;
		const body = h(document, 'pre');
		const text = artifact.data.type === 'text' ? artifact.data.text : artifact.data.type === 'json' ? artifact.data.json : undefined;
		const treeData = !artifact.truncated && artifact.source.type !== 'resourceLink' && artifact.data.type === 'json' ? reviveChatTreeData(artifact.data.json) : undefined;
		row.tree = treeData ? lifetime.add(this.instantiation.createInstance(ChatTreeContentPart, document, treeData)) : undefined;
		if (row.tree) {
			const tree = row.tree;
			lifetime.add(tree.onDidFocus(() => { this.lastFocusedTree = [...this.rows].find(([, candidate]) => candidate === row)?.[0]; }));
			lifetime.add(tree.onDidChangeHeight(() => this.changedHeight.fire()));
			lifetime.add(toDisposable(() => { if (row.tree === tree) row.tree = undefined; }));
		}
		body.tabIndex = 0;
		body.setAttribute('aria-label', summary.textContent);
		body.textContent = text === undefined ? localize('chat.resource.binary', 'Binary resource ({0} bytes)', artifact.data.type === 'bytes' ? artifact.data.bytes.length : 0) : artifact.data.type === 'json' ? JSON.stringify(JSON.parse(text), null, 2) : text;
		const bytes = artifact.data.type === 'bytes' ? artifact.data.bytes : new TextEncoder().encode(text!);
		const name = resourceName(artifact);
		let association = artifact.source.type === 'resourceLink' ? undefined : lifetime.add(this.files.associate(bytes, { id: identity, name }));
		let mimeType = artifact.mimeType;
		const controller = new AbortController();
		lifetime.add(toDisposable(() => controller.abort()));
		node.replaceChildren(summary, metadata);
		lifetime.add(this.instantiation.createInstance(ChatResourcePill, node, {
			label: name,
			resource: association?.resource,
			open: async () => {
				try {
					if (!association) {
						if (!coordinate) throw new Error(localize('chat.resource.originMissing', 'The originating tool is unavailable.'));
						const data = await this.threads.readToolResource(coordinate, controller.signal);
						if (controller.signal.aborted || lifetime.isDisposed) return;
						mimeType = data.mimeType;
						association = lifetime.add(this.files.associate(data.bytes, { name: resourceName({ ...artifact, mimeType }) }));
					}
					if (controller.signal.aborted) return;
					const pdf = mimeType.split(';', 1)[0]!.trim().toLowerCase() === 'application/pdf' || getMediaMime(association.resource.path) === 'application/pdf';
					await this.editors.openEditor({ resource: association.resource, showBreadcrumbs: false, ...(pdf ? { contentType: 'application/pdf' } : { readOnly: true }) }, { pinned: true });
				} catch (error) {
					if (!lifetime.isDisposed && !this.isDisposed && node.isConnected) this.notifications.error(localize('chat.resource.openFailed', 'Could not open the response resource: {0}', String(error)));
				}
			},
		}, this.resourceLabels));
		if (row.tree) node.append(row.tree.domNode);
		if (text !== undefined) {
			const copy = h(document, 'button', { className: 'ash-chat-resource-copy' });
			copy.type = 'button';
			copy.textContent = artifact.source.type === 'resourceLink' ? localize('chat.resource.copyDescription', 'Copy description') : localize('chat.resource.copy', 'Copy content');
			lifetime.add(addDisposableListener(copy, 'click', () => {
				void this.clipboard.writeText(text).then(() => { if (!this.isDisposed && node.isConnected) status(localize('chat.resource.copied', 'Resource content copied.')); }, error => {
					if (!this.isDisposed && node.isConnected) this.notifications.error(localize('chat.resource.copyFailed', 'Could not copy the response resource: {0}', String(error)));
				});
			}));
			node.append(copy);
		}
		node.append(body);
		bindChatDisclosure(lifetime, node, () => this.changedHeight.fire());
		if (!previous) this.domNode.append(node);
		if (focused) summary.focus({ preventScroll: true });
		else if (focusIndex >= 0) node.querySelectorAll<HTMLElement>('button, pre')[focusIndex]?.focus({ preventScroll: true });
		return row;
	}
}

function resourceName(artifact: Artifact): string {
	const path = 'uri' in artifact.source ? artifact.source.uri.split(/[?#]/u, 1)[0] : undefined;
	const name = path === undefined ? 'result.json' : path.split('/').filter(Boolean).at(-1)?.replace(/[\\:*"<>|]/gu, '_') ?? 'resource';
	if (/\.[a-z0-9]+$/iu.test(name)) return name;
	const extension = artifact.mimeType.split(';', 1)[0] === 'application/pdf' ? '.pdf' : artifact.mimeType.startsWith('image/png') ? '.png' : artifact.mimeType.startsWith('image/jpeg') ? '.jpg' : artifact.mimeType.startsWith('image/webp') ? '.webp' : artifact.mimeType.startsWith('text/html') ? '.html' : artifact.mimeType.startsWith('text/markdown') ? '.md' : artifact.mimeType.startsWith('application/json') ? '.json' : '.txt';
	return name + extension;
}
