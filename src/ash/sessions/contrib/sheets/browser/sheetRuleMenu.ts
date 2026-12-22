import { Separator, type IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { ArtifactToolbarMenu } from '../../artifact/browser/widget/artifactToolbar.js';
import { rangeLabel, ruleKinds, ruleLabel } from '../../table/browser/ruleLabels.js';
import type { ConditionalFormat } from '../../table/common/conditionalFormats.js';
import { SheetValueMenu } from './sheetTextMenu.js';

const icons = { highlight: Lxicon.highlightCells, colorScale: Lxicon.colorScale, dataBar: Lxicon.dataBar };

export function sheetRuleMenu(
	rules: readonly ConditionalFormat[],
	edit: (kind: ConditionalFormat['kind'], index?: number) => void,
	save: (next: ConditionalFormat[]) => void,
): ArtifactToolbarMenu {
	const create = (kind: ConditionalFormat['kind']): IAction => ({
		id: 'sheet.rules.' + kind, label: ruleKinds[kind], icon: icons[kind], tooltip: '', enabled: true, run: () => edit(kind),
	});
	const entries = rules.map((rule, index) => {
		const id = 'sheet.rule.' + index;
		const move = (direction: number) => {
			const next = [...rules];
			next.splice(index, 1);
			next.splice(index + direction, 0, rule);
			save(next);
		};
		const up = localize({ bundle: 'ash.artifacts', key: 'ruleUp' }, 'Move up');
		const down = localize({ bundle: 'ash.artifacts', key: 'ruleDown' }, 'Move down');
		const remove = localize({ bundle: 'ash.artifacts', key: 'ruleDelete' }, 'Remove rule');
		const inlineActions: IAction[] = [
			{ id: id + '.up', label: up, tooltip: up, icon: Lxicon.arrowUp, enabled: index > 0, run: () => move(-1) },
			{ id: id + '.down', label: down, tooltip: down, icon: Lxicon.arrowDown, enabled: index < rules.length - 1, run: () => move(1) },
			{ id: id + '.remove', label: remove, tooltip: remove, icon: Lxicon.trash, enabled: true, run: () => save(rules.filter((_, i) => i !== index)) },
		];
		return {
			id, label: ruleLabel(rule), labelDescription: rangeLabel(rule.range), enabled: true, tooltip: '',
			class: 'ash-sheet-rule-row ash-sheet-swatch', icon: Lxicon.primitiveSquareFilled, iconColor: rule.color,
			inlineActions, run: () => edit(rule.kind, index),
		};
	});
	const show = localize({ bundle: 'ash.artifacts', key: 'ruleList' }, 'Show rules');
	return new ArtifactToolbarMenu('sheet.conditionalFormat', localize({ bundle: 'ash.artifacts', key: 'conditionalFormat' }, 'Conditional formatting'), [
		create('highlight'), create('colorScale'), create('dataBar'), new Separator(),
		entries.length ? new SheetValueMenu('sheet.rules.list', show, Lxicon.listUnordered, String(entries.length), entries)
			: { id: 'sheet.rules.list', label: show, enabled: false, icon: Lxicon.listUnordered, tooltip: '', run: () => { } },
	], Lxicon.conditionalFormat, 'automatic');
}
