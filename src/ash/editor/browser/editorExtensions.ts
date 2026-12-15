/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as nls from '../../nls.js';
import { commandActionLabel, type CommandActionTitle } from '../../platform/action/common/action.js';
import { URI } from '../../base/common/uri.js';
import { ICodeEditor, IDiffEditor } from './editorBrowser.js';
import { ICodeEditorService } from './services/codeEditorService.js';
import { Position } from '../common/core/position.js';
import { IEditorContribution, IDiffEditorContribution } from '../common/editorCommon.js';
import { ITextModel } from '../common/model.js';
import { IModelService } from '../common/services/model.js';
import { ITextModelService } from '../common/services/resolverService.js';
import { MenuId, MenusRegistry, Action2 } from '../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandMetadata } from '../../platform/commands/common/commands.js';
import { ContextKeyExpr, ContextKeyExpression } from '../../platform/contextkey/common/contextkey.js';
import { IContextKeyService } from '../../platform/contextkey/browser/contextKeyService.js';
import { ServicesAccessor as InstantiationServicesAccessor, IInstantiationService, type ServiceIdentifier } from '../../platform/instantiation/common/instantiation.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../platform/keybinding/common/keybindingsRegistry.js';
import { Registry } from '../../platform/registry/common/platform.js';
import { assertType } from '../../base/common/types.js';
import { ThemeIcon } from '../../base/common/themables.js';
import { DisposableStore, IDisposable, markAsSingleton, toDisposable } from '../../base/common/lifecycle.js';
import { KeyMod, KeyCode } from '../../base/common/keyCodes.js';
import { ILogService } from '../../platform/log/common/log.js';
import { getActiveElement } from '../../base/browser/dom.js';
import { OperatingSystem, operatingSystem } from '../../base/common/platform.js';
import { TriggerInlineEditCommandsRegistry } from './triggerInlineEditCommandsRegistry.js';
import { Emitter, type Event } from '../../base/common/event.js';
import { type TextModel } from '../common/model/textModel.js';
import { type ILanguageConfigurationService } from '../common/languages/languageConfigurationRegistry.js';
import { type ILanguageFeaturesService } from '../common/services/languageFeatures.js';
import { type CodeEditorWidgetOptions } from './widget/codeEditor/codeEditorWidget.js';
import { type ViewController } from './view/viewController.js';
import { type View } from './view.js';
import { type IVersionedEditorWorkerClient } from './services/editorWorkerService.js';
import { type IViewModel } from '../common/viewModel.js';

export type ServicesAccessor = InstantiationServicesAccessor;
export type EditorContributionCtor = new (editor: ICodeEditor, ...services: any[]) => IEditorContribution;
export type DiffEditorContributionCtor = new (editor: IDiffEditor, ...services: any[]) => IDiffEditorContribution;

type EditorService = object;

interface IKeybindings {
	readonly primary?: number;
	readonly secondary?: readonly number[];
	readonly win?: { readonly primary: number; readonly secondary?: readonly number[]; };
	readonly linux?: { readonly primary: number; readonly secondary?: readonly number[]; };
	readonly mac?: { readonly primary: number; readonly secondary?: readonly number[]; };
}

export const enum EditorContributionInstantiation {
	/**
	 * The contribution is created eagerly when the {@linkcode ICodeEditor} is instantiated.
	 * Only Eager contributions can participate in saving or restoring of view state.
	 */
	Eager,

	/**
	 * The contribution is created at the latest 50ms after the first render after attaching a text model.
	 * If the contribution is explicitly requested via `getContribution`, it will be instantiated sooner.
	 * If there is idle time available, it will be instantiated sooner.
	 */
	AfterFirstRender,

	/**
	 * The contribution is created before the editor emits events produced by user interaction (mouse events, keyboard events).
	 * If the contribution is explicitly requested via `getContribution`, it will be instantiated sooner.
	 * If there is idle time available, it will be instantiated sooner.
	 */
	BeforeFirstInteraction,

	/**
	 * The contribution is created when there is idle time available, at the latest 5000ms after the editor creation.
	 * If the contribution is explicitly requested via `getContribution`, it will be instantiated sooner.
	 */
	Eventually,

	/**
	 * The contribution is created only when explicitly requested via `getContribution`.
	 */
	Lazy,
}

export interface IEditorContributionDescription {
	readonly id: string;
	readonly ctor: EditorContributionCtor;
	readonly instantiation: EditorContributionInstantiation;
}

