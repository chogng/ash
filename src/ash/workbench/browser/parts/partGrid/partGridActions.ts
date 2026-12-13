import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { getWindowId } from '../../../../base/browser/window.js';
import { isWindowCommandContext } from '../../../common/windowCommandContext.js';
import { partGridEdges, type PartGridEdge } from '../../../common/partGrid.js';
import { ActiveEditorContext, EditorPartInPartGridContext, EditorPartMovableContext, EditorPartSupportsGroupSplittingContext } from '../../../common/contextkeys.js';
import { IEditorPartsService } from '../editor/editorParts.js';
import { PartGrid } from './partGrid.js';

const edgeCommands: Record<PartGridEdge, () => ReturnType<typeof localize2>> = {
	left: () => localize2({ bundle: 'ash.workbench', key: 'chatWindow.moveLeft' }, 'Move Editor to Left Window Edge'),
	right: () => localize2({ bundle: 'ash.workbench', key: 'chatWindow.moveRight' }, 'Move Editor to Right Window Edge'),
	top: () => localize2({ bundle: 'ash.workbench', key: 'chatWindow.moveTop' }, 'Move Editor to Top Window Edge'),
	bottom: () => localize2({ bundle: 'ash.workbench', key: 'chatWindow.moveBottom' }, 'Move Editor to Bottom Window Edge'),
};

const canMoveEditor = ContextKeyExpr.and(
	EditorPartInPartGridContext.isEqualTo(true),
	EditorPartSupportsGroupSplittingContext.isEqualTo(true),
	ContextKeyExpr.has(ActiveEditorContext.key),
);

function registerMove(id: string, edge: PartGridEdge, title: ReturnType<typeof localize2>, kind: 'part' | 'editor' | 'window'): void {
	registerAction2(class extends Action2 {
		constructor() {
			super({ id, title, f1: true, precondition: kind === 'part' ? EditorPartMovableContext.isEqualTo(true) : canMoveEditor });
		}

		override run(accessor: ServicesAccessor, ...args: unknown[]): void | Promise<void> {
			const part = accessor.get(IEditorPartsService).activePart;
			const grid = PartGrid.findPart(part);
			if (!grid) return;
			const window = args.find(isWindowCommandContext);
			if (window && window.windowId !== getWindowId(grid.element.ownerDocument.defaultView!)) return;
			if (kind === 'part') grid.moveCell(part, { edge });
			else return grid.moveActiveEditor(part, edge, kind === 'window');
		}
	});
}

for (const [id, edge, title] of [
	['workbench.action.movePartLeft', 'left', localize2({ bundle: 'ash.workbench', key: 'movePartLeft' }, 'Move Part Left')],
	['workbench.action.movePartRight', 'right', localize2({ bundle: 'ash.workbench', key: 'movePartRight' }, 'Move Part Right')],
	['workbench.action.movePartUp', 'top', localize2({ bundle: 'ash.workbench', key: 'movePartUp' }, 'Move Part Up')],
	['workbench.action.movePartDown', 'bottom', localize2({ bundle: 'ash.workbench', key: 'movePartDown' }, 'Move Part Down')],
] as const) registerMove(id, edge, title, 'part');

for (const [id, edge, title] of [
	['workbench.action.moveEditorIntoNewPartLeft', 'left', localize2({ bundle: 'ash.workbench', key: 'moveEditorIntoNewPartLeft' }, 'Move Editor into New Part Left')],
	['workbench.action.moveEditorIntoNewPartRight', 'right', localize2({ bundle: 'ash.workbench', key: 'moveEditorIntoNewPartRight' }, 'Move Editor into New Part Right')],
	['workbench.action.moveEditorIntoNewPartAbove', 'top', localize2({ bundle: 'ash.workbench', key: 'moveEditorIntoNewPartAbove' }, 'Move Editor into New Part Above')],
	['workbench.action.moveEditorIntoNewPartBelow', 'bottom', localize2({ bundle: 'ash.workbench', key: 'moveEditorIntoNewPartBelow' }, 'Move Editor into New Part Below')],
] as const) registerMove(id, edge, title, 'editor');

// Window-edge commands retain their public IDs and target the outer split even from a nested part.
for (const edge of partGridEdges) {
	registerMove(`workbench.action.chatWindow.moveEditor.${edge}`, edge, edgeCommands[edge](), 'window');
}
