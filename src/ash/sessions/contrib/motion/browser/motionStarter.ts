import './motionStarter.css';
import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { Button, setButtonPressed } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ArtifactContextMenu } from '../../artifact/browser/artifactContextMenu.js';
import { loadCanvasRuntime } from '../../canvas/common/engine/canvasRuntime.js';
import { motionSizes, type MotionRatio } from '../common/motion.js';
import { createMotionCover, motionTemplates, type MotionBrief, type MotionSound } from '../common/motionTemplates.js';
import { MotionRenderer } from './motionRenderer.js';
import { sceneLength } from './motionStrip.js';

interface StarterOptions {
	prompt?(next: string, prefixes: readonly string[]): void;
	create?(brief: MotionBrief): void;
}

/** The centered example is only a preview until a person chooses it. Overrides survive template changes. */
export class MotionStarter extends Disposable {
	readonly element: HTMLElement;
	private readonly templates = motionTemplates();
	private readonly cards: { button: HTMLButtonElement; label: HTMLElement; dot: HTMLButtonElement; placeholder: HTMLCanvasElement; art?: MotionRenderer; }[];
	private readonly pause: Button;
	private readonly settings: Button;
	private readonly useTemplate?: Button;
	private readonly menu: ArtifactContextMenu;
	private front = 2;
	private chosen: number | undefined;
	private seconds: number | undefined;
	private sound: MotionSound | undefined;
	private ratio: MotionRatio = '16:9';
	private paused: boolean;
	private animation: number | undefined;
	private visible = true;

	constructor(doc: Document, services: IInstantiationService, private readonly options: StarterOptions) {
		super();
		this.element = h(doc, 'section', { className: 'ash-motion-starter' });
		this.menu = this._register(services.createInstance(ArtifactContextMenu, { getActionsContext: () => this }));
		const win = getWindow(this.element);
		const accessibility = services.get(IAccessibilityService);
		this.paused = accessibility.isMotionReduced();
		const heading = h(doc, 'h2', {}, localize('sessions.motion.question', 'What do you want to make?'));
		const fan = h(doc, 'div', { className: 'ash-motion-fan', attributes: { role: 'group', 'aria-label': localize('sessions.motion.ideas', 'Video ideas') } });
		const dots = h(doc, 'div', { className: 'ash-motion-dots' });
		this.element.append(heading, fan, dots);
		this.cards = this.templates.map((template, index) => {
			const placeholder = doc.createElement('canvas');
			placeholder.width = 480;
			placeholder.height = 270;
			const label = h(doc, 'span');
			const badge = h(doc, 'b', { attributes: { 'aria-hidden': 'true' } });
			appendIcon(Lxicon.check, badge);
			const button = h(doc, 'button', {
				className: 'ash-motion-template', attributes: { type: 'button', 'aria-label': template.label },
			}, placeholder, label, badge);
			const dot = h(doc, 'button', { attributes: { type: 'button', 'aria-label': localize('sessions.motion.previewTemplate', 'Preview {0}', template.label) } });
			this._register(addDisposableListener(button, 'click', () => this.choose(index, true)));
			this._register(addDisposableListener(dot, 'click', () => this.choose(index, false)));
			fan.append(button);
			dots.append(dot);
			return { button, label, dot, placeholder };
		});
		void loadCanvasRuntime().then(() => {
			if (this.isDisposed) return;
			for (let i = 0; i < this.templates.length; i++) {
				const frame = createMotionCover(this.templates[i]);
				const art = this._register(new MotionRenderer(doc, frame, frame, new Map(), 480));
				const card = this.cards[i];
				card.placeholder.replaceWith(art.element);
				card.art = art;
				art.sample(0);
			}
			this.updateAnimation();
		}, error => { if (!this.isDisposed) onUnexpectedError(error); });
		this._register(addDisposableListener(fan, 'keydown', event => {
			if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
			event.preventDefault();
			event.stopPropagation();
			this.choose(this.front + (event.key === 'ArrowRight' ? 1 : -1), false);
			this.cards[this.front].button.focus({ preventScroll: true });
		}));
		let manuallyPaused = false;
		this.pause = this._register(new Button(dots, {
			...defaultButtonStyles, presentation: 'quiet', size: 'small', iconOnly: true, label: '',
			onClick: () => {
				manuallyPaused = !this.paused;
				this.paused = manuallyPaused;
				this.updateAnimation();
			},
		}));
		this._register(accessibility.onDidChangeReducedMotion(() => {
			this.paused = manuallyPaused || accessibility.isMotionReduced();
			this.updateAnimation();
		}));
		const controls = h(doc, 'div', { className: 'ash-motion-brief' });
		this.element.append(controls);
		this.settings = this._register(new Button(controls, {
			...defaultButtonStyles, presentation: 'quiet', size: 'small', icon: Lxicon.settings,
			label: this.ratio, ariaLabel: localize('sessions.motion.settings', 'Video settings'),
			onClick: () => this.openSettings(),
		}));
		this.settings.element.setAttribute('aria-haspopup', 'menu');
		if (options.create) {
			this.useTemplate = this._register(new Button(controls, {
				...defaultButtonStyles, presentation: options.prompt ? 'secondary' : 'primary', size: 'small', label: localize('sessions.motion.useTemplate', 'Use template'),
				onClick: () => options.create?.(this.brief),
			}));
		}
		if (win.IntersectionObserver) {
			const observer = new win.IntersectionObserver(entries => {
				this.visible = entries.some(entry => entry.isIntersecting);
				this.updateAnimation();
			});
			observer.observe(this.element);
			this._register(toDisposable(() => observer.disconnect()));
		}
		this._register(addDisposableListener(doc, 'visibilitychange', () => this.updateAnimation()));
		this._register(toDisposable(() => {
			if (this.animation !== undefined) win.cancelAnimationFrame(this.animation);
			this.element.remove();
		}));
		this.choose(this.front, false);
	}