export interface IDiffEditorContributionDescription {
	id: string;
	ctor: DiffEditorContributionCtor;
}

//#region Command

export interface ICommandKeybindingsOptions extends IKeybindings {
	kbExpr?: ContextKeyExpression | null;
	weight: number;
	/**
	 * the default keybinding arguments
	 */
	args?: unknown;
}
export interface ICommandMenuOptions {
	menuId: MenuId;
	group: string;
	order: number;
	when?: ContextKeyExpression;
	title: CommandActionTitle;
	icon?: ThemeIcon;
}
export interface ICommandOptions {
	id: string;
	precondition: ContextKeyExpression | undefined;
	kbOpts?: ICommandKeybindingsOptions | ICommandKeybindingsOptions[];
	metadata?: ICommandMetadata;
	menuOpts?: ICommandMenuOptions | ICommandMenuOptions[];
	canTriggerInlineEdits?: boolean;
}
export abstract class Command {
	public readonly id: string;
	public readonly precondition: ContextKeyExpression | undefined;
	private readonly _kbOpts: ICommandKeybindingsOptions | ICommandKeybindingsOptions[] | undefined;
	private readonly _menuOpts: ICommandMenuOptions | ICommandMenuOptions[] | undefined;
	public readonly metadata: ICommandMetadata | undefined;
	public readonly canTriggerInlineEdits: boolean | undefined;

	constructor(opts: ICommandOptions) {
		this.id = opts.id;
		this.precondition = opts.precondition;
		this._kbOpts = opts.kbOpts;
		this._menuOpts = opts.menuOpts;
		this.metadata = opts.metadata;
		this.canTriggerInlineEdits = opts.canTriggerInlineEdits;
	}

	public register(): IDisposable {
		const lifetime = new DisposableStore();
		try {

			if (Array.isArray(this._menuOpts)) {
				this._menuOpts.forEach(item => lifetime.add(this._registerMenuItem(item)));
			} else if (this._menuOpts) {
				lifetime.add(this._registerMenuItem(this._menuOpts));
			}

			if (this._kbOpts) {
				const kbOptsArr = Array.isArray(this._kbOpts) ? this._kbOpts : [this._kbOpts];
				for (const kbOpts of kbOptsArr) {
					const platformKeybindings = operatingSystem === OperatingSystem.Macintosh
						? kbOpts.mac
						: operatingSystem === OperatingSystem.Windows
							? kbOpts.win
							: kbOpts.linux;
					let kbWhen = kbOpts.kbExpr;
					if (this.precondition) {
						if (kbWhen) {
							kbWhen = ContextKeyExpr.and(kbWhen, this.precondition);
						} else {
							kbWhen = this.precondition;
						}
					}

					// Equal-weight rules prefer the latest entry; menus should display the primary shortcut.
					for (const keybinding of [...(platformKeybindings?.secondary ?? kbOpts.secondary ?? []).slice().reverse(), platformKeybindings?.primary ?? kbOpts.primary]) {
						if (keybinding !== undefined && keybinding !== 0) {
							lifetime.add(KeybindingsRegistry.registerKeybindingRule({
								command: this.id,
								keybinding,
								when: kbWhen ?? undefined,
								args: kbOpts.args === undefined ? undefined : [kbOpts.args],
								priority: kbOpts.weight,
							}));
						}
					}
				}
			}

			lifetime.add(CommandsRegistry.registerMany([{
				id: this.id,
				handler: (accessor, args) => this.runCommand(accessor, args),
				metadata: this.metadata,
			}]));

			if (this.canTriggerInlineEdits) {
				lifetime.add(TriggerInlineEditCommandsRegistry.registerScopedCommand(this.id));
			}
			return lifetime;
		} catch (error) { lifetime.dispose(); throw error; }
	}

	private _registerMenuItem(item: ICommandMenuOptions): IDisposable {
		return MenusRegistry.appendMenuItem(item.menuId, {
			group: item.group,
			command: {
				id: this.id,
				title: item.title,
				icon: item.icon,
				precondition: this.precondition
			},
			when: item.when,
			order: item.order
		});
	}

	public abstract runCommand(accessor: ServicesAccessor, args: unknown): void | Promise<void>;
}

//#endregion Command

//#region MultiplexingCommand

/**
 * Potential override for a command.
 *
 * @return `true` or a Promise if the command was successfully run. This stops other overrides from being executed.
 */
