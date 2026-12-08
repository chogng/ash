import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { WorkbenchPhase, type BlockingWorkbenchPhase, type WorkbenchContributionMeasurement } from '../../../common/contributions.js';

const contributionMeasurePrefix = 'ash.workbench.contribution/';

interface PerformanceMark {
	readonly name: string;
	readonly startTime: number;
}

interface WorkbenchContributionTiming {
	readonly id: string;
	readonly phase: BlockingWorkbenchPhase;
	readonly duration: number;
}

export interface ITimerService {
	readonly _serviceBrand: undefined;
	/** Returns available marks by source, in each source's own time order. */
	getPerformanceMarks(): [source: string, marks: readonly PerformanceMark[]][];
	getWorkbenchContributionTimings(): readonly WorkbenchContributionTiming[];
}

export const ITimerService = createServiceIdentifier<ITimerService>('timerService');

/** Workbench hosts measure construction in the same renderer timeline as their startup marks. */
export function measureWorkbenchContributions(timeline: Performance): WorkbenchContributionMeasurement {
	return (id, phase, create) => {
		const start = timeline.now();
		try {
			return create();
		} finally {
			timeline.measure(`${contributionMeasurePrefix}${phase}/${id}`, { start, end: timeline.now() });
		}
	};
}

/** Takes an on-demand snapshot without waiting for startup or keeping a second timeline. */
export class TimerService implements ITimerService {
	declare readonly _serviceBrand: undefined;

	constructor(@ILayoutService private readonly layoutService: ILayoutService) { }

	getPerformanceMarks(): [source: string, marks: readonly PerformanceMark[]][] {
		const owner = this.layoutService.mainContainer.ownerDocument.defaultView;
		if (!owner) { return []; }
		const marks = owner.performance.getEntriesByType('mark').map(({ name, startTime }) => ({ name, startTime }));
		return [['renderer', marks]];
	}

	getWorkbenchContributionTimings(): readonly WorkbenchContributionTiming[] {
		const entries = this.layoutService.mainContainer.ownerDocument.defaultView?.performance.getEntriesByType('measure') ?? [];
		const timings: WorkbenchContributionTiming[] = [];
		for (const entry of entries) {
			if (!entry.name.startsWith(contributionMeasurePrefix)) { continue; }
			const match = /^(1|2)\/([A-Za-z][A-Za-z0-9._-]{0,127})$/u.exec(entry.name.slice(contributionMeasurePrefix.length));
			if (!match || !Number.isFinite(entry.duration) || entry.duration < 0) { continue; }
			const phase = match[1] === '1' ? WorkbenchPhase.BlockStartup : WorkbenchPhase.BlockRestore;
			timings.push({ id: match[2]!, phase, duration: entry.duration });
		}
		return timings;
	}
}
