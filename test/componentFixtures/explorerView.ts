import './componentExplorer.css';
import { appendIcon } from '../../src/ash/base/browser/ui/lxicons/lxicon.js';
import { toDisposable, type DisposableStore } from '../../src/ash/base/common/lifecycle.js';
import { Lxicon } from '../../src/ash/base/common/lxicons.js';
import type { TestThemeService } from '../../src/ash/platform/theme/test/common/testThemeService.js';
import { controlValue, type ThemedFixture } from '../../src/ash/workbench/test/browser/componentFixtures/fixtureUtils.js';

const groups = new Map([
	['foundations', 'Foundations'],
	['actions', 'Actions'],
	['forms', 'Forms'],
	['navigation', 'Navigation'],
	['display', 'Display'],
	['layout', 'Layout'],
	['overlays', 'Overlays'],
	['feedback', 'Feedback'],
	['performance', 'Performance'],
	['agent', 'Agent'],
	['shared', 'Shared examples'],
	['editor', 'Editor'],
]);

function scenario(fixture: ThemedFixture): string {
	return fixture.id.slice(0, -fixture.theme.id.length - 1);
}

function title(path: string): string {
	return path.split('/').slice(1).join(' / ');
}

function copyButton(button: HTMLButtonElement, value: () => string): void {
	const label = button.textContent;
	let timeout: number | undefined;
	button.addEventListener('click', async () => {
		try {
			await navigator.clipboard.writeText(value());
			button.textContent = 'Copied';
		} catch {
			button.textContent = 'Copy failed';
		}
		window.clearTimeout(timeout);
		timeout = window.setTimeout(() => { button.textContent = label; }, 1800);
	});
}

