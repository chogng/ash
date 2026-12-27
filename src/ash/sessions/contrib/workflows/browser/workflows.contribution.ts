import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { AuxiliaryBarVisibleContext } from '../../../../workbench/common/contextkeys.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { SessionsEntryDetailsContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { IWorkflowCatalog, WorkflowCatalog, WorkflowOverviewId } from './workflowCatalog.js';
import { IConversationTaskResults } from '../../../../workbench/contrib/sessions/browser/chat/conversationTaskResults.js';
import { ConversationTaskResults } from './workflowInbox.js';
import { WorkflowOverview } from './workflowOverview.js';

registerSingleton(IWorkflowCatalog, WorkflowCatalog, InstantiationType.Delayed);
registerSingleton(IConversationTaskResults, ConversationTaskResults, InstantiationType.Delayed);
const inWorkflow = SessionsEntryDetailsContext.isEqualTo(WorkflowOverviewId);
const title = localize('workflow.overview', 'Task overview');
SessionsViewRegistry.registerViewContainer({ id: WorkflowOverviewId, title, location: ViewContainerLocation.AuxiliaryBar, order: 8 });
SessionsViewRegistry.registerViews(WorkflowOverviewId, [{
	id: WorkflowOverviewId + '.view', title, ctorDescriptor: new SyncDescriptor(WorkflowOverview), canToggleVisibility: false, canMoveView: false,
}]);

registerAction2(class ToggleWorkflowTasks extends Action2 {
	constructor() {
		super({
			id: 'sessions.toggleWorkflowTasks', title: localize2('workflow.toggleTasks', 'Toggle Task Overview'), f1: true,
			icon: Lxicon.listUnordered, precondition: inWorkflow, toggled: AuxiliaryBarVisibleContext.isEqualTo(true),
			menu: { id: Menus.TitleBarRightLayout, group: 'navigation', order: 2, when: inWorkflow },
		});
	}
	override async run(accessor: ServicesAccessor): Promise<void> {
		const layout = accessor.get(IAgentWorkbenchLayoutService);
		if (layout.isPartVisible('auxiliarybar')) layout.hidePart('auxiliarybar');
		else {
			layout.showPart('auxiliarybar');
			await accessor.get(IViewsService).openViewContainer(WorkflowOverviewId, false);
		}
	}
});

registerAction2(class ReviewWorkflowTasks extends Action2 {
	constructor() {
		super({ id: 'sessions.reviewWorkflowTasks', title: localize2('workflow.reviewTasks', 'Review tasks'), precondition: inWorkflow });
	}
	override async run(accessor: ServicesAccessor, stepId?: unknown): Promise<void> {
		accessor.get(IAgentWorkbenchLayoutService).showPart('auxiliarybar');
		const overview = await accessor.get(IViewsService).openView<WorkflowOverview>(WorkflowOverviewId + '.view');
		if (typeof stepId === 'string') overview?.focusStep(stepId);
		else overview?.focus();
	}
});