export type CommandImplementation = (accessor: ServicesAccessor, args: unknown) => boolean | Promise<void>;

interface ICommandImplementationRegistration {
	priority: number;
	name: string;
	implementation: CommandImplementation;
	when?: ContextKeyExpression;
}

export class MultiCommand extends Command {

	private readonly _implementations: ICommandImplementationRegistration[] = [];

	/**
	 * A higher priority gets to be looked at first
	 */
	public addImplementation(priority: number, name: string, implementation: CommandImplementation, when?: ContextKeyExpression): IDisposable {
		this._implementations.push({ priority, name, implementation, when });
		this._implementations.sort((a, b) => b.priority - a.priority);
		return toDisposable(() => {
			for (let i = 0; i < this._implementations.length; i++) {
				if (this._implementations[i].implementation === implementation) {
					this._implementations.splice(i, 1);
					return;
				}
			}
		});
	}

	public runCommand(accessor: ServicesAccessor, args: unknown): void | Promise<void> {
		const logService = accessor.get(ILogService);
		const contextKeyService = accessor.get(IContextKeyService);
		logService.trace(`Executing Command '${this.id}' which has ${this._implementations.length} bound.`);
		for (const impl of this._implementations) {
			if (impl.when) {
				const context = contextKeyService.getContext(getActiveElement());
				const value = impl.when.evaluate(context);
				if (!value) {
					continue;
				}
			}
			const result = impl.implementation(accessor, args);
			if (result) {
				logService.trace(`Command '${this.id}' was handled by '${impl.name}'.`);
				if (typeof result === 'boolean') {
					return;
				}
				return result;
			}
		}
		logService.trace(`The Command '${this.id}' was not handled by any implementation.`);
	}
}

//#endregion

/**
 * A command that delegates to another command's implementation.
 *
 * This lets different commands be registered but share the same implementation
 */
export class ProxyCommand extends Command {
	constructor(
		private readonly command: Command,
		opts: ICommandOptions
	) {
		super(opts);
	}

	public runCommand(accessor: ServicesAccessor, args: unknown): void | Promise<void> {
		return this.command.runCommand(accessor, args);
	}
}

//#region EditorCommand

export interface IContributionCommandOptions<T> extends ICommandOptions {
	handler: (controller: T, args: unknown) => void;
}
export interface EditorControllerCommand<T extends IEditorContribution> {
	new(opts: IContributionCommandOptions<T>): EditorCommand;
}
export abstract class EditorCommand extends Command {

	/**
	 * Create a command class that is bound to a certain editor contribution.
	 */
	public static bindToContribution<T extends IEditorContribution>(controllerGetter: (editor: ICodeEditor) => T | null): EditorControllerCommand<T> {
		return class EditorControllerCommandImpl extends EditorCommand {
			private readonly _callback: (controller: T, args: unknown) => void;

			constructor(opts: IContributionCommandOptions<T>) {
				super(opts);

				this._callback = opts.handler;
			}

			public runEditorCommand(accessor: ServicesAccessor, editor: ICodeEditor, args: unknown): void {
				const controller = controllerGetter(editor);
				if (controller) {
					this._callback(controller, args);
				}
			}
		};
	}

	public static runEditorCommand<T = unknown>(
		accessor: ServicesAccessor,
		args: T,
		precondition: ContextKeyExpression | undefined,
		runner: (accessor: ServicesAccessor, editor: ICodeEditor, args: T) => void | Promise<void>
	): void | Promise<void> {
		const codeEditorService = accessor.get(ICodeEditorService);

		// Find the editor with text focus or active
		const editor = codeEditorService.getFocusedCodeEditor() || codeEditorService.getActiveCodeEditor();
		if (!editor) {
			// well, at least we tried...
			return;
		}

		return editor.invokeWithinContext((editorAccessor) => {
			const kbService = editorAccessor.get(IContextKeyService);
			if (!kbService.contextMatchesRules(precondition ?? undefined)) {
				// precondition does not hold
				return;
			}

			return runner(editorAccessor, editor, args);
		});
	}

	public runCommand(accessor: ServicesAccessor, args: unknown): void | Promise<void> {
		return EditorCommand.runEditorCommand(accessor, args, this.precondition, (accessor, editor, args) => this.runEditorCommand(accessor, editor, args));
	}

	public abstract runEditorCommand(accessor: ServicesAccessor, editor: ICodeEditor, args: unknown): void | Promise<void>;
}

//#endregion EditorCommand

//#region EditorAction

