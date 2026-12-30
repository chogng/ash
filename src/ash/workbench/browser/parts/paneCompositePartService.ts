import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { ViewContainerLocation } from '../../common/views.js';
import { IWorkbenchLayoutService, type WorkbenchPartId } from '../../services/layout/browser/layoutService.js';
import { ILocalizationService } from '../../services/localization/common/localizationService.js';
import { IViewDescriptorService } from '../../common/views.js';
import { type IPaneCompositePartService, type PaneCompositeEvent } from '../../services/panecomposite/browser/panecomposite.js';
import type { PaneCompositePart } from './paneCompositePart.js';
import { PaneComposite } from '../panecomposite.js';
import type { IProgressIndicator } from '../../../platform/progress/common/progress.js';

/** Parts own instances and selection; this service owns opening, focus and location routing. */
export class PaneCompositePartService extends Disposable implements IPaneCompositePartService {
	declare readonly _serviceBrand: undefined;
	private readonly opened = this._register(new Emitter<PaneCompositeEvent>());
	private readonly closed = this._register(new Emitter<PaneCompositeEvent>());
	public readonly onDidPaneCompositeOpen = this.opened.event;
	public readonly onDidPaneCompositeClose = this.closed.event;

	constructor(
		private readonly parts: ReadonlyMap<ViewContainerLocation, PaneCompositePart>,
		@IWorkbenchLayoutService private readonly layout: IWorkbenchLayoutService,
		@IViewDescriptorService private readonly descriptors: IViewDescriptorService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ILocalizationService private readonly localization: ILocalizationService,
	) {
		super();
		for (const [viewContainerLocation, part] of parts) {
			// Parts publish close before removing the retained instance from their collection.
			this._register(part.onDidCompositeOpen(({ composite }) => this.opened.fire({ composite: part.getComposite(composite.getId())!, viewContainerLocation })));
			this._register(part.onDidCompositeClose(composite => this.closed.fire({ composite: part.getComposite(composite.getId())!, viewContainerLocation })));
		}
	}

	public async openPaneComposite(
		id: string | undefined,
		location: ViewContainerLocation,
		focus = false,
		{ reveal = true } = {},
	): Promise<PaneComposite | undefined> {
		const part = this.parts.get(location);
		if (!part) return undefined;
		const containerId = id ?? part.getCompositeIdToRestore();
		const composite = containerId && this.getOrCreatePaneComposite(containerId, location);
		if (!composite) return undefined;
		part.showComposite(composite.id, focus);
		if (reveal) this.layout.showPart(this.getPartId(location));
		return composite;
	}

	public getOrCreatePaneComposite(id: string, location: ViewContainerLocation): PaneComposite | undefined {
		const part = this.parts.get(location);
		if (!part) return undefined;
		const container = this.descriptors.getViewContainers(location).find(candidate => candidate.id === id);
		if (!container) { return undefined; }
		if (container.hideIfEmpty && this.descriptors.getViewContainerModel(container.id).activeViewDescriptors.length === 0) { return undefined; }
		let composite = part.getComposite(container.id);
		if (!composite) {
			const options = {
				viewContainer: container,
				// Creating a pane must not announce a first reveal before the Part selects it.
				initiallyHidden: true,
				model: this.descriptors.getViewContainerModel(container.id),
				localizationService: this.localization,
				onDidFailCreateView: (error: unknown) => { throw error; },
				...part.getPaneCompositeOptions(),
				...(container.mergeViewWithContainerWhenSingleView === undefined ? {} : { mergeViewWithContainerWhenSingleView: container.mergeViewWithContainerWhenSingleView }),
				// An explicitly unmerged view retains its own title even in a fill host.
				...(container.mergeViewWithContainerWhenSingleView === false ? { paneHeaders: 'visible' as const } : {}),
			};
			const created = container.ctorDescriptor
				? this.instantiation.createInstance(container.ctorDescriptor.ctor, ...container.ctorDescriptor.staticArguments, part.domNode, options)
				: this.instantiation.createInstance(PaneComposite, part.domNode, options);
			if (!(created instanceof PaneComposite)) { throw new TypeError(`View container did not create a PaneComposite: ${container.id}`); }
			composite = created;
			part.addComposite(composite);
		}
		return composite;
	}

	public getActivePaneComposite(location: ViewContainerLocation): PaneComposite | undefined {
		const part = this.parts.get(location);
		if (!part) return undefined;
		const id = part.activeCompositeId;
		const composite = id ? part.getComposite(id) : undefined;
		return composite?.isVisible() ? composite : undefined;
	}

	public getPartId(location: ViewContainerLocation): WorkbenchPartId {
		switch (location) {
			case ViewContainerLocation.Sidebar: return 'sidebar';
			case ViewContainerLocation.Panel: return 'panel';
			case ViewContainerLocation.AuxiliaryBar: return 'auxiliarybar';
			case ViewContainerLocation.Chat: return 'chat';
		}
	}

	public getProgressIndicator(id: string, location: ViewContainerLocation): IProgressIndicator | undefined {
		return this.parts.get(location)?.getProgressIndicator(id);
	}

	public hideActivePaneComposite(location: ViewContainerLocation): void {
		this.layout.hidePart(this.getPartId(location));
	}

	public getLastActivePaneCompositeId(location: ViewContainerLocation): string | undefined {
		const part = this.parts.get(location);
		if (!part) return undefined;
		return part.activeCompositeId ?? part.getCompositeIdToRestore();
	}

}
