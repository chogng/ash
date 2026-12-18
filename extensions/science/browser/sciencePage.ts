import type { WorkbenchEvent, WorkbenchRequest } from '../../../sdk/browser/agentWorkbench.js';
import content from './content.json' with { type: 'json' };
import './sciencePage.css';

declare function acquireAshWebviewApi(): { postMessage(request: WorkbenchRequest): void; };
const host = acquireAshWebviewApi();
const svgNamespace = 'http://www.w3.org/2000/svg';
const paths = {
	next: 'M9 5l7 7-7 7', previous: 'M15 5l-7 7 7 7', arrow: 'M4 12h16M13 5l7 7-7 7',
	close: 'M5 5l14 14M19 5L5 19', refresh: 'M3 4v6h6M3 10a9 9 0 1 1 1 7',
	telescope: 'M2 9l17-6 3 9-18 3zM7 8l2 6m6-9 2 8m-6 1-5 8m5-8 5 8m-5-8v8',
	extensions: 'M3 3h7v7H3zM3 13h7v7H3zM13 13h7v7h-7zM17 2l5 5-5 5-5-5z',
};

function drawing(path: string, viewBox = '0 0 24 24') {
	const svg = document.createElementNS(svgNamespace, 'svg');
	svg.setAttribute('viewBox', viewBox);
	svg.setAttribute('aria-hidden', 'true');
	const line = document.createElementNS(svgNamespace, 'path');
	line.setAttribute('d', path);
	svg.append(line);
	return svg;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
	const node = document.createElement(tag);
	node.className = className;
	if (text) node.textContent = text;
	return node;
}

function button(label: string, className: string, click: () => void, icon?: keyof typeof paths) {
	const node = element('button', className);
	node.type = 'button';
	node.onclick = click;
	if (icon) {
		node.title = label;
		node.setAttribute('aria-label', label);
		node.append(drawing(paths[icon]));
	} else node.textContent = label;
	return node;
}

