import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../../nls.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ColorScheme } from '../../../../../platform/theme/common/theme.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IChatWidgetService } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { AgentWindowModeContext, ChatConversationPageContext, CodeConversationPageContext, ConversationCoveredContext, SessionsPartHiddenContext } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import type { ModHomeEffect } from '../../../../../workbench/services/extensions/browser/modSurface.js';
import { ITitleService } from '../../../../../workbench/services/title/browser/titleService.js';
import { getSessionsTitlebarPart, TitlebarPart } from '../../../../browser/parts/titlebarPart.js';
import { HomeEffect } from './homeEffect.js';
import type { ModViewTargets } from '../modSurfaceService.js';

const selectedEffect = 'sessions.homeEffect.selected';
const homeContexts = [AgentWindowModeContext, ChatConversationPageContext, CodeConversationPageContext, ConversationCoveredContext, SessionsPartHiddenContext];

/** Selects and mounts one effect for the active new chat in this window. */
export class HomeEffectController extends Disposable {
	private pending = false;
	private readonly homeEffect = this._register(new MutableDisposable<HomeEffect>());
	private readonly effects = new Map<string, ModHomeEffect>();
	private readonly effectCommand = this._register(new MutableDisposable());

	constructor(
		private readonly surfaces: ModViewTargets,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@IStorageService private readonly storage: IStorageService,
		@IThemeService private readonly themes: IThemeService,
		@ILayoutService private readonly layout: ILayoutService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ITitleService private readonly titleService: ITitleService,
		@IChatWidgetService private readonly widgets: IChatWidgetService,
	) {
		super();
		this._register(surfaces.onDidChangeTargets(() => this.schedule()));
		this._register(contexts.onDidChangeContext(event => {
			if (homeContexts.some(key => event.keys.has(key.key))) this.schedule();
		}));
		this._register(storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && event.key === selectedEffect) this.schedule();
		}));
		this._register(themes.onDidColorThemeChange(() => this.schedule()));
		this._register(accessibility.onDidChangeReducedMotion(() => this.schedule()));
		this._register(toDisposable(() => this.effects.clear()));
	}

	registerHomeEffect(effect: ModHomeEffect) {
		this.effects.set(effect.key, effect);
		if (!this.effectCommand.value) {
			const pickEffect = (quickInput: IQuickInputService) => this.pickHomeEffect(quickInput);
			this.effectCommand.value = registerAction2(class extends Action2 {
				constructor() {
					super({ id: 'sessions.selectHomeEffect', title: localize2('sessions.homeEffect.select', 'Select New Chat Effect'), f1: true });
				}
				run(accessor: ServicesAccessor) { return pickEffect(accessor.get(IQuickInputService)); }
			});
		}
		this.schedule();
		return toDisposable(() => {
			if (this.effects.get(effect.key) !== effect) return;
			this.effects.delete(effect.key);
			if (!this.effects.size) this.effectCommand.clear();
			if (this.homeEffect.value?.provider === effect) this.homeEffect.clear();
			this.schedule();
		});
	}

	// A window leases its animation budget to one provider at a time. An absent
	// choice falls back without overwriting the user's preference during reload.
	private selectedHomeEffect(): ModHomeEffect | undefined {
		const key = this.storage.get(selectedEffect, StorageScope.PROFILE);
		return (key && this.effects.get(key)) || this.effects.values().next().value;
	}

	private async pickHomeEffect(quickInput: IQuickInputService): Promise<void> {
		const selected = this.selectedHomeEffect();
		const items = Array.from(this.effects.values(), effect => ({
			effect, label: effect.label, description: selected === effect ? localize('sessions.homeEffect.current', 'Current') : undefined,
		}));
		const choice = await quickInput.pick(items, { placeHolder: localize('sessions.homeEffect.select', 'Select New Chat Effect') });
		if (!choice || this.effects.get(choice.effect.key) !== choice.effect) return;
		this.storage.store(selectedEffect, choice.effect.key, StorageScope.PROFILE, StorageTarget.USER);
		this.storage.store(HomeEffect.preferenceKey(choice.effect), true, StorageScope.PROFILE, StorageTarget.USER);
	}

	private schedule(): void {
		if (!this.effects.size || this.pending || this.isDisposed) return;
		this.pending = true;
		queueMicrotask(() => {
			this.pending = false;
			if (!this.isDisposed) this.render();
		});
	}

	private render(): void {
		const scheme = this.themes.getColorTheme().colorScheme;
		const root = this.layout.mainContainer;
		const active = this.surfaces.activeTarget;
		const provider = this.selectedHomeEffect();
		const home = provider && active?.draft && (scheme === ColorScheme.Light || scheme === ColorScheme.Dark)
			&& (this.contexts.getValue(ChatConversationPageContext.key) || this.contexts.getValue(CodeConversationPageContext.key))
			&& !this.contexts.getValue(ConversationCoveredContext.key) && !this.contexts.getValue(SessionsPartHiddenContext.key) ? active.slot : undefined;
		const card = home?.querySelector<HTMLElement>('.ash-sessions-chat-input-card');
		if (!provider || !home || !card || !root.contains(home)) this.homeEffect.clear();
		else {
			if (this.homeEffect.value?.card !== card || this.homeEffect.value.provider !== provider) {
				this.homeEffect.clear();
				const editor = this.widgets.getAllWidgets().find(widget => widget.input.composerForm === card)?.inputEditor;
				const titlebar = getSessionsTitlebarPart(this.titleService, root);
				if (!(titlebar instanceof TitlebarPart)) return;
				this.homeEffect.value = this.instantiation.createInstance(HomeEffect, provider, home, card, titlebar, editor);
			}
			this.homeEffect.value.update(scheme === ColorScheme.Dark, this.accessibility.isMotionReduced());
		}
	}
}
