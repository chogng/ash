import { DisposableStore, MutableDisposable, toDisposable } from '../../src/ash/base/common/lifecycle.js';
import { TestThemeService } from '../../src/ash/platform/theme/test/common/testThemeService.js';
import type { ThemedFixture } from '../../src/ash/workbench/test/browser/componentFixtures/fixtureUtils.js';
import { bindTestColorTheme } from '../fixtures/browser/themeFixture.js';
/** Owns document slots, never copies or reparses CSS into replacement stylesheets. */
class StylesheetOrder {
	private readonly documents: readonly { node: HTMLStyleElement; slot: Comment; source: string; text: string; position: number; }[];

	constructor(private readonly document: Document) {
		this.documents = [...document.querySelectorAll<HTMLStyleElement>('style[data-vite-dev-id]')].map(node => {
			const slot = document.createComment('fixture stylesheet slot');
			node.before(slot);
			return { node, slot, source: node.dataset.viteDevId!, text: node.textContent ?? '', position: [...document.styleSheets].indexOf(node.sheet!) };
		});
		if (import.meta.env.DEV && !this.documents.length) throw new Error('Component fixtures require Vite development stylesheet metadata');
	}

	manifest() {
		return this.documents.map(({ source, text, position }, index) => ({ index, source, text, position }));
	}

	order(): number[] {
		return [...this.document.styleSheets].flatMap(sheet => {
			const index = this.documents.findIndex(entry => entry.node === sheet.ownerNode);
			return index < 0 ? [] : [index];
		});
	}

	setOrder(order: readonly number[]): void {
		// This is also the interactive explorer's input boundary.
		if (order.length !== this.documents.length || new Set(order).size !== order.length || order.some(index => !Number.isInteger(index) || index < 0 || index >= order.length)) {
			throw new Error('Stylesheet order must be a permutation of the manifest indices');
		}
		if (this.document.querySelectorAll('style[data-vite-dev-id]').length !== this.documents.length || this.documents.some(({ node, text }) => !node.isConnected || node.textContent !== text)) {
			throw new Error('Stylesheets changed during the scan; reload the fixture');
		}
		for (const [index, { slot }] of this.documents.entries()) slot.after(this.documents[order[index]].node);
	}

	reset(): void {
		for (const { node, slot } of this.documents) slot.after(node);
	}

	dispose(): void {
		this.reset();
		for (const { slot } of this.documents) slot.remove();
	}

	[Symbol.dispose](): void { this.dispose(); }
}

const modules = import.meta.glob<{ default: readonly ThemedFixture[]; }>('../../src/**/*.fixture.ts', { eager: true });
const fixtures = Object.entries(modules).flatMap(([file, module]) =>
	module.default.map(fixture => ({ ...fixture, exampleSource: file.replace(/^\.\.\/\.\.\//u, '') }))).sort((left, right) => left.id.localeCompare(right.id));
if (new Set(fixtures.map(fixture => fixture.id)).size !== fixtures.length) throw new Error('Duplicate component fixture id');
const catalog = fixtures.map(({ id, name, theme, labels, description, source, exampleSource, keyboard, playground }) => ({
	id, name, theme: theme.id, labels: labels ?? [], source, exampleSource, description, keyboard, controls: playground?.controls,
	preview: 'componentExplorer.html?fixture=' + encodeURIComponent(id),
}));
const resources = new DisposableStore();
window.addEventListener('pagehide', () => resources.dispose(), { once: true });

declare global {
	interface Window {
		componentExplorer: { readonly catalog: typeof catalog; };
		componentFixture: {
			readonly id: string;
			readonly selectors: readonly string[];
			setParameters?(parameters: URLSearchParams): void;
			documents(): ReturnType<StylesheetOrder['manifest']>;
			order(): number[];
			setOrder(order: readonly number[]): void;
			resetStyles(): void;
			refreshStyles(): void;
		};
	}
}

const params = new URL(location.href).searchParams;
const requested = params.get('fixture');
const requestedWidth = params.get('width');
const width = requestedWidth === '320' || requestedWidth === '768' ? requestedWidth : '';
const fixture = requested === null
	? fixtures.find(entry => entry.id === 'actions/Button/ash-light') ?? fixtures[0]
	: fixtures.find(entry => entry.id === requested);
if (!fixture) {
	const error = document.createElement('p');
	error.role = 'alert';
	error.textContent = `Unknown component fixture: ${requested ?? '(empty catalog)'}`;
	document.body.replaceChildren(error);
	document.body.dataset.error = 'true';
} else {
	const preview = params.has('preview');
	const agent = document.body.dataset.mode === 'fixture' && preview && params.get('host') !== 'shared'
		? (await import('./agentWindowPreview.js')).createAgentWindowPreview(document.body, fixture.theme)
		: undefined;
	const theme = resources.add(new TestThemeService(agent?.theme ?? fixture.theme));
	resources.add(bindTestColorTheme(theme, document.documentElement));
	if (document.body.dataset.mode === 'fixture') {
		const container = document.createElement('section');
		container.className = 'ash-component-fixture';
		container.style.width = width ? `${width}px` : '420px';
		if (width) container.style.boxSizing = 'border-box';
		container.style.padding = '8px';
		// Keep the raw screenshot and CSS-order fixtures independent of the window skin.
		const host = agent?.host ?? document.body;
		host.append(container);
		resources.add(toDisposable(() => container.remove()));
		if (preview) {
			host.classList.add('in-explorer');
			if (fixture.playground) host.classList.add('playground-preview');
			else if (!/^(foundations|shared|editor|overlays)\//u.test(fixture.id)) host.classList.add('centered-preview');
			if (!width) {
				container.style.maxWidth = '100%';
				if (fixture.id.startsWith('foundations/')) container.style.width = '100%';
			}
		}
		const disposableStore = resources.add(new DisposableStore());
		const context = { container, disposableStore, theme: theme.getColorTheme() };
		await fixture.render({ ...context, parameters: params });
		await document.fonts.ready;
		const styles = resources.add(new MutableDisposable<StylesheetOrder>());
		const refresh = (): void => { styles.clear(); styles.value = new StylesheetOrder(document); };
		refresh();
		window.componentFixture = {
			id: fixture.id,
			// Only replace the component. The frame, stylesheets and keyboard focus in the inspector survive.
			setParameters: preview && fixture.playground ? parameters => {
				disposableStore.clear();
				container.replaceChildren();
				fixture.playground!.mount({ ...context, parameters });
			} : undefined,
			selectors: ['[data-fixture-target]'],
			documents: () => styles.value!.manifest(), order: () => styles.value!.order(),
			setOrder: order => styles.value!.setOrder(order), resetStyles: () => styles.value!.reset(), refreshStyles: refresh,
		};
		document.body.dataset.ready = 'true';
		window.parent.postMessage({ type: 'ash-component-fixture-ready', id: fixture.id }, location.origin);
	} else {
		const { mountExplorer } = await import('./explorerView.js');
		window.componentExplorer = { catalog };
		mountExplorer(fixtures, fixture, theme, width, params, resources);
		document.body.dataset.ready = 'true';
	}
}
