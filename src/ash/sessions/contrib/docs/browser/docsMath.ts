export const math = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const mathML = 'http://www.w3.org/1998/Math/MathML';

function members(node: Element | undefined, name?: string): Element[] {
	return node ? Array.from(node.children).filter(item => item.namespaceURI === math && (!name || item.localName === name)) : [];
}

/** Translate the OMML expression tree to browser-native MathML. No package markup is inserted into the view. */
export function equation(doc: Document, expression: Element): MathMLElement {
	const make = (name: string, ...parts: (MathMLElement | string)[]) => {
		const item = doc.createElementNS(mathML, name);
		item.append(...parts);
		return item;
	};
	const row = (node: Element | undefined): MathMLElement => {
		const group = make('mrow');
		for (const item of members(node)) {
			if (item.localName.endsWith('Pr')) continue;
			const part = render(item);
			// A Word run can end with a binary operator. Let MathML infer its
			// spacing from the operands on both sides, across run boundaries.
			if (item.localName === 'r' && part.localName === 'mrow') {
				while (part.firstChild) group.append(part.firstChild);
			} else group.append(part);
		}
		return group;
	};
	const render = (node: Element): MathMLElement => {
		const name = node.localName;
		const props = members(node, name + 'Pr')[0];
		const value = (key: string, fallback = '') => members(props, key)[0]?.getAttributeNS(math, 'val') ?? fallback;
		const arg = (key: string) => row(members(node, key)[0]);
		const flag = (key: string) => !!members(props, key).length && !['0', 'false', 'off'].includes(value(key));
		switch (name) {
			case 'r': {
				const text = members(node, 't').map(t => t.textContent).join('');
				if (flag('nor') || flag('lit') || text.length > 16384) return make('mtext', text);
				const group = make('mrow');
				for (const token of text.match(/\d+(?:\.\d+)?|[\p{L}\p{M}]+|\s+|./gu) ?? []) {
					const tag = /^\d/.test(token) ? 'mn' : /^\p{L}/u.test(token) ? 'mi' : /^\s/.test(token) ? 'mtext' : 'mo';
					const part = make(tag, token === '-' ? '−' : token);
					if (value('sty') === 'p') part.setAttribute('mathvariant', 'normal');
					if (value('sty').startsWith('b')) part.style.fontWeight = 'bold';
					group.append(part);
				}
				return group;
			}
			case 'f': {
				const type = value('type');
				if (type === 'lin' || type === 'skw') return make('mrow', arg('num'), make('mo', '⁄'), arg('den'));
				const fraction = make('mfrac', arg('num'), arg('den'));
				if (type === 'noBar') fraction.setAttribute('linethickness', '0');
				return fraction;
			}
			case 'rad': return flag('degHide') || !members(node, 'deg')[0]?.textContent ? make('msqrt', arg('e')) : make('mroot', arg('e'), arg('deg'));
			case 'sSup': return make('msup', arg('e'), arg('sup'));
			case 'sSub': return make('msub', arg('e'), arg('sub'));
			case 'sSubSup': return make('msubsup', arg('e'), arg('sub'), arg('sup'));
			case 'sPre': return make('mmultiscripts', arg('e'), make('mprescripts'), arg('sub'), arg('sup'));
			case 'limLow': return make('munder', arg('e'), arg('lim'));
			case 'limUpp': return make('mover', arg('e'), arg('lim'));
			case 'bar': case 'acc': case 'groupChr': {
				const below = value('pos', name === 'groupChr' ? 'bot' : 'top') === 'bot';
				const mark = value('chr', name === 'bar' ? '―' : name === 'acc' ? '^' : below ? '⏟' : '⏞');
				return make(below ? 'munder' : 'mover', arg('e'), make('mo', mark));
			}
			case 'nary': {
				const symbol = value('chr', '∫');
				const stacked = value('limLoc', /[∫-∳]/u.test(symbol) ? 'subSup' : 'undOvr') === 'undOvr';
				const operator = make('mo', symbol);
				const lower = !flag('subHide') && members(node, 'sub')[0]?.childElementCount;
				const upper = !flag('supHide') && members(node, 'sup')[0]?.childElementCount;
				const limits = lower && upper ? make(stacked ? 'munderover' : 'msubsup', operator, arg('sub'), arg('sup'))
					: lower ? make(stacked ? 'munder' : 'msub', operator, arg('sub'))
						: upper ? make(stacked ? 'mover' : 'msup', operator, arg('sup')) : operator;
				return make('mrow', limits, arg('e'));
			}
			case 'd': {
				const group = make('mrow', make('mo', value('begChr', '(')));
				for (const [index, entry] of members(node, 'e').entries()) {
					if (index) group.append(make('mo', value('sepChr', '|')));
					group.append(row(entry));
				}
				group.append(make('mo', value('endChr', ')')));
				return group;
			}
			case 'eqArr': case 'm': {
				const table = make('mtable');
				for (const entry of members(node, name === 'm' ? 'mr' : 'e')) {
					const line = make('mtr');
					for (const cell of name === 'm' ? members(entry, 'e') : [entry]) line.append(make('mtd', row(cell)));
					table.append(line);
				}
				return table;
			}
			case 'phant': return make('mphantom', arg('e'));
			case 't': return make('mtext', node.textContent ?? '');
			default: return row(node);
		}
	};
	const root = make('math', row(expression));
	if (expression.localName === 'oMathPara') root.setAttribute('display', 'block');
	return root;
}
