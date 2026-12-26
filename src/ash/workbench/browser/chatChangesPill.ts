import { h } from '../../base/browser/dom.js';
import type { ActionViewItemOptions } from '../../base/browser/ui/actionbar/actionViewItems.js';
import type { Button } from '../../base/browser/ui/button/button.js';
import { appendIcon } from '../../base/browser/ui/lxicons/lxicon.js';
import type { IAction } from '../../base/common/actions.js';
import { Lxicon } from '../../base/common/lxicons.js';
import type { IObservable } from '../../base/common/observable.js';
import { localize } from '../../nls.js';
import { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import { ChangesStatsWidget, getChangesStatsFilesLabel, type IChangesStats } from './changesStatsWidget.js';
import { ChatPillActionViewItemBase } from './chatPills.js';

export interface IChatChangesStats extends IChangesStats {
	/** Some files could not be compared as text. */
	readonly partial?: boolean;
}

export const EMPTY_CHAT_CHANGES_STATS: IChatChangesStats = { files: 0, insertions: 0, deletions: 0 };

export function chatChangesStatsEqual(a: IChatChangesStats, b: IChatChangesStats): boolean {
	return a.files === b.files && a.insertions === b.insertions && a.deletions === b.deletions
		&& !!a.partial === !!b.partial;
}

/** Keeps the same counters and focus target as the change summary updates. */
export class ChatChangesPillActionViewItem extends ChatPillActionViewItemBase {
	constructor(
		action: IAction,
		options: ActionViewItemOptions,
		private readonly statistics: IObservable<IChatChangesStats>,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super(undefined, action, options);
	}

	protected override get itemModifierClass(): string { return 'ash-chat-changes-pill-item'; }
	protected override get buttonModifierClass(): string { return 'ash-chat-changes-pill'; }

	protected override renderContent(button: Button): void {
		const counts = h(button.element.ownerDocument, 'span', {
			className: 'ash-chat-changes-statistics', attributes: { 'aria-hidden': 'true' },
		});
		appendIcon(Lxicon.diffChanges, button.element);
		button.element.append(counts);
		// Clearing the summary cancels running counters instead of animating them down to zero.
		const displayed = this.statistics.map(stats => stats.files > 0 ? stats : undefined);
		this._register(this.instantiationService.createInstance(ChangesStatsWidget, counts, displayed, true));
		counts.classList.toggle('partial', this.statistics.get().partial === true);
		this._register(this.statistics.onDidChange(stats => {
			counts.classList.toggle('partial', stats.partial === true);
			this.updateTooltip();
		}));
	}

	protected override getTooltip(): string {
		return this.action.tooltip || this.getAriaLabel();
	}

	protected override getAriaLabel(): string {
		const { files, insertions, deletions, partial } = this.statistics.get();
		const added = insertions === 1
			? localize('chatChangesPill.lineAdded', '1 line added')
			: localize('chatChangesPill.linesAdded', '{0} lines added', insertions);
		const removed = deletions === 1
			? localize('chatChangesPill.lineRemoved', '1 line removed')
			: localize('chatChangesPill.linesRemoved', '{0} lines removed', deletions);
		const label = localize('chatChangesPill.ariaLabel', '{0}: {1}, {2}, {3}', this.action.label, getChangesStatsFilesLabel(files), added, removed);
		return partial ? localize('chatChangesPill.partialStatistics', '{0}. Line counts exclude files that cannot be compared as text.', label) : label;
	}
}