export interface IEditorActionContextMenuOptions {
	group: string;
	order: number;
	when?: ContextKeyExpression;
	menuId?: MenuId;
}
export type IActionOptions = ICommandOptions & {
	contextMenuOpts?: IEditorActionContextMenuOptions | IEditorActionContextMenuOptions[];
} & ({
	label: nls.ILocalizedString;
	alias?: string;
} | {
	label: string;
	alias: string;
});

export abstract class EditorAction extends EditorCommand {

	private static convertOptions(opts: IActionOptions): ICommandOptions {

		let menuOpts: ICommandMenuOptions[];
		if (Array.isArray(opts.menuOpts)) {
			menuOpts = opts.menuOpts;
		} else if (opts.menuOpts) {
			menuOpts = [opts.menuOpts];
		} else {
			menuOpts = [];
		}

		function withDefaults(item: Partial<ICommandMenuOptions>): ICommandMenuOptions {
			if (!item.menuId) {
				item.menuId = MenuId.for('EditorContext');
			}
			if (!item.title) {
				item.title = opts.label;
			}
			item.when = ContextKeyExpr.and(opts.precondition, item.when);
			return <ICommandMenuOptions>item;
		}

		if (Array.isArray(opts.contextMenuOpts)) {
			menuOpts.push(...opts.contextMenuOpts.map(withDefaults));
		} else if (opts.contextMenuOpts) {
			menuOpts.push(withDefaults(opts.contextMenuOpts));
		}

		opts.menuOpts = menuOpts;
		opts.metadata = { description: opts.label, ...opts.metadata, title: opts.metadata?.title ?? opts.label };
		return <ICommandOptions>opts;
	}

	private readonly actionLabel: CommandActionTitle;
	public get label(): string { return commandActionLabel(this.actionLabel); }
	public readonly alias: string;

	constructor(opts: IActionOptions) {
		super(EditorAction.convertOptions(opts));
		this.actionLabel = opts.label;
		this.alias = opts.alias ?? (typeof opts.label === 'string' ? opts.label : opts.label.original);
	}

	public runEditorCommand(accessor: ServicesAccessor, editor: ICodeEditor, args: unknown): void | Promise<void> {
		this.reportTelemetry(accessor, editor);
		return this.run(accessor, editor, args || {});
	}

	protected reportTelemetry(_accessor: ServicesAccessor, _editor: ICodeEditor): void {
		// Telemetry is a Workbench concern; editor actions only expose their stable identity.
	}

	public abstract run(accessor: ServicesAccessor, editor: ICodeEditor, args: unknown): void | Promise<void>;
}

export type EditorActionImplementation = (accessor: ServicesAccessor, editor: ICodeEditor, args: unknown) => boolean | Promise<void>;

export class MultiEditorAction extends EditorAction {

	private readonly _implementations: [number, EditorActionImplementation][] = [];

	/**
	 * A higher priority gets to be looked at first
	 */
	public addImplementation(priority: number, implementation: EditorActionImplementation): IDisposable {
		this._implementations.push([priority, implementation]);
		this._implementations.sort((a, b) => b[0] - a[0]);
		return toDisposable(() => {
			for (let i = 0; i < this._implementations.length; i++) {
				if (this._implementations[i][1] === implementation) {
					this._implementations.splice(i, 1);
					return;
				}
			}
		});
	}

	public run(accessor: ServicesAccessor, editor: ICodeEditor, args: unknown): void | Promise<void> {
		for (const impl of this._implementations) {
			const result = impl[1](accessor, editor, args);
			if (result) {
				if (typeof result === 'boolean') {
					return;
				}
				return result;
			}
		}
	}

}

//#endregion EditorAction

//#region EditorAction2

export abstract class EditorAction2 extends Action2 {

	run(accessor: ServicesAccessor, ...args: unknown[]) {
		// Find the editor with text focus or active
		const codeEditorService = accessor.get(ICodeEditorService);
		const editor = codeEditorService.getFocusedCodeEditor() || codeEditorService.getActiveCodeEditor();
		if (!editor) {
			// well, at least we tried...
			return;
		}
		// precondition does hold
		return editor.invokeWithinContext((editorAccessor) => {
			const kbService = editorAccessor.get(IContextKeyService);
			const logService = editorAccessor.get(ILogService);
			const enabled = kbService.contextMatchesRules(this.desc.precondition ?? undefined);
			if (!enabled) {
				logService.debug(`[EditorAction2] command precondition is false`, this.desc.id);
				return;
			}
			return this.runEditorCommand(editorAccessor, editor, ...args);
		});
	}