	private get brief(): MotionBrief {
		const template = this.templates[this.chosen ?? this.front];
		return { template, seconds: this.seconds ?? template.seconds, ratio: this.ratio, sound: this.sound ?? template.sound };
	}

	get instruction(): string {
		const { template, ratio } = this.brief;
		const size = motionSizes[ratio];
		const preferences = [
			`${ratio} (${size.width} by ${size.height})`,
			this.chosen !== undefined ? template.label : undefined,
			this.seconds || this.chosen !== undefined ? `${this.brief.seconds} seconds` : undefined,
			this.sound || this.chosen !== undefined ? `${this.brief.sound} direction` : undefined,
		];
		return `Motion preferences: ${preferences.filter(Boolean).join(', ')}. Follow explicit wording in the request first.`;
	}

	private choose(index: number, select: boolean): void {
		const count = this.cards.length;
		this.front = (index + count) % count;
		if (select || !this.options.prompt) this.chosen = this.front;
		if (this.useTemplate) this.useTemplate.hidden = this.chosen !== this.front;
		this.cards.forEach(({ button, label, dot, art }, i) => {
			const offset = (i - this.front + count + 2) % count - 2;
			button.dataset.offset = String(offset);
			button.inert = Math.abs(offset) > 1;
			button.tabIndex = offset ? -1 : 0;
			setButtonPressed(button, i === this.chosen && !!this.options.prompt);
			label.textContent = offset === 0 ? this.templates[i].label : this.templates[i].short;
			dot.setAttribute('aria-current', String(i === this.front));
			art?.sample(0);
		});
		this.updateSettings();
		this.updateAnimation();
		if (select) this.options.prompt?.(this.templates[this.front].prompt, this.templates.map(item => item.prompt));
	}

	private updateAnimation(): void {
		const win = getWindow(this.element);
		if (this.animation !== undefined) win.cancelAnimationFrame(this.animation);
		this.animation = undefined;
		this.pause.icon = this.paused ? Lxicon.play : Lxicon.pause;
		this.pause.label = this.paused ? localize('sessions.motion.playSamples', 'Play samples') : localize('sessions.motion.pauseSamples', 'Pause samples');
		if (this.isDisposed || this.paused || !this.visible || this.element.ownerDocument.hidden) return;
		const start = win.performance.now();
		const tick = (now: number): void => {
			if (this.isDisposed) return;
			this.cards[this.front].art?.sample(now - start);
			this.animation = win.requestAnimationFrame(tick);
		};
		this.animation = win.requestAnimationFrame(tick);
	}

	private soundLabel(sound: MotionSound): string {
		return sound === 'voiceover' ? localize('sessions.motion.voiceover', 'Voiceover') : localize('sessions.motion.music', 'Music');
	}

	private updateSettings(): void {
		this.settings.label = [
			this.ratio,
			this.chosen !== undefined || this.seconds ? sceneLength(this.brief.seconds * 1000) : undefined,
			this.options.prompt && (this.sound || this.chosen !== undefined) ? this.soundLabel(this.brief.sound!) : undefined,
		].filter(Boolean).join(' · ');
	}

	private openSettings(): void {
		const auto = localize('sessions.motion.auto', 'Auto');
		const choice = (id: string, label: string, checked: boolean, apply: () => void): IAction => ({
			id: 'sessions.motion.option.' + id, label, checked, tooltip: '', enabled: true,
			run: () => { if (!this.isDisposed) { apply(); this.updateSettings(); } },
		});
		const actions: IAction[] = [
			new SubmenuAction('sessions.motion.ratio', localize('sessions.motion.aspect', 'Aspect ratio'),
				(Object.keys(motionSizes) as MotionRatio[]).map(id => choice(id, id, id === this.ratio, () => this.ratio = id))),
			new SubmenuAction('sessions.motion.length', localize('sessions.motion.length', 'Length'), [
				choice('autoLength', auto, this.seconds === undefined, () => this.seconds = undefined),
				...[5, 10, 15, 20, 30, 45, 60].map(value => choice(String(value), sceneLength(value * 1000), value === this.seconds, () => this.seconds = value)),
			]),
		];
		if (this.options.prompt) actions.push(new SubmenuAction('sessions.motion.sound', localize('sessions.motion.sound', 'Sound'), [
			choice('autoSound', auto, this.sound === undefined, () => this.sound = undefined),
			...(['voiceover', 'music'] as const).map(value => choice(value, this.soundLabel(value), this.sound === value, () => this.sound = value)),
		]));
		this.menu.show({ anchor: this.settings.element, actions, restoreFocus: () => this.settings.element.focus() });
	}
}
