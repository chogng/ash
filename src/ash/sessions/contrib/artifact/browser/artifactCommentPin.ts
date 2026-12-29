import { Button } from '../../../../base/browser/ui/button/button.js';
import { encodeHex, VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter } from '../../../../base/common/event.js';
import { hash } from '../../../../base/common/hash.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid, isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IAccountService, type Account, type AccountState } from '../../../../platform/accounts/common/accountService.js';
import { commentAuthorNameLimit, threadAuthor, type CommentAuthor, type ResourceCommentThread } from '../../../../platform/comments/common/comments.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ProfileConfiguration, profileInitial } from '../../../../workbench/contrib/sessions/common/profile.js';
import { renderAvatar } from '../../avatar/browser/avatar.js';
import type { ArtifactComments } from './artifactComments.js';
import './artifactCommentPin.css';

const reviewGreen = '#4b9f37';
const initialColor = 'white';
const collaboratorColors = ['#3566be', '#8750b4', '#b94a63', '#ac561c', '#17778c', '#6254b8', '#a03b8b', '#936712'];

// Use a namespaced UUIDv8 so the same account has the same ID in other profiles.
// The document never needs the connection's provider, account key or credentials.
async function accountAuthorId(account: Account): Promise<string> {
	const key = JSON.stringify(['ash.artifacts.commentAuthor', account.provider, account.accountId]);
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
	const bytes = new Uint8Array(digest, 0, 16);
	bytes[6] = (bytes[6] & 0x0f) | 0x80;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;
	const hex = encodeHex(VSBuffer.wrap(bytes));
	return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

const localAuthorKey = 'sessions.docs.commentAuthor';

export class ArtifactCommentIdentity extends Disposable {
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly localId: string;
	private readonly config?: IConfigurationService;
	private account?: CommentAuthor;
	current: CommentAuthor;

	constructor(services: ServicesAccessor) {
		super();
		// Existing Docs comments use the local profile ID.
		const storage = services.getOptional(IStorageService);
		const saved = storage?.get(localAuthorKey, StorageScope.PROFILE);
		this.localId = saved && isUUID(saved) ? saved.toLowerCase() : generateUuid();
		if (saved !== this.localId) storage?.store(localAuthorKey, this.localId, StorageScope.PROFILE, StorageTarget.MACHINE);
		this.config = services.getOptional(IConfigurationService);
		this.current = this.read();
		if (this.config) this._register(this.config.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ProfileConfiguration.fullName)) this.refresh();
		}));
		const accounts = services.getOptional(IAccountService);
		if (accounts) {
			let revision: bigint | undefined;
			const accept = (state: AccountState) => {
				if (this.isDisposed || revision !== undefined && state.revision <= revision) return;
				revision = state.revision;
				const ready = state.accounts.filter(account => account.status === 'ready');
				const account = ready.length === 1 ? ready[0] : undefined;
				const apply = (authorId?: string) => {
					if (this.isDisposed || revision !== state.revision) return;
					this.account = account && authorId ? {
						authorId, authorName: account.displayName?.trim() || account.email?.split('@')[0].trim(),
					} : undefined;
					this.refresh();
				};
				if (account) void accountAuthorId(account).then(apply, () => apply());
				else apply();
			};
			this._register(accounts.onDidChangeAccounts(accept));
			void accounts.read().then(accept, () => { /* Keep the local profile when offline. */ });
		}
	}

	renderAvatar(element: HTMLElement, author: Partial<CommentAuthor> | null): void {
		const { color, initial } = commentAppearance(author, this.current);
		renderAvatar(element, undefined, initial || Lxicon.account);
		element.style.backgroundColor = color;
		element.style.color = initialColor;
	}

	private read(): CommentAuthor {
		const authorId = this.account?.authorId ?? this.localId;
		const name = this.config?.getValue<string>(ProfileConfiguration.fullName)?.trim() || this.account?.authorName;
		const authorName = name?.replace(/\p{Cc}/gu, ' ').slice(0, commentAuthorNameLimit).trim();
		return { authorId, ...(authorName && { authorName }) };
	}

	private refresh(): void {
		const next = this.read();
		if (next.authorName === this.current.authorName && next.authorId === this.current.authorId) return;
		this.current = next;
		this.changed.fire();
	}
}

function commentAppearance(author: Partial<CommentAuthor> | null, viewer: CommentAuthor): { color: string; initial: string; } {
	const own = author?.authorId === viewer.authorId;
	const color = !author?.authorId ? '#717784' : own ? reviewGreen
		: collaboratorColors[(hash(author.authorId) >>> 0) % collaboratorColors.length];
	const name = author?.authorName ?? (own ? viewer.authorName : undefined);
	return { color, initial: profileInitial(name ?? '') ?? '' };
}

/** Shared SVG for the native cursor and the posted marker. Only the first grapheme enters the image. */
export function commentBubble(author: CommentAuthor | null, viewer: CommentAuthor): string {
	const { color, initial } = commentAppearance(author, viewer);
	const text = Array.from(initial, char => `&#${char.codePointAt(0)};`).join('');
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40">
		<filter id="shadow" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dy="1" stdDeviation="1.8" flood-opacity=".23"/></filter>
		<path fill="${color}" stroke="white" stroke-width="1.5" filter="url(#shadow)" d="M5.5 18.5A14.5 14.5 0 1 1 20 33H5.5Z"/>
		<text x="20" y="23" fill="${initialColor}" font-family="system-ui, sans-serif" font-weight="500" font-size="13" text-anchor="middle">${text}</text>
	</svg>`;
	return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

export class ArtifactCommentPin extends Button {
	private threadId?: string;
	private starter?: CommentAuthor | null;
	private preview?: string;
	private viewer?: CommentAuthor;

	constructor(parent: HTMLElement, private readonly view: ArtifactComments, onClick: (anchor: HTMLElement) => void) {
		super(parent, { label: '', iconOnly: true, presentation: 'quiet', onClick: () => onClick(this.element) });
		this.element.classList.add('ash-artifact-comment-pin');
		this.element.setAttribute('aria-haspopup', 'dialog');
		this._register(view.onDidChangePins(() => this.paint()));
	}

	update(id: string, label: string, thread: ResourceCommentThread): void {
		const author = threadAuthor(thread);
		const first = thread.messages[0];
		const preview = first.authorId === author?.authorId ? first.body
			: [first.authorName ?? localize({ bundle: 'ash.docs', key: 'commentCollaborator' }, 'Collaborator'), first.body].join(' · ');
		if (this.threadId === id && this.starter?.authorId === author?.authorId && this.starter?.authorName === author?.authorName
			&& this.preview === preview && this.element.getAttribute('aria-label') === label) return;
		this.threadId = id;
		this.element.setAttribute('aria-label', label);
		this.starter = author;
		this.preview = preview;
		this.viewer = undefined;
		this.paint();
	}

	private paint(): void {
		if (!this.threadId || this.starter === undefined) return;
		this.element.setAttribute('aria-expanded', String(this.view.activeId === this.threadId));
		const viewer = this.view.author;
		if (this.viewer === viewer) return;
		this.viewer = viewer;
		const name = this.starter?.authorName || (this.starter?.authorId === viewer.authorId
			? localize({ bundle: 'ash.docs', key: 'commentYou' }, 'You') : localize({ bundle: 'ash.docs', key: 'commentCollaborator' }, 'Collaborator'));
		this.element.setAttribute('aria-description', name);
		this.setTitle([name, this.preview?.slice(0, 240)].join('\n'));
		this.element.style.setProperty('--ash-comment-bubble', commentBubble(this.starter, viewer));
	}
}
