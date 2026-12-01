import { addDisposableListener, h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { restoreFocus } from '../../../../../base/browser/focus.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import './media/chatPetJumpGame.css';

export const ChatPetJumpGameFocusedContext = new RawContextKey<boolean>('chatPetJumpGameFocused', false);

const games = new WeakMap<HTMLElement, ChatPetJumpGame>();
const route = ['stone', 'stone', 'gap', 'stone', 'gap', 'stone', 'finish'] as const;

/** Owns a small turn-based puzzle, including the focus and pause lifetime of its dialog. */
export class ChatPetJumpGame extends Disposable {
	private readonly root: HTMLElement;
	private readonly tiles: readonly HTMLElement[];
	private readonly message: HTMLElement;
	private readonly pet: HTMLElement;
	private position = 0;
	private paused = false;

	static getFocusedJumpGame(element: Element): ChatPetJumpGame | undefined {
		const root = element.closest<HTMLElement>('.ash-chat-pet-jump-game');
		return root?.isConnected ? games.get(root) : undefined;
	}

	constructor(container: HTMLElement,
		@IContextKeyService contexts: IContextKeyService,
		@IAccessibleViewService accessibleViews: IAccessibleViewService,
	) {
		super();
		const document = container.ownerDocument;
		this.root = h(document, 'div', { className: 'ash-chat-pet-jump-game' });
		const board = h(document, 'div', { className: 'ash-chat-pet-jump-board' });
		board.setAttribute('aria-hidden', 'true');
		this.tiles = route.map(terrain => {
			const tile = h(document, 'div');
			tile.dataset.terrain = terrain;
			board.append(tile);
			return tile;
		});
		this.pet = h(document, 'span', { className: 'ash-chat-pet-jump-pet' });
		this.message = h(document, 'div', { className: 'ash-chat-pet-jump-status' });
		this.message.setAttribute('role', 'status');
		const actions = h(document, 'div', { className: 'ash-chat-pet-jump-actions' });
		for (const [label, run] of [
			[localize('chat.petJump.step', 'Step'), () => this.move(1)],
			[localize('chat.petJump.jump', 'Jump'), () => this.move(2)],
			[localize('chat.petJump.restart', 'Restart'), () => this.movePet(0)],
		] as const) {
			this._register(new Button(actions, {
				...defaultButtonStyles, label, presentation: 'secondary',
				onClick: () => { if (!this.paused) run(); },
			}));
		}
		this.root.append(board, this.message, actions);
		container.append(this.root);
		games.set(this.root, this);
		ChatPetJumpGameFocusedContext.bindTo(this._register(contexts.createScoped(this.root))).set(true);
		this._register(toDisposable(() => {
			games.delete(this.root);
			this.root.remove();
		}));
		this._register(addDisposableListener(this.root, 'focusin', event => {
			if (!isHTMLElement(event.target)) return;
			const hint = accessibleViews.getOpenAriaHint(AccessibilityVerbositySettingId.ChatPetJumpGame);
			if (hint) event.target.setAttribute('aria-description', hint);
			else event.target.removeAttribute('aria-description');
		}));
		this.movePet(0);
	}

	getHelp(): string {
		return localize('chat.petJump.help', 'Guide Mossball to the last tile. Step moves one tile and Jump moves two. Landing in a gap returns Mossball to the start. Tab to a move or Restart and use Enter or Space. Use {0} to review the board. The game pauses in help or in the accessible view. Escape returns to the game.', '<keybinding:editor.action.accessibleView>');
	}

	getAccessibleContent(): string {
		const tiles = route.map((terrain, index) => {
			if (index === this.position) return localize('chat.petJump.tilePet', 'Tile {0}: Mossball', index + 1);
			switch (terrain) {
				case 'gap': return localize('chat.petJump.tileGap', 'Tile {0}: Gap', index + 1);
				case 'stone': return localize('chat.petJump.tileStone', 'Tile {0}: Stone', index + 1);
				case 'finish': return localize('chat.petJump.tileFinish', 'Tile {0}: Finish', index + 1);
			}
		});
		return [this.message.textContent, ...tiles].join('\n');
	}

	pause(): void { this.paused = true; }

	resume(target: HTMLElement): void {
		if (this.isDisposed) return;
		this.paused = false;
		restoreFocus(target);
	}

	private move(distance: 1 | 2): void {
		if (this.position === route.length - 1) return;
		const destination = Math.min(this.position + distance, route.length - 1);
		if (route[destination] === 'gap') {
			this.movePet(0, localize('chat.petJump.fell', 'Mossball landed in a gap and returned to the start.'));
		} else {
			this.movePet(destination);
		}
	}

	private movePet(position: number, status?: string): void {
		this.position = position;
		this.tiles[position].append(this.pet);
		this.message.textContent = status ?? (position === route.length - 1
			? localize('chat.petJump.finished', 'Mossball reached the finish.')
			: localize('chat.petJump.position', 'Mossball is on tile {0} of {1}.', position + 1, route.length));
	}
}