export function mountExplorer(fixtures: readonly ThemedFixture[], initial: ThemedFixture, theme: TestThemeService,
	width: string, parameters: URLSearchParams, resources: DisposableStore): void {
	const list = document.querySelector<HTMLElement>('#fixtures')!;
	const filter = document.querySelector<HTMLInputElement>('#fixture-filter')!;
	const preview = document.querySelector<HTMLIFrameElement>('#preview')!;
	const status = document.querySelector<HTMLElement>('#status')!;
	const reverse = document.querySelector<HTMLButtonElement>('#reverse')!;
	const reset = document.querySelector<HTMLButtonElement>('#reset')!;
	const sources = document.querySelector<HTMLOListElement>('#stylesheets')!;
	const themes = document.querySelector<HTMLSelectElement>('#theme')!;
	const hosts = document.querySelector<HTMLSelectElement>('#host')!;
	hosts.value = parameters.get('host') === 'shared' ? 'shared' : 'agent';
	const widths = document.querySelector<HTMLSelectElement>('#width')!;
	const controls = document.querySelector<HTMLElement>('#controls')!;
	const fields = document.querySelector<HTMLElement>('#fields')!;
	const defaults = document.querySelector<HTMLButtonElement>('#defaults')!;
	const example = document.querySelector<HTMLElement>('#example')!;
	const heading = document.querySelector<HTMLElement>('#title')!;
	const description = document.querySelector<HTMLElement>('#description')!;
	const source = document.querySelector<HTMLElement>('#source')!;
	const exampleSource = document.querySelector<HTMLElement>('#example-source')!;
	const keyboard = document.querySelector<HTMLElement>('#keyboard')!;
	appendIcon(Lxicon.extensions, document.getElementById('brand-icon')!);
	appendIcon(Lxicon.search, document.getElementById('search-icon')!);
	copyButton(document.querySelector<HTMLButtonElement>('#copy-link')!, () => location.href);
	copyButton(document.querySelector<HTMLButtonElement>('#copy-code')!, () => example.textContent!);
	if (!import.meta.env.DEV) {
		reverse.hidden = reset.hidden = true;
		sources.closest('details')!.hidden = true;
	}
	widths.value = width;
	let selected = initial;
	let options = new URLSearchParams();
	const scenarios = new Map<string, ThemedFixture[]>();
	for (const entry of fixtures) {
		const path = scenario(entry);
		if (!scenarios.has(path)) scenarios.set(path, []);
		scenarios.get(path)!.push(entry);
	}

	const links = new Map<string, HTMLAnchorElement>();
	const previewQuery = (id: string): URLSearchParams => {
		const query = new URLSearchParams({ fixture: id });
		if (hosts.value === 'shared') query.set('host', hosts.value);
		if (widths.value) query.set('width', widths.value);
		return query;
	};
	const updateNavigation = (): void => {
		const term = filter.value.trim().toLowerCase();
		for (const [path, link] of links) {
			const variants = scenarios.get(path)!;
			const matches = variants.filter(item => [item.id, item.source, item.description].some(text => text?.toLowerCase().includes(term)));
			link.hidden = matches.length === 0;
			if (!matches.length) continue;
			const entry = matches.find(item => item.theme === selected.theme) ?? matches[0];
			link.dataset.fixture = entry.id;
			link.href = '?' + previewQuery(entry.id);
			link.title = entry.id;
			if (matches.length === 1) link.setAttribute('aria-label', entry.id);
			else link.removeAttribute('aria-label');
			if (entry === selected) link.setAttribute('aria-current', 'page');
			else link.removeAttribute('aria-current');
		}
		for (const group of list.children) (group as HTMLElement).hidden = !group.querySelector('a:not([hidden])');
		document.getElementById('no-results')!.hidden = !!list.querySelector('a:not([hidden])');
	};

	const showSources = (): void => {
		const api = preview.contentWindow!.componentFixture;
		const documents = api.documents();
		sources.replaceChildren(...api.order().map(index => {
			const item = document.createElement('li');
			const code = document.createElement('code');
			code.textContent = documents[index].source;
			item.append(code);
			return item;
		}));
	};

	const renderPreview = (propertiesOnly = false): void => {
		const query = previewQuery(selected.id);
		options.forEach((value, key) => query.set(key, value));
		history.replaceState(null, '', `?${query}`);
		defaults.disabled = options.size === 0;
		example.textContent = selected.playground?.example(options) ?? '';
		if (propertiesOnly && !reverse.disabled && preview.contentWindow?.componentFixture.setParameters) {
			preview.contentWindow.componentFixture.setParameters(options);
			return;
		}
		preview.style.height = '';
		status.textContent = `Loading ${selected.id}`;
		reverse.disabled = reset.disabled = true;
		preview.title = `Component fixture: ${selected.id}`;
		preview.src = `./componentFixture.html?${query}&preview`;
	};

	const configure = (params: URLSearchParams): void => {
		fields.replaceChildren();
		options = new URLSearchParams();
		for (const [key, control] of Object.entries(selected.playground?.controls ?? {})) {
			const initialValue = controlValue(control, null);
			const value = controlValue(control, params.get(key));
			const label = document.createElement('label');
			label.textContent = key;
			const field = typeof control === 'boolean' ? document.createElement('input') : document.createElement('select');
			if (field instanceof HTMLInputElement) {
				field.type = 'checkbox';
				field.checked = value === true;
			} else if (typeof control !== 'boolean') {
				field.replaceChildren(...control.map(item => new Option(item, item)));
				field.value = String(value);
			}
			const commit = (next: string | boolean): void => {
				if (next === initialValue) options.delete(key);
				else options.set(key, String(next));
			};
			commit(value);
			field.addEventListener('change', () => {
				commit(field instanceof HTMLInputElement ? field.checked : field.value);
				renderPreview(true);
			});
			label.append(field);
			fields.append(label);
		}
	};

	const select = (entry: ThemedFixture, params: URLSearchParams): void => {
		selected = entry;
		const path = scenario(entry);
		const category = path.split('/')[0];
		document.getElementById('section')!.textContent = groups.get(category) ?? category;
		heading.textContent = title(path);
		document.title = `${heading.textContent} · Ash UI`;
		description.textContent = entry.description ?? '';
		description.hidden = !entry.description;
		controls.hidden = document.getElementById('usage')!.hidden = !entry.playground;
		preview.classList.toggle('tall', ['shared', 'editor', 'overlays'].includes(category));
		source.hidden = false;
		exampleSource.textContent = window.componentExplorer.catalog.find(item => item.id === entry.id)!.exampleSource;
		source.querySelector('code')!.textContent = entry.source ?? '';
		keyboard.hidden = !entry.keyboard;
		keyboard.querySelector('p')!.textContent = entry.keyboard ?? '';
		theme.setColorTheme(entry.theme);
		themes.replaceChildren(...scenarios.get(path)!.map(item => new Option(item.theme.label, item.theme.id)));
		themes.value = entry.theme.id;
		configure(params);
		updateNavigation();
		renderPreview();
	};

	for (const category of new Set([...groups.keys(), ...Array.from(scenarios.keys(), path => path.split('/')[0])])) {
		const group = document.createElement('div');
		const label = document.createElement('h2');
		label.textContent = groups.get(category) ?? category;
		group.append(label);
		for (const [path, variants] of scenarios) {
			if (!path.startsWith(category + '/')) continue;
			const link = document.createElement('a');
			link.textContent = title(path);
			link.addEventListener('click', event => {
				if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
				event.preventDefault();
				select(variants.find(item => item.id === link.dataset.fixture)!, new URLSearchParams());
				document.querySelector('main > section')!.scrollTop = 0;
			});
			links.set(path, link);
			group.append(link);
		}
		if (group.childElementCount > 1) list.append(group);
	}
	filter.addEventListener('input', updateNavigation);
	themes.addEventListener('change', () => {
		const entry = scenarios.get(scenario(selected))!.find(item => item.theme.id === themes.value)!;
		select(entry, new URLSearchParams(options));
	});
	for (const field of [hosts, widths]) field.addEventListener('change', () => {
		updateNavigation();
		renderPreview();
	});
	defaults.addEventListener('click', () => {
		configure(new URLSearchParams());
		renderPreview(true);
		fields.querySelector<HTMLElement>('input,select')?.focus();
	});
	const ready = (event: MessageEvent): void => {
		if (event.origin !== location.origin || event.source !== preview.contentWindow || event.data?.type !== 'ash-component-fixture-ready' || event.data.id !== selected.id) return;
		if (preview.contentWindow!.location.href !== preview.src) return;
		if (selected.id.startsWith('foundations/')) {
			preview.style.height = preview.contentDocument!.querySelector<HTMLElement>('.ash-component-fixture')!.offsetHeight + 'px';
		}
		status.textContent = selected.id;
		reverse.disabled = reset.disabled = false;
		showSources();
	};
	window.addEventListener('message', ready);
	resources.add(toDisposable(() => window.removeEventListener('message', ready)));
	reverse.addEventListener('click', () => {
		const api = preview.contentWindow!.componentFixture;
		api.setOrder(api.order().reverse());
		showSources();
	});
	reset.addEventListener('click', () => { preview.contentWindow!.componentFixture.resetStyles(); showSources(); });
	select(initial, parameters);
	if (parameters.has('fixture')) links.get(scenario(initial))?.scrollIntoView({ block: 'nearest' });
}
