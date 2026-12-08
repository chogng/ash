import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { ITextModelService } from '../../../../editor/common/services/resolverService.js';
import { localize } from '../../../../nls.js';
import { WorkbenchPhase } from '../../../common/contributions.js';
import { ITimerService } from '../../../services/timer/browser/timerService.js';

export const startupPerformanceResource = URI.parse('perf:/startup-performance');

export class PerfviewContrib extends Disposable {
	static readonly ID = 'workbench.contrib.perfview';

	constructor(
		@ITextModelService textModels: ITextModelService,
		@IModelService models: IModelService,
		@ITimerService timers: ITimerService,
	) {
		super();
		this._register(textModels.registerTextModelContentProvider(startupPerformanceResource.scheme, {
			provideTextContent: async resource => {
				if (resource.toString() !== startupPerformanceResource.toString()) { return null; }
				const content = formatStartupPerformance(timers);
				const model = models.getModel(resource);
				if (!model) {
					return models.createModel(content, { languageId: 'plaintext', onDidChange: Event.None }, resource);
				}
				if (model.getValue() !== content) { model.setValue(content); }
				return model;
			},
		}));
	}
}

export function formatStartupPerformance(timers: ITimerService): string {
	const firstMarks = new Map<string, number>();
	for (const mark of timers.getPerformanceMarks().find(([source]) => source === 'renderer')?.[1] ?? []) {
		if (!firstMarks.has(mark.name)) { firstMarks.set(mark.name, mark.startTime); }
	}

	// Report fixed milestone names only. Raw marks can contain request identifiers and
	// details, and subsequent connection attempts must not replace startup timestamps.
	const milestones: readonly [name: string, label: string][] = [
		['ash.workbench.shell-ready', localize('startupPerformance.shellReady', 'Workbench shell ready')],
		['ash.workbench.startup-target-ready', localize('startupPerformance.startupFileOpened', 'Startup file opened')],
		['ash.workbench.editor-ready', localize('startupPerformance.editorsReady', 'Editors restored')],
		['ash.workbench.views-restored', localize('startupPerformance.viewsRestored', 'Workbench views restored')],
		['ash.workbench.restored', localize('startupPerformance.workbenchRestored', 'Workbench restored')],
		['ash.sessions.shell-ready', localize('startupPerformance.agentsShellReady', 'Agents shell ready')],
		['ash.sessions.views-restored', localize('startupPerformance.agentsViewsRestored', 'Agents views restored')],
		['ash.sessions.restored', localize('startupPerformance.agentsRestored', 'Agents restored')],
		['ash.appServer.acquire-start', localize('startupPerformance.appServerAcquiring', 'App Server connection requested')],
		['ash.appServer.initialized', localize('startupPerformance.appServerInitialized', 'App Server connection initialized')],
		['ash.workbench.extension-catalog-ready', localize('startupPerformance.extensionsReady', 'Extension catalog ready')],
		['ash.workbench.extension-assets-ready', localize('startupPerformance.extensionAssetsReady', 'Extension assets ready')],
	];

	const observed = milestones.flatMap(([name, label]) => {
		const timestamp = firstMarks.get(name);
		return timestamp === undefined ? [] : [{ timestamp, label }];
	}).sort((a, b) => a.timestamp - b.timestamp);
	const rows = observed.map(({ timestamp, label }) => localize('startupPerformance.milestone', '{0} ms — {1}', Math.round(timestamp), label));
	const report = [
		localize('startupPerformance.clock', 'Times are relative to this window’s navigation start. Only observed milestones are listed.'),
		'',
		...(rows.length ? rows : [localize('startupPerformance.empty', 'No startup milestones have been recorded yet.')]),
	];
	const timings = timers.getWorkbenchContributionTimings();
	for (const [phase, label] of [
		[WorkbenchPhase.BlockStartup, localize('startupPerformance.blockStartup', 'Contributions blocking startup')],
		[WorkbenchPhase.BlockRestore, localize('startupPerformance.blockRestore', 'Contributions blocking restoration')],
	] as const) {
		const contributions = timings.filter(timing => timing.phase === phase).sort((a, b) => b.duration - a.duration);
		if (contributions.length === 0) { continue; }
		report.push('', label);
		for (const { id, duration } of contributions) {
			report.push(localize('startupPerformance.contributionDuration', '{0} ms — {1}', duration.toFixed(2), id));
		}
	}
	return report.join('\n');
}
