import type { IDimension } from '../../base/browser/dom.js';
import { Disposable, MutableDisposable } from '../../base/common/lifecycle.js';
import { onUnexpectedError } from '../../base/common/errors.js';
import { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import type { DockedView } from '../common/views.js';
import { ViewContainerLocation } from '../../workbench/common/views.js';
import { IPaneCompositePartService } from '../../workbench/services/panecomposite/browser/panecomposite.js';
import { NO_GRID_EDGE_INSETS } from '../../workbench/browser/parts/partGrid/partGridGap.js';
import { DockedAuxiliaryBarController, type DockedAuxiliaryBarLayout } from './dockedAuxiliaryBarController.js';
import type { DesktopAuxiliaryBarPart } from './parts/desktopAuxiliaryBarPart.js';
import type { EditorPart } from '../../workbench/browser/parts/editor/editorPart.js';
import type { IEditorGroupView } from '../../workbench/browser/parts/editor/editor.js';

export const SESSIONS_FILES_CONTAINER_ID = 'workbench.sessions.auxiliaryBar.filesContainer';

/** Reuse one auxiliary bar when switching between window and editor docking. */
export class DesktopDetailPanelCoordinator extends Disposable {
	private readonly dock = this._register(new MutableDisposable<DockedAuxiliaryBarController>());
	private readonly attachment = this._register(new MutableDisposable());
	private pending: string | undefined;
	private group: IEditorGroupView | undefined;

	constructor(
		private readonly bar: DesktopAuxiliaryBarPart,
		private readonly host: EditorPart,
		private readonly content: HTMLElement,
		private readonly sizes: {
			setSize(size: number, vertical: boolean): void;
			commitSize(size: number, vertical: boolean): void;
			resetSize(vertical: boolean): void;
		},
		@IInstantiationService private readonly services: IInstantiationService,
	) { super(); }

	get size(): IDimension { return this.dock.value?.size ?? { width: 0, height: 0 }; }

	setDocked(docked: boolean, home: HTMLElement): void {
		if (!!this.dock.value === docked) return;
		const host = this.host;
		this.pending = undefined;
		this.group = undefined;
		this.bar.setVisible(false);
		if (!docked) {
			this.bar.setDockedView(undefined);
			this.dock.clear();
			this.attachment.clear();
			host.setContentInsets(NO_GRID_EDGE_INSETS);
			host.setEditorContentVisible(!host.domNode.hidden);
			return;
		}
		// The window title and the tab strip may extend above the editor's content box.
		const dock = this.dock.value = new DockedAuxiliaryBarController(this.content, {
			...this.sizes,
			getTopInset: () => host.getTabsHeight(this.group),
			setEditorContentInsets: insets => host.setContentInsets(insets, this.group),
			setEditorContentVisible: visible => host.setEditorContentVisible(visible && !host.domNode.hidden, this.group),
		});
		this.attachment.value = dock.dock(this.bar, home);
	}

	layout(options: Omit<DockedAuxiliaryBarLayout, 'part'>, properties: DockedView | undefined, group?: IEditorGroupView): void {
		if (!this.dock.value) return;
		const host = this.host;
		this.group = group;
		this.dock.value.setContainer(group?.domNode ?? this.content, this.bar);
		const target = this.bar.setDockedView(properties) ?? SESSIONS_FILES_CONTAINER_ID;
		if (options.requestedSize !== undefined) {
			if (this.bar.activeCompositeId !== target && this.pending !== target) {
				this.pending = target;
				// Selecting the view must not reopen the outer Grid leaf.
				void this.services.get(IPaneCompositePartService).openPaneComposite(target, ViewContainerLocation.AuxiliaryBar, false, { reveal: false })
					.catch(onUnexpectedError).finally(() => { if (this.pending === target) this.pending = undefined; });
			}
			// Never display the previous editor's controls if this container is unavailable.
			if (this.bar.activeCompositeId !== target) options = { ...options, requestedSize: undefined };
		}
		this.dock.value?.layout(group ? host.getSize(group) : host.contentDimension, { ...options, part: this.bar });
	}
}
