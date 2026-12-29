import { addDisposableListener } from '../../../../base/browser/dom.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import './taskBoard.css';

/** A column is a group of tasks. Rows allow a board to be split into horizontal lanes. */
export function registerBoardNavigation(board: HTMLElement): IDisposable {
	return addDisposableListener(board, 'keydown', event => {
		const card = (event.target as HTMLElement).closest<HTMLButtonElement>('.ash-task-card');
		const list = card?.closest('ul');
		if (!card || !list || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
		const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
		const siblings = [...board.querySelectorAll<HTMLButtonElement>('.ash-task-card')].filter(button => {
			const group = button.closest('ul')!;
			return horizontal ? group.dataset.row === list.dataset.row : group.dataset.column === list.dataset.column;
		});
		const index = siblings.indexOf(card);
		let next: HTMLButtonElement | undefined;
		switch (event.key) {
			case 'ArrowUp': next = siblings[index - 1]; break;
			case 'ArrowDown': next = siblings[index + 1]; break;
			case 'Home': next = siblings[0]; break;
			case 'End': next = siblings.at(-1); break;
			case 'ArrowLeft': next = siblings.slice(0, index).reverse().find(button => button.closest('ul') !== list); break;
			case 'ArrowRight': next = siblings.slice(index + 1).find(button => button.closest('ul') !== list); break;
		}
		if (next) { event.preventDefault(); next.focus(); }
	});
}