	abstract runEditorCommand(accessor: ServicesAccessor, editor: ICodeEditor, ...args: unknown[]): unknown;
}

//#endregion

export interface EditorCommandEvent {
	readonly commandId: string;
}

export interface EditorCommandMetadata {
	readonly id: string;
	readonly canTriggerInlineEdits?: boolean;
}

export type EditorCommandExecutor = <T>(commandId: string, operation: () => T) => T;

interface SharedTextContext {
	readonly kind: 'text';
	readonly model: TextModel;
	readonly editorWorker: IVersionedEditorWorkerClient;
	readonly languageFeaturesService: ILanguageFeaturesService;
	readonly configurations: ILanguageConfigurationService;
	readonly onLanguageError: (error: unknown) => void;
	readonly getService: <T>(capability: ServiceIdentifier<T>) => T;
	readonly getOptionalService: <T>(capability: ServiceIdentifier<T>) => T | undefined;
	readonly register: <T extends IDisposable>(value: T) => T;
}

export interface TextEditorContributionConfigurationContext extends SharedTextContext {
	readonly options: Pick<CodeEditorWidgetOptions,
		| 'bracketPairColorization'
		| 'folding'
		| 'guides'
		| 'indentation'
		| 'languageDiagnosticsService'
	>;
	readonly renderDiagnosticDecorations: boolean;
	readonly viewModel: IViewModel;
	readonly provideService: <T>(capability: ServiceIdentifier<T>, value: T) => void;
}

export interface TextEditorContributionContext extends SharedTextContext {
	readonly options: Pick<CodeEditorWidgetOptions,
		| 'codeLens'
		| 'colorDecorators'
		| 'colorDecoratorsActivatedOn'
		| 'colorDecoratorsLimit'
		| 'completionWorkerFactory'
		| 'completionProviders'
		| 'defaultColorDecorators'
		| 'find'
		| 'folding'
		| 'foldingHighlight'
		| 'formatOnSave'
		| 'indentation'
		| 'inlayHints'
		| 'inlineCompletions'
		| 'languageDiagnosticsService'
		| 'matchBrackets'
		| 'occurrencesHighlight'
		| 'occurrencesHighlightDelay'
		| 'onApplyWorkspaceEdit'
		| 'onExecuteEditorCommand'
		| 'onOpenLocation'
		| 'parameterHints'
		| 'sectionHeaders'
		| 'selectionHighlight'
		| 'selectionHighlightMaxLength'
		| 'selectionHighlightMultiline'
		| 'showFoldingControls'
		| 'showUnicodeHighlights'
		| 'stickyScroll'
		| 'suggestions'
	>;
	readonly editor: ICodeEditor;
	readonly instantiationService: IInstantiationService;
	readonly controller: ViewController;
	readonly view: View;
	readonly viewModel: IViewModel;
	readonly onDidExecuteCommand: Event<EditorCommandEvent>;
	readonly executeCommand: EditorCommandExecutor;
	readonly registerBeforeSave?: (hook: () => void | Promise<void>) => IDisposable;
}

export type EditorContributionContext = TextEditorContributionContext;

export interface EditorContributionHooks {
	readonly id: string;
	readonly commands?: readonly EditorCommandMetadata[];
	configure?(context: TextEditorContributionConfigurationContext): void;
	/** Return the public controller; configuration and effects-only hooks return no instance. */
	install?(context: EditorContributionContext): IEditorContribution | void;
	readonly instantiation?: EditorContributionInstantiation;
}

/** One registry contains constructor contributions and features with pre-view configuration. */
export type EditorContributionRegistration = (IEditorContributionDescription | EditorContributionHooks) & {
	/** The registration owner retires its instances without closing their shared text model. */
	readonly providerSignal?: AbortSignal;
};

/** A trusted client package declares behavior; its bridge owns every active registration. */
export interface EditorFeatureSet {
	readonly contributions: readonly EditorContributionRegistration[];
	readonly actions: readonly EditorAction[];
	readonly commands: readonly Command[];
	readonly registrations: readonly (() => IDisposable)[];
}

// --- Registration of commands and actions


