import type { Event } from '../../../../base/common/event.js';
import type { IProgressIndicator } from '../../../../platform/progress/common/progress.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { IPaneComposite } from '../../../common/panecomposite.js';
import type { ViewContainerLocation } from '../../../common/views.js';
import type { WorkbenchPartId } from '../../layout/browser/layoutService.js';

export interface PaneCompositeEvent {
	readonly composite: IPaneComposite;
	readonly viewContainerLocation: ViewContainerLocation;
}

/** Window-scoped operations for the Parts that retain registered view containers. */
export interface IPaneCompositePartService {
	readonly _serviceBrand: undefined;
	readonly onDidPaneCompositeOpen: Event<PaneCompositeEvent>;
	readonly onDidPaneCompositeClose: Event<PaneCompositeEvent>;
	/** Retain a container without selecting it, revealing its Part or moving focus. */
	getOrCreatePaneComposite(id: string, viewContainerLocation: ViewContainerLocation): IPaneComposite | undefined;
	openPaneComposite(id: string | undefined, viewContainerLocation: ViewContainerLocation, focus?: boolean, options?: { readonly reveal?: boolean; }): Promise<IPaneComposite | undefined>;
	getActivePaneComposite(viewContainerLocation: ViewContainerLocation): IPaneComposite | undefined;
	getProgressIndicator(id: string, viewContainerLocation: ViewContainerLocation): IProgressIndicator | undefined;
	getPartId(viewContainerLocation: ViewContainerLocation): WorkbenchPartId;
	hideActivePaneComposite(viewContainerLocation: ViewContainerLocation): void;
	getLastActivePaneCompositeId(viewContainerLocation: ViewContainerLocation): string | undefined;
}

export const IPaneCompositePartService = createServiceIdentifier<IPaneCompositePartService>('paneCompositePartService');
