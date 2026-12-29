import { getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { KeyChord, KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../common/contributions.js';
import { ViewContainerLocation, ViewsRegistry, WorkbenchViewContainerId } from '../../../common/views.js';
import { IActivityService, NumberBadge } from '../../../services/activity/common/activity.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { CommentCommandId as Command } from '../common/commentCommandIds.js';
import { COMMENTS_VIEW_ID, CommentService, ICommentService } from '../common/commentService.js';
import { CommentsController } from './commentsController.js';
import { CommentsPanel } from './commentsView.js';
import { commentWidget } from './commentThreadEditorWidget.js';

registerSingleton(ICommentService, CommentService, InstantiationType.Delayed);

export function registerCommentsView(): void {
	const title = localize('comments.configurationTitle', 'Comments');
	ViewsRegistry.registerStaticViewContainer({ id: WorkbenchViewContainerId.Comments, title, location: ViewContainerLocation.Panel, order: 2.5, hideIfEmpty: true });
	ViewsRegistry.registerStaticViews(WorkbenchViewContainerId.Comments, [{
		id: COMMENTS_VIEW_ID, title, order: 1, canMoveView: true, when: ContextKeyExpr.has('workspaceHasCommenting'),
		ctorDescriptor: new SyncDescriptor(CommentsPanel),
	}]);
}

registerWorkbenchContribution('workbench.contrib.comments', WorkbenchPhase.BlockRestore, accessor => {
	const lifetime = new DisposableStore();
	const comments = accessor.get(ICommentService);
	const editors = accessor.get(IEditorService);
	const views = accessor.get(IViewsService);
	const activity = accessor.get(IActivityService);
	const config = accessor.get(IConfigurationService);
	const context = accessor.get(IContextKeyService);
	const enabled = context.createKey<boolean>('commentingEnabled', true);
	const available = context.createKey<boolean>('workspaceHasCommenting', false);
	const badge = lifetime.add(new MutableDisposable());
	let first = true;
	let previous = -1;
	let lastResource: string | undefined;
	const update = () => {
		enabled.set(config.getValue('comments.visible') !== false);
		available.set(comments.threads.length > 0 || comments.controllers.some(([, controller]) => !!controller.ranges) || views.isViewVisible(COMMENTS_VIEW_ID));
		const count = comments.unresolved;
		if (count !== previous) {
			previous = count;
			badge.value = count ? activity.showViewActivity(COMMENTS_VIEW_ID, {
				badge: new NumberBadge(count, n => localize('comments.unresolvedCount', '{0} unresolved comments', n)),
			}) : undefined;
		}
		const resource = editors.activeEditor?.resource;
		const mode = config.getValue<string>('comments.openView') ?? 'firstFile';
		if (lastResource !== resource?.toString()) lastResource = undefined;
		if (!resource || mode === 'never' || (!first && mode !== 'file') || lastResource) return;
		const threads = comments.getDocumentComments(resource);
		if (!threads.some(thread => mode !== 'firstFileUnresolved' || !thread.resolved)) return;
		first = false;
		lastResource = resource.toString();
		void views.openView(COMMENTS_VIEW_ID, false);
	};
	lifetime.add(comments.onDidChange(update));
	lifetime.add(editors.onDidActiveEditorChange(update));
	lifetime.add(config.onDidChangeConfiguration(event => { if (event.affectsConfiguration('comments')) update(); }));
	lifetime.add(views.onDidChangeViewVisibility(event => { if (event.id === COMMENTS_VIEW_ID && event.visible) first = false; }));
	update();
	return lifetime;
});

export function registerEditorComments(setting?: string): void {
	registerWorkbenchContribution('workbench.contrib.editorComments', WorkbenchPhase.BlockRestore, accessor =>
		accessor.get(IInstantiationService).createInstance(CommentsController, setting));
}

const ctrlK = KeyMod.CtrlCmd | KeyCode.KeyK;
const canComment = ContextKeyExpr.and(EditorContextKeys.editorTextFocus.isEqualTo(true), ContextKeyExpr.has('activeEditorHasCommentingRange'));
const editorFocus = ContextKeyExpr.or(canComment, ContextKeyExpr.has('commentFocused'));
const threadFocus = ContextKeyExpr.has('commentFocused');
const actions = [
	[Command.Add, localize2('comments.action.add', 'Comments: Add Comment'), KeyChord(ctrlK, KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyC)],
	[Command.FocusCommentOnCurrentLine, localize2('comments.action.focus', 'Comments: Focus Comment on Current Line')],
	[Command.NextThread, localize2('comments.action.nextThread', 'Comments: Next Comment Thread'), KeyMod.Alt | KeyCode.F9],
	[Command.PreviousThread, localize2('comments.action.previousThread', 'Comments: Previous Comment Thread'), KeyMod.Shift | KeyMod.Alt | KeyCode.F9],
	[Command.NextCommentedRange, localize2('comments.action.nextCommented', 'Comments: Next Commented Range'), KeyMod.Alt | KeyCode.F10],
	[Command.PreviousCommentedRange, localize2('comments.action.previousCommented', 'Comments: Previous Commented Range'), KeyMod.Shift | KeyMod.Alt | KeyCode.F10],
	[Command.NextRange, localize2('comments.action.nextRange', 'Comments: Next Commenting Range'), KeyChord(ctrlK, KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.DownArrow)],
	[Command.PreviousRange, localize2('comments.action.previousRange', 'Comments: Previous Commenting Range'), KeyChord(ctrlK, KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.UpArrow)],
	[Command.ToggleCommenting, localize2('comments.action.toggle', 'Comments: Toggle Editor Commenting')],
	[Command.Submit, localize2('comments.action.submit', 'Comments: Submit Comment'), KeyMod.CtrlCmd | KeyCode.Enter],
	[Command.Hide, localize2('comments.action.hide', 'Comments: Hide Comment'), KeyCode.Escape],
	[Command.CollapseAll, localize2('comments.action.collapse', 'Comments: Collapse All Comments')],
	[Command.CollapseVisible, localize2('comments.action.collapseVisible', 'Comments: Collapse Visible Comments'), KeyMod.CtrlCmd | KeyCode.Escape],
	[Command.ExpandAll, localize2('comments.action.expand', 'Comments: Expand All Comments')],
	[Command.ExpandUnresolved, localize2('comments.action.expandOpen', 'Comments: Expand Unresolved Comments')],
] as const;

for (const [id, title, primary] of actions) {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id, title, f1: true,
				menu: id === Command.Add ? { id: MenuId.EditorContext, group: 'navigation', order: 20, when: canComment } : undefined,
				keybinding: primary ? {
					primary, when: id === Command.Hide || id === Command.Submit ? threadFocus : editorFocus,
					win: id === Command.CollapseVisible ? { primary: KeyMod.Alt | KeyCode.Backspace } : undefined,
				} : undefined,
			});
		}
		override async run(accessor: ServicesAccessor): Promise<void> {
			const config = accessor.get(IConfigurationService);
			const editors = accessor.get(ICodeEditorService);
			const editor = editors.getFocusedCodeEditor() ?? editors.getActiveCodeEditor();
			const hidden = config.getValue('comments.visible') === false;
			if (id === Command.ToggleCommenting) return config.updateValue('comments.visible', hidden);
			const widget = editor && commentWidget(editor);
			if (!widget) return;
			if (hidden) await config.updateValue('comments.visible', true);
			widget.run(id);
		}
	});
}