export function registerModelAndPositionCommand(id: string, handler: (accessor: ServicesAccessor, model: ITextModel, position: Position, ...args: unknown[]) => unknown): IDisposable {
	return CommandsRegistry.register(id, function (accessor, ...args) {

		const instaService = accessor.get(IInstantiationService);

		const [resource, position] = args;
		assertType(resource instanceof URI);
		assertType(Position.isIPosition(position));

		const model = accessor.get(IModelService).getModel(resource);
		if (model) {
			const editorPosition = Position.lift(position);
			return instaService.invokeFunction(handler, model, editorPosition, ...args.slice(2));
		}

		return accessor.get(ITextModelService).createModelReference(resource).then(reference => {
			return new Promise((resolve, reject) => {
				try {
					const result = instaService.invokeFunction(handler, reference.object.textEditorModel, Position.lift(position), args.slice(2));
					resolve(result);
				} catch (err) {
					reject(err);
				}
			}).finally(() => {
				reference.dispose();
			});
		});
	});
}

export function registerEditorCommand<T extends EditorCommand>(editorCommand: T): T {
	EditorContributionRegistry.INSTANCE.registerEditorCommand(editorCommand);
	return editorCommand;
}

export function registerEditorAction<T extends EditorAction>(ctor: { new(): T; }): T {
	const action = new ctor();
	EditorContributionRegistry.INSTANCE.registerEditorAction(action);
	return action;
}

export function registerMultiEditorAction<T extends MultiEditorAction>(action: T): T {
	EditorContributionRegistry.INSTANCE.registerEditorAction(action);
	return action;
}

export function registerInstantiatedEditorAction(editorAction: EditorAction): void {
	EditorContributionRegistry.INSTANCE.registerEditorAction(editorAction);
}

/**
 * Registers an editor contribution. Editor contributions have a lifecycle which is bound
 * to a specific code editor instance.
 */
export function registerEditorContribution(contribution: EditorContributionHooks): void;
export function registerEditorContribution<Services extends EditorService[]>(id: string, ctor: { new(editor: ICodeEditor, ...services: Services): IEditorContribution; }, instantiation: EditorContributionInstantiation): void;
export function registerEditorContribution(idOrContribution: string | EditorContributionHooks, ctor?: EditorContributionCtor, instantiation?: EditorContributionInstantiation): void {
	const contribution = typeof idOrContribution === 'string'
		? { id: idOrContribution, ctor: ctor!, instantiation: instantiation! }
		: idOrContribution;
	EditorContributionRegistry.INSTANCE.registerEditorContribution(contribution);
}

/**
 * Registers a diff editor contribution. Diff editor contributions have a lifecycle which
 * is bound to a specific diff editor instance.
 */
export function registerDiffEditorContribution<Services extends EditorService[]>(id: string, ctor: { new(editor: IDiffEditor, ...services: Services): IEditorContribution; }): void {
	EditorContributionRegistry.INSTANCE.registerDiffEditorContribution(id, ctor);
}

export namespace EditorExtensionsRegistry {
	export const onDidChangeEditorContributions: Event<void> = (listener, thisArgs, disposables) => EditorContributionRegistry.INSTANCE.onDidChange(listener, thisArgs, disposables);
	/** Installs a complete admitted provider batch; withdrawing it also retires existing instances. */
	export function registerEditorContributions(contributions: readonly EditorContributionRegistration[]): IDisposable {
		return EditorContributionRegistry.INSTANCE.registerEditorContributions(contributions);
	}

	/** Batches with a shared signal use one service scope and must retire together. */
	export function registerEditorFeatures(features: EditorFeatureSet, providerSignal?: AbortSignal): IDisposable {
		const lifetime = new DisposableStore();
		try {
			for (const action of features.actions) {
				lifetime.add(action.register());
				lifetime.add(EditorContributionRegistry.INSTANCE.registerDynamicEditorAction(action));
			}
			for (const command of features.commands) lifetime.add(EditorContributionRegistry.INSTANCE.registerScopedEditorCommand(command));
			for (const register of features.registrations) lifetime.add(register());
			lifetime.add(EditorContributionRegistry.INSTANCE.registerEditorContributions(features.contributions, providerSignal));
			return lifetime;
		} catch (error) { lifetime.dispose(); throw error; }
	}

	export function registerDynamicEditorAction(action: EditorAction): IDisposable {
		return EditorContributionRegistry.INSTANCE.registerDynamicEditorAction(action);
	}

	export function getEditorCommand(commandId: string): EditorCommand {
		return EditorContributionRegistry.INSTANCE.getEditorCommand(commandId);
	}

