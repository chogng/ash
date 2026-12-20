import { getActiveDocument } from '../../../../../base/browser/dom.js';
import { Dialog } from '../../../../../base/browser/ui/dialog/dialog.js';
import { DisposableStore, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { isNative } from '../../../../../base/common/platform.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { createWorkbenchDialogOptions, type WorkbenchDialogHost } from '../../../../browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { IChatWidgetService, type IChatWidget } from '../chat.js';
import { ChatPetJumpGame } from '../widget/chatPetJumpGame.js';

function activeChat(accessor: ServicesAccessor): IChatWidget | undefined {
	const widgets = accessor.get(IChatWidgetService);
	const document = getActiveDocument();
	const visible = widgets.getAllWidgets().filter(widget => widget.visible && widget.domNode.ownerDocument === document && !widget.model?.inputState.aiDisabled);
	return visible.find(widget => widget.domNode.contains(document.activeElement))
		?? visible.find(widget => widget === widgets.lastFocusedWidget)
		?? (visible.length === 1 ? visible[0] : undefined);
}

async function showChatDialog(widget: IChatWidget, title: string, render: (body: HTMLElement) => IDisposable, hostService?: WorkbenchDialogHost): Promise<void> {
	using lifetime = new DisposableStore();
	const { sessionId, threadId } = widget;
	const dialog = lifetime.add(new Dialog(widget.domNode, title, [localize('accessibility.close', 'Close')], createWorkbenchDialogOptions({
		renderBody: body => { lifetime.add(render(body)); },
		cancelId: 0,
		disableDefaultAction: true,
	}, hostService)));
	lifetime.add(widget.onDidHide(() => dialog.dispose()));
	lifetime.add(widget.onDidChangeViewModel(() => {
		if (widget.sessionId !== sessionId || widget.threadId !== threadId || widget.model?.inputState.aiDisabled) dialog.dispose();
	}));
	await dialog.show();
}

export function registerChatDialogActions(): void {
	if (!isNative) return;
	const available = ChatContextKeys.enabled.isEqualTo(true);
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.playPetJumpGame',
				title: localize2('chat.petJump.action', 'Play Mossball Jump'),
				f1: true,
				precondition: available,
				menu: { id: MenuId.ChatTitle, group: 'chatActions', order: 6, when: available },
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			const widget = activeChat(accessor);
			if (!widget) return;
			const instantiation = accessor.get(IInstantiationService);
			await showChatDialog(widget, localize('chat.petJump.title', 'Mossball Jump'), body => instantiation.createInstance(ChatPetJumpGame, body), accessor.getOptional(IHostService));
		}
	});
}
