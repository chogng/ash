import { h } from '../../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { setupLabelHover } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
import { getChangesStatsFilesLabel } from '../../../../browser/changesStatsWidget.js';
import type { IndexRailItem, IndexRailItemRenderer } from '../../../indexRail/browser/indexRail.js';
import type { IPromptTimelineActions } from './promptTimelineRail.js';
import type { PromptTick } from './promptTimelineModel.js';

export function promptLabel(tick: PromptTick): string {
	return tick.prompt.text.replace(/\s+/gu, ' ').trim() || localize('chat.stickyScroll.emptyPrompt', 'User message');
}

/** Changes are read only for the prompts in the open list or ruler group. */
export function createPromptItem({ id, button, store, action }: IndexRailItem, actions: IPromptTimelineActions, showFiles: boolean): IndexRailItemRenderer<PromptTick> {
	const owner = button.ownerDocument;
	button.className = 'ash-prompt-timeline-jump';
	store.add(setupLabelHover(button));
	const element = h(owner, 'div', { className: 'ash-prompt-timeline-row' }, button);
	const review = action(() => { void actions.changes?.(id, 'summary')?.review(); });
	review.className = 'ash-prompt-timeline-review ash-changes-stats';
	review.title = localize('chat.promptTimeline.reviewTurnTitle', 'View turn changes');
	const added = h(owner, 'span', { className: 'ash-changes-stats-added' });
	const removed = h(owner, 'span', { className: 'ash-changes-stats-removed' });
	review.append(added, ' ', removed);
	const hovers = store.add(new DisposableStore());
	let fileKey: string | undefined;
	return {
		element,
		update(tick) {
			const label = promptLabel(tick);
			if (button.textContent !== label) button.textContent = label;
			const changes = actions.changes?.(id, showFiles ? 'files' : 'summary');
			if (changes) {
				review.setAttribute('aria-label', localize('chat.promptTimeline.reviewTurn', 'View turn changes for {0}: {1}, {2} lines added, {3} lines deleted',
					label, getChangesStatsFilesLabel(changes.files), changes.insertions, changes.deletions));
				added.textContent = `+${changes.insertions}`;
				removed.textContent = `−${changes.deletions}`;
				if (!review.parentElement) button.after(review);
			} else {
				review.remove();
			}
			if (!showFiles) return;
			const files = changes?.fileDiffs ?? [];
			const nextKey = JSON.stringify(files.map(file => [file.id, file.path]));
			if (nextKey === fileKey) return;
			fileKey = nextKey;
			hovers.clear();
			const previous = element.querySelector('details');
			if (!files.length) { previous?.remove(); return; }
			const details = previous ?? h(owner, 'details');
			details.replaceChildren(h(owner, 'summary', {}, localize('chat.promptTimeline.files', 'Changed files ({0})', files.length)));
			for (const file of files) {
				const open = action(() => { void actions.changes?.(id, 'files')?.fileDiffs.find(candidate => candidate.id === file.id)?.review(); });
				open.textContent = file.path;
				hovers.add(setupLabelHover(open));
				details.append(open);
			}
			if (!previous) element.append(details);
		},
	};
}