	export function getEditorActions(): Iterable<EditorAction> {
		return EditorContributionRegistry.INSTANCE.getEditorActions();
	}

	export function getEditorContributions(): EditorContributionRegistration[] {
		return EditorContributionRegistry.INSTANCE.getEditorContributions();
	}

	export function getSomeEditorContributions(ids: string[]): EditorContributionRegistration[] {
		return EditorContributionRegistry.INSTANCE.getEditorContributions().filter(c => ids.indexOf(c.id) >= 0);
	}

	export function getDiffEditorContributions(): IDiffEditorContributionDescription[] {
		return EditorContributionRegistry.INSTANCE.getDiffEditorContributions();
	}
}

// Editor extension points
const Extensions = {
	EditorCommonContributions: 'editor.contributions'
};

class EditorContributionRegistry {

	public static readonly INSTANCE = new EditorContributionRegistry();

	private readonly editorContributions: EditorContributionRegistration[] = [];
	private readonly staticContributions = markAsSingleton(new DisposableStore());
	private readonly changeEmitter = markAsSingleton(new Emitter<void>());
	public readonly onDidChange = this.changeEmitter.event;
	private readonly diffEditorContributions: IDiffEditorContributionDescription[] = [];
	private readonly editorActions: EditorAction[] = [];
	private readonly editorCommands: { [commandId: string]: EditorCommand; } = Object.create(null);

	constructor() {
	}

	public registerEditorContributions(contributions: readonly EditorContributionRegistration[], sharedSignal?: AbortSignal): IDisposable {
		const ids = new Set<string>();
		for (const contribution of contributions) {
			this.validateContribution(contribution);
			if (ids.has(contribution.id)) throw new Error(`Duplicate editor contribution '${contribution.id}'`);
			ids.add(contribution.id);
		}
		const controller = sharedSignal === undefined ? new AbortController() : undefined;
		const providerSignal = sharedSignal ?? controller!.signal;
		providerSignal.throwIfAborted();
		const lifetime = new DisposableStore();
		try {
			for (const contribution of contributions) {
				lifetime.add(this.addEditorContribution({ ...contribution, providerSignal }));
			}
		} catch (error) {
			lifetime.dispose();
			controller?.abort();
			throw error;
		}
		this.changeEmitter.fire();
		return toDisposable(() => {
			// New views must stop selecting this batch before callbacks dispose old instances.
			try { lifetime.dispose(); }
			finally { controller?.abort(); this.changeEmitter.fire(); }
		});
	}

	private validateContribution(contribution: EditorContributionRegistration): void {
		if (!contribution?.id?.trim() || !('ctor' in contribution ? contribution.ctor : contribution.configure || contribution.install)) {
			throw new TypeError('Editor contribution is invalid');
		}
		if (this.editorContributions.some(value => value.id === contribution.id)) {
			throw new Error(`Duplicate editor contribution '${contribution.id}'`);
		}
		if (!('ctor' in contribution)) {
			for (const command of contribution.commands ?? []) {
				if (!command.id.trim()) throw new TypeError('Editor command ID is required');
			}
		}
	}

	public registerEditorContribution(contribution: EditorContributionRegistration): void {
		this.staticContributions.add(this.addEditorContribution(contribution));
	}

	private addEditorContribution(contribution: EditorContributionRegistration): IDisposable {
		this.validateContribution(contribution);
		const lifetime = new DisposableStore();
		if (!('ctor' in contribution)) {
			for (const command of contribution.commands ?? []) {
				if (!command.canTriggerInlineEdits) continue;
				if (contribution.providerSignal) lifetime.add(TriggerInlineEditCommandsRegistry.registerScopedCommand(command.id));
				else TriggerInlineEditCommandsRegistry.registerCommand(command.id);
			}
		}
		const registered = Object.freeze({ ...contribution });
		this.editorContributions.push(registered);
		lifetime.add(toDisposable(() => {
			const index = this.editorContributions.indexOf(registered);
			if (index >= 0) this.editorContributions.splice(index, 1);
		}));
		return lifetime;
	}

	public getEditorContributions(): EditorContributionRegistration[] {
		return this.editorContributions.slice(0);
	}

	public registerDiffEditorContribution<Services extends EditorService[]>(id: string, ctor: { new(editor: IDiffEditor, ...services: Services): IEditorContribution; }): void {
		this.diffEditorContributions.push({ id, ctor: ctor as DiffEditorContributionCtor });
	}

