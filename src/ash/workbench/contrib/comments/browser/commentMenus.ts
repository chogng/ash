import { addDisposableListener } from '../../../../base/browser/dom.js';
import type { IAction } from '../../../../base/common/actions.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IMenuService, MenuId } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IRange } from '../../../../editor/common/core/range.js';
import type { CommentController, CommentMessage, WorkspaceComment } from '../common/commentService.js';

function scopeComment(context: IContextKeyService, controller: CommentController, thread?: WorkspaceComment, message?: CommentMessage): void {
	context.createKey('commentController', controller.id ?? thread?.owner ?? '');
	context.createKey('commentControllerExtension', controller.extensionId ?? '');
	context.createKey('commentThread', thread?.contextValue ?? '');
	context.createKey('commentThreadIsEmpty', !thread?.messages.length);
	context.createKey('comment', message?.contextValue ?? '');
	context.createKey('canReply', thread?.canReply !== false);
	context.createKey('commentThreadState', thread?.resolved ? 'resolved' : 'unresolved');
}

function reference(controller: CommentController, thread?: WorkspaceComment, message?: CommentMessage) {
	return { controllerId: controller.id, registrationId: controller.registrationId, threadId: thread?.id, messageId: message?.id };
}

/** A provider may contribute several submit commands, or none for the current thread. */
export function commentFormActions(
	services: ServicesAccessor, lifetime: DisposableStore, input: HTMLElement, controller: CommentController,
	resource: URI, range: IRange | undefined, readText: () => string, thread?: WorkspaceComment, message?: CommentMessage,
): IAction[] {
	const keys = services.getOptional(IContextKeyService);
	const menus = services.getOptional(IMenuService);
	if (!keys || !menus || !controller.extensionId) return [];
	// A new discussion may offer providers with different when clauses in the same editor.
	const context = lifetime.add(keys.getContextKeyService(input).createScoped(input.ownerDocument.createElement('span')));
	scopeComment(context, controller, thread, message);
	const handle = reference(controller, thread, message);
	const options = {
		get arg() { return { $ashComment: { ...handle, resource: resource.toString(), range, text: readText() } }; },
	};
	const menu = message ? MenuId.CommentActions : MenuId.CommentThreadActions;
	return menus.getMenuActions(menu, context, options).flatMap(([, items]) => items);
}

/** Menu conditions and command arguments refer to the clicked discussion, even when another editor has focus. */
export function bindCommentMenus(
	services: ServicesAccessor, lifetime: DisposableStore, node: HTMLElement, thread: WorkspaceComment,
	target: 'view' | 'thread' | CommentMessage, render?: (action: IAction) => void,
): void {
	const keys = services.getOptional(IContextKeyService);
	const menus = services.getOptional(IMenuService);
	if (!keys || !menus) return;
	const context = lifetime.add(keys.createScoped(node));
	const message = typeof target === 'object' ? target : undefined;
	scopeComment(context, thread.controller, thread, message);
	const options = {
		arg: thread.controller.registrationId ? { $ashComment: reference(thread.controller, thread, message) }
			: { owner: thread.owner, threadId: thread.id, messageId: message?.id, resource: thread.resource }
	};
	if (render) {
		const ids = message ? [MenuId.for('comments/comment/title')]
			: [MenuId.for('comments/commentThread/title'), MenuId.for('comments/commentThread/additionalActions')];
		for (const id of ids) {
			for (const [, actions] of menus.getMenuActions(id, context, options)) {
				for (const action of actions) render(action);
			}
		}
	}
	const contextMenu = services.getOptional(IContextMenuService);
	if (!contextMenu) return;
	const menuId = MenuId.for(target === 'view' ? 'commentsView/commentThread/context'
		: message ? 'comments/commentThread/comment/context' : 'comments/commentThread/title/context');
	lifetime.add(addDisposableListener(node, 'contextmenu', event => {
		if (event.defaultPrevented || !menus.getMenuActions(menuId, context, options).length) return;
		event.stopPropagation();
		event.preventDefault();
		contextMenu.showContextMenu({
			menuId, menuActionOptions: options, contextKeyService: context,
			getAnchor: () => ({ x: event.clientX, y: event.clientY }),
		});
	}));
}
