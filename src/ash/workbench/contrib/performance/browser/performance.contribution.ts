import { ITextModelService } from '../../../../editor/common/services/resolverService.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchHostService } from '../../../services/host/common/workbenchHostService.js';
import { ITimerService, TimerService } from '../../../services/timer/browser/timerService.js';
import { IIssueFormService, IssueType, IWorkbenchIssueService } from '../../issue/common/issue.js';
import { formatStartupPerformance, PerfviewContrib, startupPerformanceResource } from './perfviewEditor.js';

registerSingleton(ITimerService, TimerService, InstantiationType.Delayed);
registerWorkbenchContribution(PerfviewContrib.ID, WorkbenchPhase.BlockRestore, accessor =>
	accessor.get(IInstantiationService).createInstance(PerfviewContrib));

registerAction2(class ShowStartupPerformance extends Action2 {
	constructor() {
		super({ id: 'perfview.show', title: localize2('startupPerformance.show', 'Developer: Startup Performance'), f1: true });
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const editor = accessor.get(IEditorService);
		// Resolving explicitly also refreshes a report that is already open.
		using model = await accessor.get(ITextModelService).createModelReference(startupPerformanceResource);
		await editor.openEditor({
			resource: startupPerformanceResource,
			label: localize('startupPerformance.title', 'Startup Performance'),
			languageId: 'plaintext',
			readOnly: true,
			showBreadcrumbs: false,
		}, { pinned: true });
	}
});

registerAction2(class ExportStartupPerformance extends Action2 {
	constructor() {
		super({ id: 'perfview.export', title: localize2('startupPerformance.export', 'Developer: Export Startup Performance'), f1: true });
	}

	override run(accessor: ServicesAccessor): void {
		accessor.get(IWorkbenchHostService).downloadText({
			fileName: 'startup-performance.txt',
			content: formatStartupPerformance(accessor.get(ITimerService)),
			mediaType: 'text/plain;charset=utf-8',
		});
	}
});

registerAction2(class ReportStartupPerformance extends Action2 {
	constructor() {
		super({ id: 'perfview.reportIssue', title: localize2('startupPerformance.reportIssue', 'Developer: Report a Startup Performance Issue'), f1: true });
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		accessor.get(IIssueFormService).update({
			issueType: IssueType.PerformanceIssue,
			startupPerformance: formatStartupPerformance(accessor.get(ITimerService)),
		});
		return accessor.get(IWorkbenchIssueService).openReporter();
	}
});
