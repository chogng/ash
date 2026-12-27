import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize, localize2 } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IExtensionResourceLoaderService } from '../../../../platform/extensionResourceLoader/common/extensionResourceLoader.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProjectService, type ProjectSummary } from '../../../../platform/projects/common/projectService.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ColorScheme } from '../../../../platform/theme/common/theme.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import type { SlashCommandValues } from '../../../../workbench/contrib/chat/common/slashCommandParameters.js';
import { IChatSlashCommandService } from '../../../../workbench/contrib/chat/common/participants/chatSlashCommands.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { AgentWindowModeContext, ChatConversationPageContext, CodeConversationPageContext, ConversationCoveredContext, SessionsPartHiddenContext, SessionsSettingsVisibleContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { modsExtensionPoint, type ExtensionModContribution, type ExtensionScene } from '../../../../workbench/services/extensions/common/extensionManifest.js';
import { IExtensionService } from '../../../../workbench/services/extensions/common/extensionService.js';
import type { IModSurfaceService, ModHomeEffect, ModPlacement, ModSlotMount } from '../../../../workbench/services/extensions/browser/modSurface.js';
import type { ISessionGridPane } from '../../../../workbench/services/sessions/browser/sessionGridPane.js';
import { ISessionsPartService } from '../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { SessionsConfiguration } from '../../../../workbench/services/sessions/common/configuration.js';
import { ITitleService } from '../../../../workbench/services/title/browser/titleService.js';
import { getSessionsTitlebarPart } from '../../../browser/parts/titlebarPart.js';
import { HomeEffect } from './homeEffect.js';
import { SceneGallery, type GalleryScene, type ThemeChange } from './sceneGallery.js';
import { showModBand } from './composerBand.js';
import { ModSlots } from './modSlots.js';
import { SceneBackdrop } from './sceneBackdrop.js';
import { encodeScene, normalizeThemeName, recipeId, resolveScene, resolveThemeCommand, selectScene, storedRecipe, storedScene, ThemeLibrary, themeParameters, type SceneSelection } from './themeCatalog.js';
import { parseThemeRecipe, validThemeName, type ThemeArtwork, type ThemeRecipe, type ThemeScope } from './themeRecipe.js';

const prefix = 'sessions.scene.';
const selectedEffect = 'sessions.homeEffect.selected';
const defaults = SessionsConfiguration.conversationScene;
const homeContexts = [ChatConversationPageContext, CodeConversationPageContext, ConversationCoveredContext, SessionsPartHiddenContext, SessionsSettingsVisibleContext];

function draftId(scene: ExtensionScene): string {
	return recipeId({ version: 1, name: scene.label.trim(), scope: 'global', coverage: scene.coverage, ...scene.art! });
}

interface InstalledScene {
	readonly id: string;
	readonly extensionId: string;
	readonly modId: string;
	readonly scene: ExtensionScene;
}

interface Target {
	readonly slot: HTMLElement;
	readonly session?: string;
	readonly thread?: string;
	readonly project?: string;
	readonly draft?: string;
}

interface Browse {
	readonly placement?: ModPlacement;
	readonly title: string;
	readonly command?: string;
	readonly query?: string;
	readonly direct?: SlashCommandValues;
	readonly installed?: readonly InstalledScene[];
	readonly draft?: ExtensionModContribution;
}