	public getDiffEditorContributions(): IDiffEditorContributionDescription[] {
		return this.diffEditorContributions.slice(0);
	}

	public registerEditorAction(action: EditorAction) {
		if (this.editorActions.some(existing => existing.id === action.id)) {
			throw new Error(`Editor action is already registered: ${action.id}`);
		}
		this.staticContributions.add(action.register());
		this.editorActions.push(action);
	}

	public registerDynamicEditorAction(action: EditorAction): IDisposable {
		if (this.editorActions.some(existing => existing.id === action.id)) {
			throw new Error(`Editor action is already registered: ${action.id}`);
		}
		this.editorActions.push(action);
		return toDisposable(() => {
			const index = this.editorActions.indexOf(action);
			if (index >= 0) this.editorActions.splice(index, 1);
		});
	}

	public getEditorActions(): Iterable<EditorAction> {
		return this.editorActions;
	}

	public registerEditorCommand(editorCommand: EditorCommand) {
		this.staticContributions.add(editorCommand.register());
		this.editorCommands[editorCommand.id] = editorCommand;
	}

	public registerScopedEditorCommand(command: Command): IDisposable {
		const lifetime = new DisposableStore();
		lifetime.add(command.register());
		if (command instanceof EditorCommand) {
			this.editorCommands[command.id] = command;
			lifetime.add(toDisposable(() => { if (this.editorCommands[command.id] === command) delete this.editorCommands[command.id]; }));
		}
		return lifetime;
	}

	public getEditorCommand(commandId: string): EditorCommand {
		return (this.editorCommands[commandId] || null);
	}

}
Registry.add(Extensions.EditorCommonContributions, EditorContributionRegistry.INSTANCE);

const sharedCommands = markAsSingleton(new DisposableStore());
function registerCommand<T extends Command>(command: T): T {
	sharedCommands.add(command.register());
	return command;
}

export const UndoCommand = registerCommand(new MultiCommand({
	id: 'undo',
	precondition: undefined,
	kbOpts: {
		weight: KeybindingWeight.EditorCore,
		primary: KeyMod.CtrlCmd | KeyCode.KeyZ
	},
	menuOpts: [{
		menuId: MenuId.MenubarEditMenu,
		group: '1_do',
		title: nls.localize2('miUndo', 'Undo'),
		order: 1
	}, {
		menuId: MenuId.CommandPalette,
		group: '',
		title: nls.localize2('undo', 'Undo'),
		order: 1
	}, {
		menuId: MenuId.for('SimpleEditorContext'),
		group: '1_do',
		title: nls.localize2('undo', 'Undo'),
		order: 1
	}]
}));

registerCommand(new ProxyCommand(UndoCommand, { id: 'default:undo', precondition: undefined }));

export const RedoCommand = registerCommand(new MultiCommand({
	id: 'redo',
	precondition: undefined,
	kbOpts: {
		weight: KeybindingWeight.EditorCore,
		primary: KeyMod.CtrlCmd | KeyCode.KeyY,
		secondary: [KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyZ],
		mac: { primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyZ }
	},
	menuOpts: [{
		menuId: MenuId.MenubarEditMenu,
		group: '1_do',
		title: nls.localize2('miRedo', 'Redo'),
		order: 2
	}, {
		menuId: MenuId.CommandPalette,
		group: '',
		title: nls.localize2('redo', 'Redo'),
		order: 1
	}, {
		menuId: MenuId.for('SimpleEditorContext'),
		group: '1_do',
		title: nls.localize2('redo', 'Redo'),
		order: 2
	}]
}));

registerCommand(new ProxyCommand(RedoCommand, { id: 'default:redo', precondition: undefined }));

export const SelectAllCommand = registerCommand(new MultiCommand({
	id: 'editor.action.selectAll',
	precondition: undefined,
	kbOpts: {
		weight: KeybindingWeight.EditorCore,
		kbExpr: null,
		primary: KeyMod.CtrlCmd | KeyCode.KeyA
	},
	menuOpts: [{
		menuId: MenuId.MenubarSelectionMenu,
		group: '1_basic',
		title: nls.localize2('miSelectAll', 'Select All'),
		order: 1
	}, {
		menuId: MenuId.CommandPalette,
		group: '',
		title: nls.localize2('selectAll', 'Select All'),
		order: 1
	}, {
		menuId: MenuId.for('SimpleEditorContext'),
		group: '9_select',
		title: nls.localize2('selectAll', 'Select All'),
		order: 1
	}]
}));