registerAction2(class extends Action2 {
	constructor() { super({ id: 'workbench.action.showComments', title: localize2('comments.show', 'View: Show Comments'), f1: true }); }
	override async run(accessor: ServicesAccessor): Promise<void> {
		accessor.get(IContextKeyService).setContext('workspaceHasCommenting', true);
		await accessor.get(IViewsService).openView(COMMENTS_VIEW_ID, true);
	}
});

for (const collapse of [true, false]) registerAction2(class extends Action2 {
	constructor() {
		super({
			id: collapse ? 'comments.collapse' : 'comments.expand', title: collapse
				? localize2('comments.collapseAll', 'Collapse all') : localize2('comments.expandAll', 'Expand all')
		});
	}
	override run(accessor: ServicesAccessor): void {
		accessor.get(IViewsService).getViewWithId<CommentsPanel>(COMMENTS_VIEW_ID)?.collapseAll(collapse);
	}
});

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) AccessibleViewRegistry.register({
	type, priority: 130, name: 'comments.' + type,
	getProvider: (accessor, target) => {
		const focused = target ?? getActiveElement();
		if (!isHTMLElement(focused)) return undefined;
		const thread = focused.closest<HTMLElement>('.ash-review-zone-panel');
		const panel = accessor.getOptional(IViewsService)?.getActiveViewWithId<CommentsPanel>(COMMENTS_VIEW_ID);
		if (!thread && !panel?.element.contains(focused)) return undefined;
		return new AccessibleContentProvider(AccessibleViewProviderId.Comments, { type },
			() => type === AccessibleViewType.Help
				? localize('comments.help', 'Use Alt+F9 and Shift+Alt+F9 to navigate discussions. Press Control or Command with Enter to submit a reply. Escape returns to the editor. In Comments, filter by file, author or text and choose a discussion to reveal it.')
				: thread?.innerText ?? panel?.accessibleContent() ?? '',
			() => focused.isConnected ? focused.focus() : panel?.focus(), AccessibilityVerbositySettingId.Comments);
	},
});