function render(info: Extract<WorkbenchEvent, { type: 'initialize'; }>) {
	const language = /^zh-(cn|hans)$/i.test(info.language) ? 'zh-CN' : 'en';
	document.documentElement.lang = language;
	const text = (value: { en: string; 'zh-CN': string; }) => value[language];
	const message = (key: keyof typeof content.messages) => text(content.messages[key]);
	const header = element('header', 'header');
	header.append(element('h1', '', info.title), element('span', 'badge', content.badge));
	const body = element('main', 'body');
	const intro = element('section', 'intro');
	const start = button(message('start'), 'primary', () => host.postMessage({ type: 'draft', prompt: '' }));
	start.append(drawing(paths.arrow));
	intro.append(element('h2', '', text(content.headline)), element('p', '', text(content.description)), start);
	const tasks = element('section', 'tasks');
	tasks.setAttribute('aria-label', message('tasks'));
	const pages = element('div', 'pages');
	const query = element('div', 'query');
	body.append(intro, tasks, pages, query);
	const cards = content.tasks.map(task => {
		const hint = text(task.hint);
		const card = button(text(task.label), 'card', () => {
			query.replaceChildren();
			const prompt = text(task.prompt);
			if (!task.query) {
				const picks = task.picks?.map(pick => 'extensions' in pick && pick.extensions
					? { kind: 'file' as const, label: text(pick.label), extensions: pick.extensions }
					: { kind: 'folder' as const, label: text(pick.label) });
				host.postMessage({ type: 'draft', prompt, picks });
				return;
			}
			const row = element('div', 'field');
			const input = element('input', '');
			input.placeholder = text(task.query);
			input.setAttribute('aria-label', input.placeholder);
			input.maxLength = 300;
			const submit = () => {
				if (input.value.trim()) host.postMessage({ type: 'draft', prompt, query: input.value.trim() });
			};
			const create = button(message('draft'), 'secondary', submit);
			create.disabled = true;
			input.oninput = () => create.disabled = !input.value.trim();
			const close = () => { query.replaceChildren(); card.focus(); };
			row.onkeydown = event => {
				if (event.isComposing) return;
				if (event.key === 'Escape') close();
				if (event.key === 'Enter' && event.target === input) submit();
			};
			row.append(input, create, button(message('close'), 'quiet', close, 'close'));
			query.append(row, element('p', '', hint));
			input.focus();
		});
		card.title = hint;
		card.setAttribute('aria-description', hint);
		const art = element('span', 'drawing');
		art.append(drawing(task.drawing, '0 0 96 80'));
		card.prepend(art);
		tasks.append(card);
		return card;
	});
	let first = 0;
	let count = 4;
	const position = element('span', '');
	position.setAttribute('role', 'status');
	const paginate = (delta: number) => {
		const total = Math.ceil(cards.length / count);
		const page = (Math.floor(first / count) + delta + total) % total;
		first = page * count;
		tasks.style.gridTemplateColumns = `repeat(${count}, minmax(0, 1fr))`;
		cards.forEach((card, i) => card.hidden = i < first || i >= first + count);
		pages.hidden = total <= 1;
		position.textContent = message('page').replace('{0}', String(page + 1)).replace('{1}', String(total));
		if (delta) query.replaceChildren();
	};
	pages.append(button(message('previous'), 'quiet', () => paginate(-1), 'previous'),
		position, button(message('next'), 'quiet', () => paginate(1), 'next'));
	const resize = new ResizeObserver(([entry]) => {
		const next = Math.max(1, Math.min(4, Math.floor(entry.contentRect.width / 142)));
		if (next === count) return;
		const focus = cards.findIndex(card => card === document.activeElement);
		if (focus >= 0) first = focus;
		count = next;
		paginate(0);
	});
	resize.observe(tasks);
	paginate(0);

	const heading = element('div', 'heading');
	heading.append(element('h2', '', message('plugins')),
		button(message('refresh'), 'quiet', () => host.postMessage({ type: 'refresh' }), 'refresh'));
	const plugins = element('div', 'plugins');
	body.append(heading, plugins);
	function plugin(id: string, name: string, description: string, icon: 'telescope' | 'extensions') {
		const item = button(name, 'plugin', () => host.postMessage({ type: 'manage', id, name }));
		const status = element('span', 'status');
		item.replaceChildren(drawing(paths[icon]), element('span', '', name), status, element('span', 'detail', description));
		plugins.append(item);
		return status;
	}
	plugin(info.id, info.title, `${info.id} · ${info.version}`, 'telescope').textContent = message('on');
	const related = content.related.map(item => ({ id: item.id, node: plugin(item.id, item.name, text(item.description), 'extensions') }));
	const services = content.services.map(service => {
		const row = element('div', 'service');
		const status = element('span', 'status', message('noStatus'));
		row.append(element('span', '', text(service.label)), status);
		body.append(row);
		return { id: service.id, node: status };
	});
	document.body.append(header, body);
	return {
		focus: () => (query.querySelector('input') ?? start).focus({ preventScroll: true }),
		update(event: Extract<WorkbenchEvent, { type: 'status'; }>) {
			for (const { id, node } of related) node.textContent = message(event.installed.includes(id) ? 'installed' : 'browse');
			for (const { id, node } of services) node.textContent = event.servers[id] ?? message('noStatus');
		},
	};
}

let page: ReturnType<typeof render> | undefined;
window.addEventListener('message', (event: MessageEvent<WorkbenchEvent>) => {
	if (event.source !== window.parent) return;
	const data = event.data;
	switch (data.type) {
		case 'initialize': page ??= render(data); break;
		case 'theme':
			for (const [key, value] of Object.entries(data.tokens)) document.documentElement.style.setProperty('--science-' + key, value);
			document.documentElement.classList.toggle('high-contrast', data.highContrast);
			break;
		case 'status': page?.update(data); break;
		case 'focus': page?.focus(); break;
	}
});
