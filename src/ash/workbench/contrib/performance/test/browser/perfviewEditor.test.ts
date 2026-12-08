import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { WorkbenchPhase } from '../../../../common/contributions.js';
import { formatStartupPerformance } from '../../browser/perfviewEditor.js';
import type { ITimerService } from '../../../../services/timer/browser/timerService.js';

suite('Startup Performance', () => {
	test('reports observed renderer milestones in order without exposing raw marks', () => {
		const timers: ITimerService = {
			_serviceBrand: undefined,
			getWorkbenchContributionTimings: () => [
				{ id: 'test.editor', phase: WorkbenchPhase.BlockRestore, duration: 1 },
				{ id: 'test.views', phase: WorkbenchPhase.BlockRestore, duration: 7.125 },
			],
			getPerformanceMarks: () => [
				['main', [{ name: 'ash.workbench.editor-ready', startTime: 12 }]],
				['renderer', [
					{ name: 'ash.workbench.shell-ready', startTime: 120.4 },
					{ name: 'ash.appServer.port-acquired:internal-identifier', startTime: 123 },
					{ name: 'ash.appServer.initialized', startTime: 140.7 },
					{ name: 'ash.workbench.restored', startTime: 200 },
					{ name: 'ash.appServer.initialized', startTime: 450 },
				]],
			],
		};
		assert.equal(formatStartupPerformance(timers), [
			'Times are relative to this window’s navigation start. Only observed milestones are listed.',
			'',
			'120 ms — Workbench shell ready',
			'141 ms — App Server connection initialized',
			'200 ms — Workbench restored',
			'',
			'Contributions blocking restoration',
			'7.13 ms — test.views',
			'1.00 ms — test.editor',
		].join('\n'));
	});

	test('presents an incomplete start without implying missing durations are zero', () => {
		const timers: ITimerService = {
			_serviceBrand: undefined,
			getPerformanceMarks: () => [],
			getWorkbenchContributionTimings: () => [],
		};
		assert.match(formatStartupPerformance(timers), /No startup milestones have been recorded yet/);
	});
});
