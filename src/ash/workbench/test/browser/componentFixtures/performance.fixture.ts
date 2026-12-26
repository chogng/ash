import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { ProgressBar } from '../../../../base/browser/ui/progressbar/progressbar.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, observableValue } from '../../../../base/common/observable.js';
import { defaultButtonStyles, defaultInputBoxStyles, defaultProgressBarStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { defineComponentFixture, defineThemedFixtureGroup } from './fixtureUtils.js';

export default defineThemedFixtureGroup({ path: 'performance/' }, {
	StreamingLab: defineComponentFixture({
		source: 'src/ash/base/common/observable.ts',
		description: 'Type while 32 background models and one visible model receive 120 updates each. Only the visible model should write to the DOM. This is a browser workload with synthetic data.',
		keyboard: 'Enter starts the run and focuses the draft. A second run keeps the text.',
		render: ({ container, disposableStore }) => {
			const doc = container.ownerDocument;
			const win = doc.defaultView!;
			Object.assign(container.style, { display: 'grid', gap: 'var(--ash-spacing-size120)' });
			const input = disposableStore.add(new InputBox(container, { inputBoxStyles: defaultInputBoxStyles, ariaLabel: 'Draft', placeholder: 'Type during the run' }));
			const progress = disposableStore.add(new ProgressBar(container, defaultProgressBarStyles));
			progress.element.setAttribute('aria-label', 'Stream progress');
			progress.value = 0;
			const start = disposableStore.add(new Button(container, { ...defaultButtonStyles, label: 'Run workload', presentation: 'primary' }));
			start.element.style.justifySelf = 'start';
			const output = h(doc, 'output', 'Ready');
			output.style.display = 'block';
			container.append(output);
			const run = disposableStore.add(new DisposableStore());
			disposableStore.add(start.onDidClick(() => {
				start.enabled = false;
				input.focus();
				output.value = 'Measuring frame intervals…';
				const sessions = Array.from({ length: 33 }, (_, index) => observableValue('session-' + index, 0));
				const selected = observableValue('selected', sessions[0]);
				const intervals: number[] = [];
				let writes = 0;
				run.add(autorun(reader => {
					const value = selected.read(reader).read(reader);
					progress.value = value / 120;
					if (value) writes++;
				}));
				let last: number | undefined;
				const update = (time: number) => {
					if (last !== undefined) intervals.push(time - last);
					last = time;
					if (intervals.length < 120) {
						for (const session of sessions) session.set(intervals.length + 1);
						frame = win.requestAnimationFrame(update);
						return;
					}
					run.clear();
					sessions[0].set(0);
					intervals.sort((a, b) => a - b);
					const p95 = intervals[Math.ceil(intervals.length * 0.95) - 1];
					output.value = 'Frame P95 ' + p95.toFixed(1) + ' ms · ' + writes + ' visible updates · 3,840 background updates';
					start.enabled = true;
				};
				let frame = win.requestAnimationFrame(update);
				run.add(toDisposable(() => win.cancelAnimationFrame(frame)));
			}));
			return [container];
		},
	}),
});
