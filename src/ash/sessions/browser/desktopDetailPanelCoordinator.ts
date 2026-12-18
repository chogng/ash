import type { IDimension } from '../../base/browser/dom.js';
import { Disposable, MutableDisposable } from '../../base/common/lifecycle.js';
import { onUnexpectedError } from '../../base/common/errors.js';
import { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import { ViewContainerLocation } from '../../workbench/common/views.js';
import { CHANGES_VIEW_CONTAINER_ID } from '../../workbench/contrib/sessions/common/changes.js';
import { COLLAB_CONTAINER_ID } from '../../workbench/contrib/collab/common/collab.js';
import { IPaneCompositePartService } from '../../workbench/services/panecomposite/browser/panecomposite.js';
import { NO_GRID_EDGE_INSETS } from '../../workbench/browser/parts/partGrid/partGridGap.js';
import { DockedAuxiliaryBarController, type DockedAuxiliaryBarLayout } from './dockedAuxiliaryBarController.js';
import type { DesktopAuxiliaryBarPart } from './parts/desktopAuxiliaryBarPart.js';
import type { EditorPart } from '../../workbench/browser/parts/editor/editorPart.js';

export const SESSIONS_FILES_CONTAINER_ID = 'workbench.sessions.auxiliaryBar.filesContainer';

/** The window retains the bar and its composites across editor host changes. */
export class DesktopDetailPanelCoordinator extends Disposable {
	private readonly dock = this._register(new MutableDisposable<DockedAuxiliaryBarController>());
	private readonly attachment = this._register(new MutableDisposable());
	private host: EditorPart | undefined;
	private pending: string | undefined;
	private codeContainer = SESSIONS_FILES_CONTAINER_ID;

	constructor(
		private readonly bar: DesktopAuxiliaryBarPart,
		private readonly sizes: {
			setSize(size: number, vertical: boolean): void;
			commitSize(size: number, vertical: boolean): void;
			resetSize(vertical: boolean): void;
		},
		@IInstantiationService private readonly services: IInstantiationService,
	) { super(); }

	get size(): IDimension { return this.dock.value?.size ?? { width: 0, height: 0 }; }

	attach(host: EditorPart | undefined, home: HTMLElement): void {
		if (this.host === host) return;
		const previous = this.host;
		this.host = undefined;
		this.pending = undefined;
		this.bar.setVisible(false);
		this.dock.clear();
		this.attachment.clear();
		if (previous) {
			previous.setContentInsets(NO_GRID_EDGE_INSETS);
			previous.setEditorContentVisible(!previous.domNode.hidden);
		}
		if (!host) return;
		this.host = host;
		const dock = this.dock.value = new DockedAuxiliaryBarController(host.domNode, {
			...this.sizes,
			getTopInset: () => host.getTabsHeight(),
			setEditorContentInsets: insets => host.setContentInsets(insets),
			setEditorContentVisible: visible => host.setEditorContentVisible(visible && !host.domNode.hidden),
		});
		this.attachment.value = dock.dock(this.bar, home);
	}

	get collaboration(): boolean { return this.codeContainer === COLLAB_CONTAINER_ID; }

	selectCodeContainer(id: string | undefined): void {
		this.codeContainer = id === COLLAB_CONTAINER_ID ? id : SESSIONS_FILES_CONTAINER_ID;
	}

	layout(host: EditorPart, options: Omit<DockedAuxiliaryBarLayout, 'part'>, properties: string | undefined): void {
		if (this.host !== host) return;
		if (options.requestedSize !== undefined) {
			const target = properties ?? (!this.collaboration && host.activeGroup.activeInput?.resource.scheme === 'ash-session-changes'
				? CHANGES_VIEW_CONTAINER_ID : this.codeContainer);
			if (this.bar.activeCompositeId !== target && this.pending !== target) {
				this.pending = target;
				// Selecting the view must not reopen the outer Grid leaf.
				void this.services.get(IPaneCompositePartService).openPaneComposite(target, ViewContainerLocation.AuxiliaryBar, false, { reveal: false })
					.catch(onUnexpectedError).finally(() => { if (this.pending === target) this.pending = undefined; });
			}
			// Never display the previous editor's controls if this container is unavailable.
			if (this.bar.activeCompositeId !== target) options = { ...options, requestedSize: undefined };
		}
		this.dock.value?.layout(host.contentDimension, { ...options, part: this.bar });
	}
}
