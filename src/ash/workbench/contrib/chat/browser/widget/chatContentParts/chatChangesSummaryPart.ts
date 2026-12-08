import './media/chatChangesSummaryPart.css';
import { localize } from '../../../../../../nls.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import type { ChatTurnFileChange } from '../../chatResponseFileChangesService.js';
import { ChatCollapsibleContentPart } from './chatCollapsibleContentPart.js';
import { ChatWorkspaceEditContentPart } from './chatWorkspaceEditContentPart.js';

/** Lists the captured files of a completed response and delegates comparison to its host. */
export class ChatCheckpointFileChangesSummaryContentPart extends ChatCollapsibleContentPart {
	private readonly edits: ChatWorkspaceEditContentPart;
	private files: readonly ChatTurnFileChange[] = [];
	private fileCount = 0;

	constructor(private readonly row: HTMLElement, expanded: boolean, @IInstantiationService instantiation: IInstantiationService) {
		super(row.ownerDocument, 'ash-chat-changed-files');
		this.edits = this._register(instantiation.createInstance(ChatWorkspaceEditContentPart, row.ownerDocument, () => this.changedHeight.fire()));
		this.domNode.hidden = true;
		this.domNode.open = expanded;
		this.domNode.append(this.edits.domNode);
	}

	render(files: readonly ChatTurnFileChange[], beforeLayout?: () => void, fileCount = files.length): boolean {
		const changed = fileCount !== this.fileCount || files.length !== this.files.length || files.some((file, index) => {
			const previous = this.files[index];
			return file.id !== previous.id || file.path !== previous.path || file.previousPath !== previous.previousPath
				|| file.kind !== previous.kind || file.additions !== previous.additions || file.deletions !== previous.deletions
				|| file.preview?.revision !== previous.preview?.revision;
		});
		this.files = files;
		this.fileCount = fileCount;
		if (!changed) {
			if (this.domNode.open) this.edits.render(files);
			return false;
		}
		beforeLayout?.();
		this.summary.textContent = localize('chat.promptTimeline.files', 'Changed files ({0})', fileCount);
		const document = this.row.ownerDocument;
		const hadFocus = this.domNode.contains(document.activeElement);
		if (this.domNode.open) this.edits.render(files);
		this.domNode.hidden = fileCount === 0;
		if (hadFocus && this.domNode.hidden) this.row.focus({ preventScroll: true });
		else if (hadFocus && document.activeElement === document.body) this.summary.focus({ preventScroll: true });
		return true;
	}

	protected override expansionDidChange(expanded: boolean): void {
		this.edits.render(expanded ? this.files : []);
	}
}
