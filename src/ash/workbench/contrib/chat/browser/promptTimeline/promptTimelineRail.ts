import { localize } from '../../../../../nls.js';
import { IndexRail } from '../../../indexRail/browser/indexRail.js';
import type { ChatPromptChangeDetail, ChatTurnChanges } from '../chatResponseFileChangesService.js';
import { createPromptItem, promptLabel } from './promptTimelineCard.js';
import type { PromptTick } from './promptTimelineModel.js';

export interface IPromptTimelineActions {
	reveal(id: string): void;
	changes?(id: string, detail: ChatPromptChangeDetail): ChatTurnChanges | undefined;
}

export function createPromptTimelineRail(host: HTMLElement, actions: IPromptTimelineActions, style: 'gutter' | 'ruler'): IndexRail<PromptTick> {
	const rail = new IndexRail<PromptTick>(host, {
		label: localize('chat.promptTimeline.show', 'Show prompts'),
		getId: tick => tick.prompt.id,
		onSelect: id => actions.reveal(id),
		createItem: item => createPromptItem(item, actions, style === 'ruler'),
		...(style === 'ruler' ? {
			placement: 'ruler' as const,
			getPosition: tick => tick.position,
			getMarkLabel: (tick, count) => count === 1 ? promptLabel(tick)
				: localize('chat.promptTimeline.group', '{0} prompts starting with {1}', count, promptLabel(tick)),
		} : { placement: 'overlay' as const }),
	});
	rail.element.classList.add('ash-prompt-timeline-' + style);
	return rail;
}
