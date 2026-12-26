import { h } from '../../../../base/browser/dom.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import * as baseColors from '../../../../platform/theme/common/colors/baseColors.js';
import { colorCssVariable } from '../../../../platform/theme/common/colorUtils.js';
import { asCssVariableName, sizeValueToCss } from '../../../../platform/theme/common/sizeUtils.js';
import { defineComponentFixture, defineThemedFixtureGroup } from './fixtureUtils.js';
import './foundations.css';

function sample(container: HTMLElement, variable: string, value: string): HTMLElement {
	const document = container.ownerDocument;
	const swatch = h(document, 'span', { className: 'fixture-swatch', attributes: { 'aria-hidden': 'true' } });
	container.append(h(document, 'div', { className: 'fixture-token' }, swatch, h(document, 'code', variable), h(document, 'span', value)));
	return swatch;
}

function sizes(prefix: 'spacing' | 'cornerRadius' | 'fontSize', description: string) {
	return defineComponentFixture({
		description,
		source: 'src/ash/platform/theme/common/sizes/baseSizes.ts',
		render: ({ container, theme }) => {
			for (const { id, value } of theme.sizeEntries) {
				if (!id.startsWith(prefix + '.')) continue;
				const variable = asCssVariableName(id);
				const swatch = sample(container, variable, sizeValueToCss(value));
				switch (prefix) {
					case 'spacing':
						swatch.style.width = `var(${variable})`;
						break;
					case 'cornerRadius':
						swatch.style.borderRadius = `var(${variable})`;
						break;
					case 'fontSize':
						swatch.textContent = 'Aa';
						swatch.style.fontSize = `var(${variable})`;
						break;
				}
			}
			return [container];
		},
	});
}

export default defineThemedFixtureGroup({ path: 'foundations/' }, {
	Colors: defineComponentFixture({
		description: 'Common text, surface, border and interaction colors from the selected theme.',
		source: 'src/ash/platform/theme/common/colors/baseColors.ts',
		render: ({ container, theme }) => {
			for (const id of Object.values(baseColors)) {
				const value = theme.getColor(id);
				if (!value) continue;
				const variable = colorCssVariable(id);
				sample(container, variable, value.toString()).style.background = `var(${variable})`;
			}
			return [container];
		},
	}),
	Typography: sizes('fontSize', 'Type sizes for headings, body text and labels.'),
	Spacing: sizes('spacing', 'The spacing scale for padding, margins and gaps.'),
	Radius: sizes('cornerRadius', 'Corner radii for compact controls, larger surfaces and round shapes.'),
	Icons: defineComponentFixture({
		description: 'Common action and navigation glyphs from the product icon font. Give each icon-only action an accessible name.',
		source: 'src/ash/base/common/lxicons.ts',
		render: ({ container }) => {
			const names = [
				'add', 'close', 'check', 'edit', 'copy', 'trash', 'search', 'filter', 'arrowRight', 'chevronDown',
				'folder', 'files', 'gitBranch', 'terminal', 'code', 'chat', 'sparkle', 'history', 'settings', 'refresh',
			] as const;
			const grid = h(container.ownerDocument, 'div', { className: 'fixture-icons' });
			for (const name of names) {
				const item = h(container.ownerDocument, 'div');
				appendIcon(Lxicon[name], item);
				item.append(h(container.ownerDocument, 'code', 'Lxicon.' + name));
				grid.append(item);
			}
			container.append(grid);
			return [container];
		},
	}),
});
