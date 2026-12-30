import { h } from '../../../../base/browser/dom.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import type { IEditorPart } from '../../../browser/parts/editor/editorPart.js';
import type { IEditorPartsService } from '../../../browser/parts/editor/editorParts.js';
import type { IChatWindowProvider } from './chatWindow.js';
import type { IPartGridPartFactory, PartGrid } from '../../../browser/parts/partGrid/partGrid.js';

export class ChatWindowPartFactory extends Disposable implements IPartGridPartFactory {
	private readonly created = this._register(new DisposableMap<IEditorPart, DisposableStore>());

	constructor(
		private readonly grid: PartGrid,
		private readonly editors: IEditorPartsService,
		private readonly context: IContextKeyService,
		private readonly main: IEditorPart,
		readonly accepts: (input: IResourceEditorInput) => boolean,
		private readonly canRemove: () => boolean,
		private readonly onEmpty: () => void,
		readonly reportError: (error: unknown) => void,
		private readonly editorOptions?: NonNullable<IChatWindowProvider['editorOptions']>['main'],
	) {
		super();
	}

	createPart(): IEditorPart {
		const lifetime = new DisposableStore();
		const container = h(this.grid.element.ownerDocument, 'div');
		const part = this.editors.createEditorPart(container, {
			...this.editorOptions,
			contextKeyService: this.context,
			modalContainer: this.grid.element.parentElement!,
			headerRowHeight: undefined,
			supportsGroupSplitting: true,
			canDropEditor: this.accepts,
		});
		this.created.set(part, lifetime);
		lifetime.add(this.editors.registerWindowEditorPart(part, () => part));
		lifetime.add(toDisposable(() => part.dispose()));
		lifetime.add(part.onDidChangeEditors(event => {
			if ((event.kind === 'groupChanged' && event.event.kind === 'editorClosed') || (event.kind === 'modalEditorChanged' && !event.visible)) {
				queueMicrotask(() => this.removeIfEmpty(part));
			}
		}));
		return part;
	}

	removeIfEmpty(part: IEditorPart): void {
		if (this.isDisposed || !this.canRemove() || !this.created.has(part) || part.isModalEditorVisible
			|| part.groups.some(group => group.inputs.length || this.grid.isTransferring(group))) return;
		const focused = part.domNode.contains(part.domNode.ownerDocument.activeElement);
		this.grid.removeCell(part);
		this.created.deleteAndDispose(part);
		if (focused) this.main.focus();
		this.onEmpty();
	}
}
