import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';

export const sheet = ArtifactKindContext.isEqualTo('sheet');
export const editable = new RawContextKey<boolean>('sessions.sheet.editable', false);
export const askAvailable = new RawContextKey<boolean>('sessions.sheet.canAsk', false);
export const historyFocus = new RawContextKey<boolean>('sessions.sheet.historyFocus', false);
export const canUndo = new RawContextKey<boolean>('sessions.sheet.canUndo', false);
export const canRedo = new RawContextKey<boolean>('sessions.sheet.canRedo', false);
export const canDeleteRow = new RawContextKey<boolean>('sessions.sheet.canDeleteRow', false);
export const canDeleteColumn = new RawContextKey<boolean>('sessions.sheet.canDeleteColumn', false);
export const hasDropdown = new RawContextKey<boolean>('sessions.sheet.hasDropdown', false);
export const filterViewActive = new RawContextKey<boolean>('sessions.sheet.filterViewActive', false);
export const sheetGridActive = ContextKeyExpr.and(sheet, ContextKeyExpr.not(filterViewActive.key));
export const editing = ContextKeyExpr.and(sheetGridActive, editable.isEqualTo(true));
