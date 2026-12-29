interface Selector {
	readonly text: string;
	readonly offset: number;
}

function selectors(contents: string): Selector[] {
	// Keep offsets while excluding examples and braces embedded in strings.
	const source = contents.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, value => ' '.repeat(value.length));
	return [...source.matchAll(/([^{};]+)\{/g)].filter(match => !match[1]!.trimStart().startsWith('@')).map(match => ({ text: match[1]!, offset: match.index }));
}

export function findRootAnchoredHas(contents: string): number | undefined {
	for (const selector of selectors(contents)) {
		for (const root of selector.text.matchAll(/(?:^|[\s,>+~])(?:body|html|:root|\.ash-workbench|\.ash-(?:code-)?sessions-window|\.ash-sessions-workbench-layout|\.ash-sessions-chat-slot|\.ash-chat-input-part)(?![\w-])/g)) {
			let depth = 0;
			for (let index = root.index + root[0].length; index < selector.text.length; index++) {
				const character = selector.text[index]!;
				if (depth === 0 && /[\s,>+~]/.test(character)) { break; }
				if (depth === 0 && selector.text.slice(index).startsWith(':has(')) {
					return selector.offset + index;
				}
				if (character === '(') { depth++; }
				if (character === ')') { depth--; }
			}
		}
	}
	return undefined;
}

export function findClassAttributeSubstringSelector(contents: string): number | undefined {
	for (const selector of selectors(contents)) {
		const match = /\[\s*class\s*[*^$]\s*=/i.exec(selector.text);
		if (match) { return selector.offset + match.index; }
	}
	return undefined;
}

export function findWorkbenchSelector(contents: string): number | undefined {
	for (const selector of selectors(contents)) {
		const match = /\.ash-workbench(?![\w-])/.exec(selector.text);
		if (match) { return selector.offset + match.index; }
	}
	return undefined;
}

/** Shared Sessions components own their selectors and tokens. Only the Agent Window owns its shell. */
export function findSessionsReference(contents: string, owner: 'shared' | 'sessions' = 'shared'): number | undefined {
	for (const selector of selectors(contents)) {
		const match = owner === 'sessions'
			? /\.ash-(?:sessions-window|code-sessions-window|sessions-workbench-layout)(?![\w-])/.exec(selector.text)
			: /\.ash-(?:sessions-[\w-]+|code-sessions-window|workbench-sessions)(?![\w-])/.exec(selector.text);
		if (match) { return selector.offset + match.index; }
	}
	const source = contents.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|url\([^)]*\)/gi, text => ' '.repeat(text.length));
	if (owner === 'sessions') return /--ash-sessions-(?:titlebar-height|sidebar-width)(?![\w-])/.exec(source)?.index;
	const variable = /--(?:ash-)?sessions-[\w-]+/.exec(source);
	return variable?.index;
}
