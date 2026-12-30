import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { ArtifactLinkTargetRegistry } from '../../artifact/common/artifactLinkTargets.js';
import { dashboardHref, dataHref } from '../common/dataDocument.js';
import { visualTitle } from './dataCharts.js';
import type { DataEditorWidget } from './dataEditorWidget.js';
import { labels } from './dataLabels.js';
import { registerDraftLinkActions } from '../../artifact/browser/artifactLinkCommands.js';
import { Keybinding, logicalKey } from '../../../../base/common/keybindings.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, type ContextKeyExpression, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import type { RegisterDraftAction } from '../../artifact/browser/artifactDraftEditor.js';

export const dataLinkProperties = new MenuId('data.linkProperties');
export const cardLinked = new RawContextKey<boolean>('sessions.data.cardLinked', false);
export const dataLinkFocus = new RawContextKey<boolean>('sessions.data.linkFocus', false);
export const canUndoLink = new RawContextKey<boolean>('sessions.data.canUndoLink', false);
export const canRedoLink = new RawContextKey<boolean>('sessions.data.canRedoLink', false);

export function registerDataLinkActions(register: RegisterDraftAction<DataEditorWidget>, card: ContextKeyExpression, options: MenuId): void {
	const data = ArtifactKindContext.isEqualTo('data');
	const shortcutWhen = dataLinkFocus.isEqualTo(true);
	registerDraftLinkActions(register, dataLinkTargets, {
		prefix: 'data', context: Menus.DataCardContext, properties: dataLinkProperties, additionalMenu: options,
		available: data, shortcutWhen, link: { available: card, editable: card, linked: cardLinked },
	});
	for (const redo of [false, true]) {
		register({
			id: redo ? 'data.redoLink' : 'data.undoLink',
			title: redo ? localize('sessions.artifacts.links.redo', 'Redo link change') : localize('sessions.artifacts.links.undo', 'Undo link change'),
			precondition: ContextKeyExpr.and(data, (redo ? canRedoLink : canUndoLink).isEqualTo(true)),
			keybinding: { primary: Keybinding.single(logicalKey('z', { primaryKey: true, shiftKey: redo })), when: shortcutWhen, priority: 1100 },
		}, editor => editor.source.restoreLink(redo));
	}
}

const registry = new ArtifactLinkTargetRegistry<DataEditorWidget>();

registry.register({
	id: 'data.dashboard', order: 10, label: labels.dashboard,
	provide: editor => [{
		href: dashboardHref, label: editor.source.title.get() || labels.dashboard, icon: Lxicon.layoutGrid,
		aliases: [labels.dashboard], open: () => editor.navigate('dashboard'),
	}],
});
registry.register({
	id: 'data.widgets', order: 20, label: labels.visuals,
	provide: editor => editor.source.dashboard.widgets.map((widget, index) => ({
		href: dataHref('widget', widget.id),
		label: widget.type === 'text' ? widget.title!.trim().split(/\r?\n/u)[0].slice(0, 100) || labels.text : visualTitle(editor.source, widget),
		description: labels[widget.type] + ' · ' + (index + 1),
		icon: widget.type === 'text' ? Lxicon.fileText : widget.type === 'table' ? Lxicon.sheets : Lxicon.chartColumn,
		open: () => editor.navigate('widget:' + widget.id),
	})),
});
registry.register({
	id: 'data.sources', order: 30, label: labels.sources,
	provide: editor => editor.source.datasets.map(({ id, source }, index) => ({
		href: dataHref('source', id), label: source?.name ?? labels.manual, description: labels.source + ' · ' + (index + 1),
		icon: Lxicon.database, open: () => editor.navigate('source:' + id),
	})),
});

export function dataLinkTargets(editor: DataEditorWidget) {
	return registry.getTargets(editor, localize('sessions.artifacts.links.searchData', 'Paste a link or search cards and sources'));
}
