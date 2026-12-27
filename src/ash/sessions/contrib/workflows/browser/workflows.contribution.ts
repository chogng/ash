import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { AuxiliaryBarVisibleContext } from '../../../../workbench/common/contextkeys.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { SessionsEntryDetailsContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { WorkflowActions } from './workflowActions.js';
import { IWorkflowCatalog, WorkflowCatalog, WorkflowOverviewId } from './workflowCatalog.js';
import { WorkflowOverview } from './workflowOverview.js';

registerSingleton(IWorkflowCatalog, WorkflowCatalog, InstantiationType.Delayed);
const available = ContextKeyExpr.has('sessions.workflowsAvailable');
const inWorkflow = SessionsEntryDetailsContext.isEqualTo(WorkflowOverviewId);
const title = localize('workflow.overview', 'Task overview');
SessionsViewRegistry.registerViewContainer({ id: WorkflowOverviewId, title, location: ViewContainerLocation.AuxiliaryBar, order: 8 });
SessionsViewRegistry.registerViews(WorkflowOverviewId, [{
	id: WorkflowOverviewId + '.view', title, ctorDescriptor: new SyncDescriptor(WorkflowOverview), canToggleVisibility: false, canMoveView: false,
}]);

registerAction2(class OpenWorkflows extends Action2 {
	constructor() {
		super({
			id: 'sessions.open.workflows', title: localize2('workflow.title', 'Workflows'), f1: true,
			icon: Lxicon.gitBranch, precondition: available, toggled: inWorkflow,
			menu: { id: Menus.ActivityBar, group: 'more', order: 35, when: available },
		});
	}
	override run(accessor: ServicesAccessor, projectId?: unknown): Promise<void> {
		return accessor.get(IInstantiationService).createInstance(WorkflowActions).choose(typeof projectId === 'string' ? projectId : undefined);
	}
});

registerAction2(class NewWorkflow extends Action2 {
	constructor() {
		super({ id: 'sessions.newWorkflow', title: localize2('workflow.createAction', 'New Workflow…'), f1: true, precondition: available });
	}
	override run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IInstantiationService).createInstance(WorkflowActions).create();
	}
});

registerAction2(class ScheduleWorkflow extends Action2 {
	constructor() {
		super({
			id: 'sessions.scheduleWorkflow', title: localize2('workflow.scheduleInMenu', 'Schedule a workflow…'), f1: true,
			precondition: ContextKeyExpr.has('sessions.workflowSchedulesAvailable'),
			menu: { id: Menus.ScheduledNewTask, group: 'navigation', order: 3, when: ContextKeyExpr.has('sessions.workflowSchedulesAvailable') },
		});
	}
	override run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IInstantiationService).createInstance(WorkflowActions).schedule();
	}
});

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