/** Owns composer placements, preview and persistence in the Agent Window. */
export class ConversationScenes extends Disposable implements IModSurfaceService {
	private readonly scenes = new Map<string, InstalledScene>();
	private readonly mounted = new Map<HTMLElement, { scene: InstalledScene | string; backdrop: SceneBackdrop; }>();
	private readonly inherited = new Set<HTMLElement>();
	private readonly library: ThemeLibrary;
	private projectList: readonly ProjectSummary[] = [];
	private readonly failed = new Set<InstalledScene>();
	private memberships = new Map<string, string>();
	private projectRevision = 0;
	private pending = false;
	private picker?: { hide(): void; };
	private readonly commands = this._register(new DisposableStore());
	private catalogRevision = 0;
	private preview?: SceneSelection;
	private pickerTarget?: Target;
	private surfaceTarget?: Target;
	private readonly surfaces = this._register(new ModSlots());
	private readonly homeEffect = this._register(new MutableDisposable<HomeEffect>());
	private readonly effects = new Map<string, ModHomeEffect>();
	private readonly effectCommand = this._register(new MutableDisposable());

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
		using lifetime = new DisposableStore();
		const picker = lifetime.add(quickInput.createQuickPick<IQuickPickItem & { effect: ModHomeEffect; }>());
		picker.placeholder = picker.ariaLabel = localize('sessions.homeEffect.select', 'Select New Chat Effect');
		const selected = this.selectedHomeEffect();
		picker.items = Array.from(this.effects.values(), effect => ({
			effect, label: effect.label, description: selected === effect ? localize('sessions.homeEffect.current', 'Current') : undefined,
		}));
		await new Promise<void>(resolve => {
			lifetime.add(picker.onDidHide(() => resolve()));
			lifetime.add(picker.onDidAccept(() => {
				const effect = picker.selectedItems[0]?.effect;
				if (effect && this.effects.get(effect.key) === effect) {
					this.storage.store(selectedEffect, effect.key, StorageScope.PROFILE, StorageTarget.USER);
					this.storage.store(HomeEffect.preferenceKey(effect), true, StorageScope.PROFILE, StorageTarget.USER);
				}
				picker.hide();
			}));
			picker.show();
		});
	}

	get slots() { return this.surfaces.names; }
	registerSlot(name: `host.${string}`, mount: ModSlotMount) { return this.surfaces.registerSlot(name, mount); }

	constructor(
		@IExtensionService private readonly extensions: IExtensionService,
		@IExtensionResourceLoaderService private readonly resources: IExtensionResourceLoaderService,
		@ISessionsService private readonly views: ISessionsService,
		@ISessionsPartService private readonly part: ISessionsPartService,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@IProjectService private readonly projects: IProjectService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@IDialogService private readonly dialogs: IDialogService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IStorageService private readonly storage: IStorageService,
		@IThemeService private readonly themes: IThemeService,
		@ILayoutService private readonly layout: ILayoutService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
		@INotificationService private readonly notifications: INotificationService,
		@IChatSlashCommandService private readonly slash: IChatSlashCommandService,
		@ITitleService private readonly titleService: ITitleService,
		@IChatWidgetService private readonly widgets: IChatWidgetService,
	) {
		super();
		this.library = new ThemeLibrary(storage);
		const dismiss = () => {
			this.surfaces.clear();
			this.picker?.hide();
		};
		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({ id: 'sessions.dismissModViews', title: localize2('sessions.mod.dismiss', 'Dismiss Mod Views'), f1: true });
			}
			run() { dismiss(); }
		}));
		const browse = (direct?: SlashCommandValues) => this.choose({ title: localize('sessions.scene.backgrounds', 'Animated backgrounds'), direct });
		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({ id: 'sessions.browseConversationScenes', title: localize2('sessions.scene.browse', 'Browse Animated Themes'), f1: true });
			}
			run() { return browse(); }
		}));
		let projectChoices: Promise<readonly string[]> | undefined;
		this._register(projects.onDidChange(() => { projectChoices = undefined; }));
		this._register(slash.registerSlashCommand({
			parameters: themeParameters(
				() => [...this.library.read().map(theme => theme.name), ...Array.from(this.scenes.values(), item => item.scene.label), 'off', 'inherit'],
				() => projectChoices ??= projects.list(this.mode).then(list => list.filter(project => !project.archived).map(project => project.name)).catch(() => {
					projectChoices = undefined;
					return [];
				}),
			),
			command: 'theme', detail: localize('sessions.scene.browse', 'Browse Animated Themes'),
			argumentHint: localize('sessions.scene.arguments', '[theme] [--project "name"] [--mode chat|code] [--coverage content|window|default]'), ui: { runOnAccept: true },
		}, (args, _resource, _options, params) => browse(args.trim() ? params : undefined)));
		this._register(toDisposable(() => {
			this.picker?.hide();
			for (const { backdrop } of this.mounted.values()) backdrop.dispose();
			this.mounted.clear();
			for (const slot of this.inherited) slot.classList.remove('ash-inherit-window-scene');
			this.inherited.clear();
		}));
		this._register(extensions.onDidChange(() => this.refreshScenes()));
		this._register(configuration.onDidChangeConfiguration(e => { if (e.affectsConfiguration(defaults)) this.schedule(); }));
		this._register(storage.onDidChangeValue(e => {
			if (e.scope !== StorageScope.PROFILE) return;
			if (e.external && ThemeLibrary.isEntry(e.key)) this.picker?.hide();
			if (e.key === selectedEffect) this.schedule();
			if (!e.key.startsWith(prefix)) return;
			if (e.external && e.key.startsWith(prefix + 'project')) void this.refreshProjects();
			this.schedule();
		}));
		this._register(themes.onDidColorThemeChange(() => this.schedule()));
		this._register(accessibility.onDidChangeReducedMotion(() => this.schedule()));
		this._register(projects.onDidChange(() => { if (this.hasProjectScenes() || this.picker) void this.refreshProjects(); }));
		this._register(contexts.onDidChangeContext(event => {
			if (event.keys.has(AgentWindowModeContext.key)) {
				projectChoices = undefined;
				this.projectRevision++;
				this.projectList = [];
				this.memberships.clear();
				if (this.hasProjectScenes() || this.picker) void this.refreshProjects();
				this.picker?.hide();
			} else if (!this.effects.size || !homeContexts.some(key => event.keys.has(key.key))) return;
			this.schedule();
		}));
		this._register(autorun(reader => {
			views.activePane.read(reader);
			for (const pane of views.panes.read(reader)) pane.selection.read(reader);
			this.schedule();
		}));
		this.refreshScenes();
		if (this.hasProjectScenes()) void this.refreshProjects();
	}

	private refreshScenes(): void {
		this.surfaces.clear();
		this.surfaceTarget = undefined;
		this.picker?.hide();
		this.catalogRevision++;
		this.commands.clear();
		this.failed.clear();
		this.scenes.clear();
		for (const { description, value } of this.extensions.getExtensionPointContributions<readonly ExtensionModContribution[]>(modsExtensionPoint.name)) {
			for (const mod of value) {
				const installed: InstalledScene[] = [];
				for (const scene of mod.scenes) {
					const id = [description.sourceKind, description.id, mod.id, scene.id].join('/');
					const entry = { id, extensionId: description.id, modId: mod.id, scene };
					this.scenes.set(id, entry);
					installed.push(entry);
				}
				const gallery = mod.gallery;
				if (!gallery || this.slash.getCommands().some(c => c.command === gallery.command || c.aliases?.includes(gallery.command))) continue;
				this.commands.add(this.slash.registerSlashCommand({
					command: gallery.command, detail: gallery.title, ui: { runOnAccept: true },
					parameters: [{ name: 'theme', rest: true, choices: installed.map(item => item.scene.label) }],
				}, async (_args, _resource, _options, params) => {
					const query = params?.theme ?? '';
					await this.choose({ title: gallery.title, command: gallery.command, installed, query: query === 'list' ? '' : query });
				}));
			}
		}
		this.schedule();
	}

	private hasProjectScenes(): boolean {
		return this.storage.keys(StorageScope.PROFILE, StorageTarget.USER).some(key => key.startsWith(prefix + 'project'));
	}

	private async refreshProjects(): Promise<void> {
		const revision = ++this.projectRevision;
		try {
			const projects = await this.projects.list(this.mode);
			if (this.isDisposed || revision !== this.projectRevision) return;
			const memberships = new Map<string, string>();
			for (const project of projects) {
				if (project.archived) continue;
				for (const id of project.sessionIds ?? []) {
					memberships.set(id, memberships.has(id) ? '' : project.id);
				}
			}
			this.projectList = projects;
			this.memberships = memberships;
		} catch {
			if (revision !== this.projectRevision) return;
			this.projectList = [];
			this.memberships.clear();
		}
		this.schedule();
	}

	private target(pane: ISessionGridPane | undefined): Target | undefined {
		if (!pane) return undefined;
		const slot = this.part.getViewOfPane(pane)?.element;
		if (!slot) return undefined;
		const selection = pane.selection.get();
		if (selection?.kind === 'untitled') {
			return { slot, draft: selection.session.untitledSessionId, project: selection.session.projectId };
		}
		if (selection?.kind === 'session') {
			const session = selection.active.session.sessionId;
			return { slot, session, thread: selection.active.threadId, project: this.memberships.get(session) || undefined };
		}
		return { slot };
	}

	private get mode(): 'chat' | 'code' {
		return this.contexts.getValue(AgentWindowModeContext.key) === 'code' ? 'code' : 'chat';
	}

	private read(scope: ThemeScope, project?: string): SceneSelection | undefined {
		if (scope.startsWith('project') && !project) return undefined;
		const raw = scope === 'global' ? this.configuration.getValue<string>(defaults)
			: this.storage.get(prefix + (scope.startsWith('project') ? scope + '.' + project : scope), StorageScope.PROFILE);
		return storedScene(raw);
	}

	private async apply(scope: ThemeScope, project: string | undefined, selection: SceneSelection | undefined): Promise<void> {
		const value = selection && encodeScene(selection);
		if (scope === 'global') {
			// A confirmed global choice belongs to the profile even if another pane takes focus during the write.
			await this.configuration.updateValue(defaults, value ?? '', ConfigurationTarget.USER_LOCAL);
			return;
		}
		if (scope.startsWith('project') && !project) return;
		const key = prefix + (scope.startsWith('project') ? scope + '.' + project : scope);
		if (value === undefined) this.storage.remove(key, StorageScope.PROFILE);
		else this.storage.store(key, value, StorageScope.PROFILE, StorageTarget.USER);
	}

	private effective(project?: string): SceneSelection {
		return resolveScene(this.read(`project-${this.mode}`, project) ?? this.read('project', project), this.read(this.mode), this.read('global') ?? { id: '' });
	}

	// Wait for SessionsService to reconcile the grid before looking up each pane's current DOM.
	private schedule(): void {
		if (this.pending || this.isDisposed) return;
		this.pending = true;
		queueMicrotask(() => {
			this.pending = false;
			if (!this.isDisposed) this.render();
		});
	}

	private render(): void {
		if (this.picker && !this.sameTarget(this.pickerTarget)) this.picker.hide();
		if (this.surfaceTarget && !this.sameTarget(this.surfaceTarget)) {
			this.surfaces.clear();
			this.surfaceTarget = undefined;
		}
		const scheme = this.themes.getColorTheme().colorScheme;
		const desired = new Map<HTMLElement, InstalledScene | string>();
		const inherited = new Set<HTMLElement>();
		const root = this.layout.mainContainer;
		const active = this.target(this.views.activePane.get());
		const provider = this.selectedHomeEffect();
		const home = provider && active?.draft && (scheme === ColorScheme.Light || scheme === ColorScheme.Dark)
			&& (this.contexts.getValue(ChatConversationPageContext.key) || this.contexts.getValue(CodeConversationPageContext.key))
			&& !this.contexts.getValue(ConversationCoveredContext.key) && !this.contexts.getValue(SessionsPartHiddenContext.key)
			&& !this.contexts.getValue(SessionsSettingsVisibleContext.key) ? active.slot : undefined;
		const card = home?.querySelector<HTMLElement>('.ash-sessions-chat-input-card');
		if (!provider || !home || !card || !root.contains(home)) this.homeEffect.clear();
		else {
			if (this.homeEffect.value?.card !== card || this.homeEffect.value.provider !== provider) {
				this.homeEffect.clear();
				const editor = this.widgets.getAllWidgets().find(widget => widget.input.composerForm === card)?.inputEditor;
				this.homeEffect.value = new HomeEffect(provider, home, card, getSessionsTitlebarPart(this.titleService, root), this.storage, this.notifications, editor);
			}
			this.homeEffect.value.update(scheme === ColorScheme.Dark, this.accessibility.isMotionReduced());
		}
		const collect = (slot: HTMLElement, id: string) => {
			const installed = this.scenes.get(id);
			if (installed && !this.failed.has(installed)) desired.set(slot, installed);
			else if (storedRecipe(id)) desired.set(slot, id);
		};
		if (scheme === ColorScheme.Light || scheme === ColorScheme.Dark) {
			// Only the focused pane can extend its scene underneath the window chrome.
			const coversWindow = ({ id, coverage }: SceneSelection) =>
				(coverage ?? this.scenes.get(id)?.scene.coverage ?? storedRecipe(id)?.coverage) === 'window';
			const focused = this.preview ?? this.effective(active?.project);
			if (coversWindow(focused)) collect(root, focused.id);
			for (const pane of this.views.panes.get()) {
				const target = this.target(pane);
				if (!target) continue;
				const selection = target.slot === active?.slot ? focused : this.effective(target.project);
				if (desired.has(root) && selection.id === focused.id && coversWindow(selection)) inherited.add(target.slot);
				else collect(target.slot, selection.id);
			}
		}
		for (const slot of this.inherited) {
			if (!inherited.has(slot)) {
				slot.classList.remove('ash-inherit-window-scene');
				this.inherited.delete(slot);
			}
		}
		for (const slot of inherited) {
			slot.classList.add('ash-inherit-window-scene');
			this.inherited.add(slot);
		}
		for (const [slot, entry] of this.mounted) {
			if (entry.scene === desired.get(slot)) continue;
			entry.backdrop.dispose();
			this.mounted.delete(slot);
		}
		for (const [slot, scene] of desired) {
			let entry = this.mounted.get(slot);
			if (!entry) {
				const backdrop = new SceneBackdrop(slot);
				entry = { scene, backdrop };
				this.mounted.set(slot, entry);
				if (typeof scene === 'string') {
					backdrop.setReducedMotion(this.accessibility.isMotionReduced());
					backdrop.showTheme(storedRecipe(scene)!);
					continue;
				}
				const generation = this.extensions.currentCatalog.generation;
				void backdrop.show(scene.scene, path => this.resources.readExtensionResourceBytes({ generation, extensionId: scene.extensionId, path })).catch(() => {
					if (backdrop.isDisposed) return;
					backdrop.dispose();
					this.mounted.delete(slot);
					if (this.failed.has(scene)) return;
					this.failed.add(scene);
					this.notifications.warn(localize('sessions.scene.failed', 'Could not load {0}. Check the scene files in {1}.', scene.scene.label, scene.extensionId));
				});
			}
			entry.backdrop.setReducedMotion(this.accessibility.isMotionReduced());
		}
	}

	private sameTarget(target: Target | undefined): boolean {
		const current = this.target(this.views.activePane.get());
		return current?.slot === target?.slot && current?.session === target?.session && current?.thread === target?.thread
			&& current?.draft === target?.draft && current?.project === target?.project;
	}

	/** Option previews share the card's thumbnail without mounting any of its actions. */
	renderThemeOption(value: string, document: Document, lifetime: DisposableStore): HTMLElement | undefined {
		const recipe = parseThemeRecipe(value);
		return recipe && this.themeThumbnail(recipe, document, lifetime);
	}

	private themeThumbnail(theme: ThemeArtwork, document: Document, lifetime: DisposableStore): HTMLElement {
		const image = h(document, 'div', { className: 'ash-theme-thumbnail' });
		const thumbnail = lifetime.add(new SceneBackdrop(image));
		const motion = () => thumbnail.setReducedMotion(this.accessibility.isMotionReduced());
		lifetime.add(this.accessibility.onDidChangeReducedMotion(motion));
		motion();
		thumbnail.showTheme(theme, true);
		return image;
	}

	renderThemeCard(source: string, document: Document, lifetime: DisposableStore, modDraft = false): HTMLElement | undefined {
		let draft: ExtensionModContribution | undefined;
		if (modDraft) {
			// A draft may preview inline artwork, never load files or register a command.
			try { draft = modsExtensionPoint.validate([JSON.parse(source)])[0]; } catch { return undefined; }
			if (!draft || draft.commands || !draft.scenes.length || draft.scenes.some(scene => !scene.art || !validThemeName(scene.label))) return undefined;
		}
		const recipe = draft ? undefined : parseThemeRecipe(source);
		const theme = draft ? draft.scenes[0].art : recipe;
		if (!theme) return undefined;
		if (draft) this.library.add(draft.scenes.map(draftId));
		const card = h(document, 'div', { className: 'ash-theme-card' });
		const image = this.themeThumbnail(theme, document, lifetime);
		const footer = h(document, 'div', { className: 'ash-theme-footer' });
		const name = h(document, 'strong');
		if (draft) {
			name.textContent = (draft.gallery?.title ?? draft.id) + ' · ' + draft.scenes.length;
		} else if (recipe) {
			const id = recipeId(recipe);
			const updateName = () => name.textContent = this.library.get(id)?.name ?? recipe.name;
			updateName();
			lifetime.add(this.storage.onDidChangeValue(event => {
				if (event.scope === StorageScope.PROFILE && ThemeLibrary.isEntry(event.key)) updateName();
			}));
		}
		footer.append(name);
		card.append(image, footer);
		if (draft) {
			const details = h(document, 'details', { className: 'ash-mod-source' });
			const summary = h(document, 'summary');
			summary.textContent = localize('sessions.scene.manifest', 'View Mod declaration');
			const sourceCode = h(document, 'pre');
			sourceCode.textContent = source;
			details.append(summary, sourceCode);
			card.append(details);
		}
		if (recipe) this.renderThemeActions(footer, recipe, lifetime);
		else if (draft) lifetime.add(new Button(footer, {
			label: localize('sessions.scene.browse', 'Browse Animated Themes'), presentation: 'secondary', size: 'small',
			onClick: () => void this.choose({ title: draft.gallery?.title ?? draft.id, draft }).catch(error => this.notifications.error(error)),
		}));
		return card;
	}

	private renderThemeActions(footer: HTMLElement, recipe: ThemeRecipe, lifetime: DisposableStore): void {
		const id = recipeId(recipe);
		const actions = h(footer.ownerDocument, 'div', { className: 'ash-theme-actions' });
		footer.append(actions);
		const selection = { id };
		const previewKeys = lifetime.add(new MutableDisposable());
		let original: SceneSelection | undefined;
		let saving = false;
		const controller = {
			hide: () => {
				if (this.picker !== controller) return;
				this.picker = this.pickerTarget = this.preview = undefined;
				previewKeys.clear();
				update();
				this.schedule();
			},
		};
		const start = async () => {
			if (this.picker === controller) return true;
			const pane = this.views.activePane.get();
			if (recipe.scope.startsWith('project')) await this.refreshProjects();
			if (lifetime.isDisposed || this.isDisposed || pane !== this.views.activePane.get()) return false;
			const target = this.target(pane);
			if (recipe.scope.startsWith('project') && !target?.project) {
				this.notifications.warn(localize('sessions.scene.unavailable', 'Open a chat in the project to preview its theme.'));
				return false;
			}
			this.picker?.hide();
			original = this.read(recipe.scope, target?.project);
			this.picker = controller;
			this.pickerTarget = target;
			this.preview = selection;
			previewKeys.value = addDisposableListener(footer.ownerDocument, 'keydown', event => {
				if (event.key !== 'Escape' || saving) return;
				event.preventDefault();
				event.stopPropagation();
				controller.hide();
			}, true);
			update();
			this.schedule();
			return true;
		};
		const apply = async () => {
			if (saving) return;
			saving = true;
			update();
			try {
				if (!await start() || this.picker !== controller) return;
				const project = this.pickerTarget?.project;
				const { current, save } = this.themeSettings(project);
				const latest = current(recipe.scope);
				if (!this.sameTarget(this.pickerTarget) || latest?.id !== original?.id || latest?.coverage !== original?.coverage) {
					this.notifications.warn(localize('sessions.scene.retryPreview', 'The current theme changed. Preview the theme again.'));
					return;
				}
				// Keep the preview mounted until the selected scope is committed.
				await save(recipe.scope, selection, project);
			} finally {
				saving = false;
				controller.hide();
				if (!lifetime.isDisposed) update();
			}
		};
		const applyLabel = localize('sessions.scene.applyTheme', 'Apply');
		const addLabel = localize('sessions.scene.addTheme', 'Add to themes');
		const change = lifetime.add(new Button(actions, {
			label: applyLabel, presentation: 'primary', size: 'small',
			onClick: () => void apply().catch(error => this.notifications.error(error)),
		}));
		const preview = lifetime.add(new Button(actions, {
			label: localize('sessions.scene.previewTheme', 'Preview'), presentation: 'secondary', size: 'small',
			onClick: () => {
				if (this.picker === controller) controller.hide();
				else void start().catch(error => this.notifications.error(error));
			},
		}));
		const add = lifetime.add(new Button(actions, {
			label: addLabel, presentation: 'secondary', size: 'small',
			onClick: () => {
				this.library.add([id], true);
				controller.hide();
				update();
			},
		}));
		const cancel = lifetime.add(new Button(actions, {
			label: localize('sessions.scene.cancelPreview', 'Cancel'), presentation: 'quiet', size: 'small',
			onClick: () => { controller.hide(); preview.focus(); },
		}));
		const update = () => {
			if (lifetime.isDisposed) return;
			const added = !!this.library.get(id);
			const active = this.read(recipe.scope, this.target(this.views.activePane.get())?.project)?.id === id;
			change.label = active ? localize('sessions.scene.applied', 'Applied') : applyLabel;
			change.enabled = !active;
			change.busy = saving;
			preview.enabled = !saving && !active;
			preview.checked = this.picker === controller;
			add.label = added ? localize('sessions.scene.added', 'Added') : addLabel;
			add.enabled = !saving && !added;
			cancel.enabled = !saving && this.picker === controller;
		};
		lifetime.add(this.storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && (ThemeLibrary.isEntry(event.key) || event.key.startsWith(prefix))) update();
		}));
		lifetime.add(this.configuration.onDidChangeConfiguration(e => { if (e.affectsConfiguration(defaults)) update(); }));
		lifetime.add(toDisposable(controller.hide));
		update();
	}

	private galleryItems(browse: Browse, custom: ReadonlyMap<string, string>): GalleryScene[] {
		const generation = this.extensions.currentCatalog.generation;
		const make = (scene: ExtensionScene | { id: string; label: string; art: ThemeArtwork; coverage: ThemeRecipe['coverage']; }, id: string, extensionId?: string): GalleryScene => ({
			id, key: scene.id, label: scene.label, coverage: scene.coverage,
			personal: !extensionId && !browse.placement && this.library.has(id),
			thumbnail: (host, lifetime) => {
				const backdrop = lifetime.add(new SceneBackdrop(host));
				const motion = () => backdrop.setReducedMotion(this.accessibility.isMotionReduced());
				lifetime.add(this.accessibility.onDidChangeReducedMotion(motion));
				motion();
				if (scene.art) backdrop.showTheme(scene.art, true);
				else if (extensionId && 'sprites' in scene) {
					void backdrop.show(scene, path => this.resources.readExtensionResourceBytes({ generation, extensionId, path })).catch(() => {
						if (backdrop.isDisposed) return;
						backdrop.dispose();
						host.textContent = localize('sessions.scene.noPreview', 'Preview unavailable');
					});
				}
			},
		});
		if (browse.draft) return browse.draft.scenes.map(scene => {
			const id = draftId(scene);
			return make({ ...scene, label: custom.get(id) ?? scene.label }, id);
		});
		const items = Array.from(browse.installed ?? this.scenes.values(), entry => make(entry.scene, entry.id, entry.extensionId));
		if (browse.installed) return items;
		return [...Array.from(custom, ([id, label]) => {
			const recipe = storedRecipe(id)!;
			return make({ id: label, label, art: recipe, coverage: recipe.coverage }, id);
		}), ...items];
	}

	capture(): ReturnType<IModSurfaceService['capture']> {
		const pane = this.views.activePane.get();
		const selection = pane?.selection.get();
		const revision = this.catalogRevision;
		return async placement => {
			if (this.isDisposed || placement.signal.aborted || this.views.activePane.get() !== pane
				|| pane?.selection.get() !== selection || this.catalogRevision !== revision) {
				placement.dismiss();
				return;
			}
			const { view, command, extensionId, modId } = placement;
			if (view.kind === 'scenes') {
				const installed = view.source === 'all' ? undefined : [...this.scenes.values()].filter(item => item.extensionId === extensionId && item.modId === modId);
				return this.choose({ placement, title: view.title, command, installed, query: view.query });
			}
			const target = this.target(pane);
			this.picker?.hide();
			if (view.slot && view.slot !== 'abovePrompt') {
				if (!target) { placement.dismiss(); return; }
				this.surfaceTarget = target;
				this.surfaces.show(this.layout.mainContainer, target.slot, placement);
				return;
			}
			this.surfaces.clear();
			const close = () => {
				if (this.picker !== controller) return;
				this.picker = this.pickerTarget = undefined;
				placement.signal.removeEventListener('abort', close);
				band.dispose();
				placement.dismiss();
			};
			const controller = { hide: close };
			const band = showModBand(this.layout.mainContainer, target?.slot.querySelector<HTMLElement>('.ash-chat-input-container') ?? undefined, placement, close);
			this.picker = controller;
			this.pickerTarget = target;
			placement.signal.addEventListener('abort', close);
		};
	}

	private async manageTheme(item: GalleryScene, action: 'rename' | 'delete', active: () => boolean): Promise<ThemeChange> {
		const theme = this.library.get(item.id);
		if (!theme || !active()) return;
		const unchanged = () => active() && this.library.get(item.id)?.name === theme.name;
		if (action === 'rename') {
			let value = theme.name;
			let detail: string | undefined;
			while (unchanged()) {
				const result = await this.dialogs.input({
					message: localize('sessions.scene.renameTitle', 'Rename theme'), detail,
					inputs: [{ value }], primaryButton: localize('sessions.scene.rename', 'Rename'),
				});
				if (!result.confirmed || !unchanged()) return;
				value = result.values?.[0]?.trim() ?? '';
				if (value === theme.name) return;
				if (!validThemeName(value)) {
					detail = localize('sessions.scene.invalidName', 'Enter a theme name of 1 to 40 characters.');
					continue;
				}
				const duplicate = (name: string) => normalizeThemeName(name) === normalizeThemeName(value);
				if (['off', 'inherit'].some(duplicate) || [...this.scenes.values()].some(({ scene }) => duplicate(scene.id) || duplicate(scene.label))
					|| this.library.read().some(other => other.id !== item.id && duplicate(other.name))) {
					detail = localize('sessions.scene.nameInUse', 'This name is already in use. Choose another name.');
					continue;
				}
				this.library.rename(item.id, value);
				return { name: value };
			}
			return;
		}
		const result = await this.dialogs.confirm({
			message: localize('sessions.scene.deleteTitle', 'Delete “{0}”?', theme.name),
			detail: localize('sessions.scene.deleteDetail', 'This removes the theme from your library and clears every setting that uses it. The original chat card stays available.'),
			primaryButton: localize('sessions.scene.delete', 'Delete'), destructive: true,
		});
		if (!result.confirmed || !unchanged()) return;
		if (this.read('global')?.id === item.id) await this.apply('global', undefined, undefined);
		for (const key of this.storage.keys(StorageScope.PROFILE, StorageTarget.USER)) {
			if (key.startsWith(prefix) && storedScene(this.storage.get(key, StorageScope.PROFILE))?.id === item.id) {
				this.storage.remove(key, StorageScope.PROFILE);
			}
		}
		this.library.remove(item.id);
		return { deleted: true };
	}

	private themeSettings(project?: string) {
		const scopes: { id: ThemeScope; label: string; }[] = [
			{ id: 'global', label: localize('sessions.scene.global', 'Global') },
			{ id: 'chat', label: localize('sessions.scene.chat', 'Chat') },
			{ id: 'code', label: localize('sessions.scene.code', 'Code') },
		];
		if (project) scopes.push(
			{ id: 'project', label: localize('sessions.scene.project', 'This project') },
			{ id: 'project-chat', label: localize('sessions.scene.projectChat', 'This project · Chat') },
			{ id: 'project-code', label: localize('sessions.scene.projectCode', 'This project · Code') },
		);

		const current = (scope: ThemeScope) => this.read(scope, project);
		const priority: ThemeScope[] = [`project-${this.mode}`, 'project', this.mode, 'global'];
		const activeScope = priority.find(level => current(level) !== undefined) ?? 'global';
		const save = async (scope: ThemeScope, selection: SceneSelection | undefined, projectId?: string) => {
			await this.apply(scope, projectId, selection);
			const id = selection?.id;
			if (id && storedRecipe(id)) this.library.add([id], true);
			const visible = (!scope.startsWith('project') || projectId === project)
				&& priority.includes(scope) && priority.indexOf(scope) <= priority.indexOf(activeScope);
			if (!visible) {
				const name = this.projectList.find(item => item.id === projectId)?.name;
				const label = scope.startsWith('project') ? name : scopes.find(item => item.id === scope)?.label;
				this.notifications.info(localize('sessions.scene.saved', 'Theme preference saved for {0}. The current view uses a different scope.', label ?? projectId ?? scope));
			}
		};
		return { scopes, current, activeScope, save };
	}

	private async choose(browse: Browse): Promise<void> {
		this.surfaces.clear();
		this.picker?.hide();
		const pane = this.views.activePane.get();
		const selection = pane?.selection.get();
		if (!this.extensions.currentCatalog.extensions.length) await this.extensions.start();
		const revision = this.catalogRevision;
		if (selection?.kind === 'session' || browse.direct) await this.refreshProjects();
		if (this.isDisposed || browse.placement?.signal.aborted || revision !== this.catalogRevision || this.picker || this.views.activePane.get() !== pane || pane?.selection.get() !== selection) return;
		this.failed.clear();
		const target = this.target(pane);
		const project = target?.project;
		const { scopes, current, activeScope, save } = this.themeSettings(project);
		const custom = new Map(this.library.read().map(item => [item.id, item.name]));
		const include = (id: string | undefined) => {
			if (!id || custom.has(id)) return;
			const art = storedRecipe(id);
			if (art) custom.set(id, art.name);
		};
		for (const { id } of scopes) include(current(id)?.id);
		const scenes = this.galleryItems(browse, custom);
		if (browse.direct) {
			const command = resolveThemeCommand(browse.direct, scenes, this.projectList);
			if ('error' in command) {
				if (command.error === 'arguments') {
					this.notifications.warn(localize('sessions.scene.syntax', 'Use /theme "name" with optional --project "name", --mode chat|code and --coverage content|window|default.'));
					return;
				}
				this.notifications.warn(command.error === 'ambiguous'
					? localize('sessions.scene.ambiguous', 'Several themes or projects match. Use /theme to choose one.')
					: command.error === 'project'
						? localize('sessions.scene.missingProject', 'Project not found. Use an existing project name after the theme name.')
						: localize('sessions.scene.missingTheme', 'Theme not found. Use /theme to see available themes.'));
				return;
			}
			const previous = this.read(command.scope, command.project);
			return save(command.scope, selectScene(command.value, previous, command.coverage), command.project);
		}
		const close = () => {
			if (this.picker !== controller) return;
			this.preview = this.picker = this.pickerTarget = undefined;
			browse.placement?.signal.removeEventListener('abort', close);
			gallery.dispose();
			this.schedule();
			browse.placement?.dismiss();
		};
		const controller = { hide: close };
		const gallery = new SceneGallery(this.layout.mainContainer, {
			title: browse.title, command: browse.command ?? 'theme', query: browse.query, scenes, scopes,
			anchor: target?.slot.querySelector<HTMLElement>('.ash-chat-input-container') ?? undefined,
			initialScope: activeScope,
			current, contextMenus: this.contextMenus,
			manage: (item, action) => this.manageTheme(item, action, () => this.picker === controller),
			preview: (selection, scope) => {
				const mode = scope === 'project-chat' ? 'chat' : scope === 'project-code' ? 'code' : this.mode;
				const inherited = scope === 'project' ? current(mode) : scope.startsWith('project-') ? current('project') ?? current(mode) : undefined;
				this.preview = selection ?? inherited ?? current('global') ?? { id: '' };
				this.schedule();
			},
			apply: (selection, scope, original) => {
				if (!this.sameTarget(target)) return close();
				const latest = current(scope);
				if (latest?.id !== original?.id || latest?.coverage !== original?.coverage) {
					this.notifications.warn(localize('sessions.scene.changed', 'The background changed in another window. Reopen the picker to choose again.'));
				} else {
					void save(scope, selection, project).catch(error => this.notifications.error(error));
				}
				close();
			},
			close,
		});
		this.picker = controller;
		this.pickerTarget = target;
		browse.placement?.signal.addEventListener('abort', close);
	}
}
