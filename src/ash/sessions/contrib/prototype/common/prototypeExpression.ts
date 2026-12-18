import type { CanvasVariable } from '../../canvasEditor/common/model/canvasResources.js';
import { invalidPrototypeExpression, prototypeExpressionType, prototypeOperatorPrecedence, readPrototypeExpression, type PrototypeExpression, type PrototypeOperator, type PrototypeValue } from '../../canvasEditor/common/model/prototypeExpression.js';

/** Undefined propagates rather than coercing missing variables, division by zero, or invalid operands. */
export function evaluatePrototypeExpression(expression: PrototypeExpression, resolve: (id: string) => PrototypeValue | undefined): PrototypeValue | undefined {
	if (expression.kind === 'literal') { return expression.value; }
	if (expression.kind === 'variable') { return resolve(expression.id); }
	if (expression.kind === 'unary') { const value = evaluatePrototypeExpression(expression.operand, resolve); return expression.operator === 'not' ? typeof value === 'boolean' ? !value : undefined : typeof value === 'number' ? -value : undefined; }
	const a = evaluatePrototypeExpression(expression.left, resolve);
	if (a === undefined) { return undefined; }
	if (expression.operator === 'and' && a === false) { return false; }
	if (expression.operator === 'or' && a === true) { return true; }
	const b = evaluatePrototypeExpression(expression.right, resolve);
	if (b === undefined) { return undefined; }
	if (expression.operator === 'and' || expression.operator === 'or') { return typeof a === 'boolean' && typeof b === 'boolean' ? expression.operator === 'and' ? a && b : a || b : undefined; }
	if (expression.operator === '==' || expression.operator === '!=') { return typeof a === typeof b ? expression.operator === '==' ? a === b : a !== b : undefined; }
	if (expression.operator === '+' && (typeof a === 'string' || typeof b === 'string') && typeof a !== 'boolean' && typeof b !== 'boolean') { const value = `${a}${b}`; return value.length <= 4096 ? value : undefined; }
	if (typeof a !== 'number' || typeof b !== 'number') { return undefined; }
	switch (expression.operator) {
		case '<': return a < b;
		case '<=': return a <= b;
		case '>': return a > b;
		case '>=': return a >= b;
		default: { const value = expression.operator === '+' ? a + b : expression.operator === '-' ? a - b : expression.operator === '*' ? a * b : a / b; return Number.isFinite(value) ? value : undefined; }
	}
}

/** Names with spaces or punctuation use backticks; duplicate names require a variable ID token. */
export function formatPrototypeExpression(expression: PrototypeExpression, variables: readonly CanvasVariable[]): string {
	if (expression.kind === 'literal') { return JSON.stringify(expression.value); }
	if (expression.kind === 'variable') {
		const variable = variables.find(variable => variable.id === expression.id);
		if (!variable || variables.filter(item => item.name === variable.name).length !== 1) { return `@{${expression.id}}`; }
		return /^[\p{L}_][\p{L}\p{N}_]*$/u.test(variable.name) && !['true', 'false', 'and', 'or', 'not'].includes(variable.name) ? variable.name : '`' + variable.name.replace(/[`\\]/gu, '\\$&') + '`';
	}
	if (expression.kind === 'unary') { return `${expression.operator} (${formatPrototypeExpression(expression.operand, variables)})`; }
	return `(${formatPrototypeExpression(expression.left, variables)} ${expression.operator} ${formatPrototypeExpression(expression.right, variables)})`;
}

export function parsePrototypeExpression(text: string, variables: readonly CanvasVariable[]): PrototypeExpression {
	if (!text.trim() || text.length > 8192) { invalidPrototypeExpression(); }
	const tokens: string[] = [];
	let position = 0;
	const token = /\s*("(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|@\{[\da-f-]+\}|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[\p{L}_][\p{L}\p{N}_]*|==|!=|<=|>=|[()+\-*/<>!])/uy;
	while (position < text.trimEnd().length) { token.lastIndex = position; const match = token.exec(text); if (!match || tokens.length >= 1024) { invalidPrototypeExpression(); } tokens.push(match![1]); position = token.lastIndex; }
	let index = 0, depth = 0;
	const expression = (minimum: number): PrototypeExpression => {
		if (++depth > 32) { invalidPrototypeExpression(); }
		const current = tokens[index++];
		let left: PrototypeExpression;
		if (current === '(') { left = expression(0); if (tokens[index++] !== ')') { invalidPrototypeExpression(); } }
		else if (current === '-' || current === 'not' || current === '!') { left = { kind: 'unary', operator: current === '-' ? '-' : 'not', operand: expression(7) }; }
		else if (current?.startsWith('"')) { try { left = { kind: 'literal', value: JSON.parse(current) as string }; } catch { return invalidPrototypeExpression(); } }
		else if (current === 'true' || current === 'false') { left = { kind: 'literal', value: current === 'true' }; }
		else if (/^(?:\d|\.)/u.test(current ?? '')) { const value = Number(current); if (!Number.isFinite(value)) { invalidPrototypeExpression(); } left = { kind: 'literal', value }; }
		else {
			const name = current?.startsWith('`') ? current.slice(1, -1).replace(/\\([`\\])/gu, '$1') : current;
			const matches = current?.startsWith('@{') ? variables.filter(variable => variable.id === current.slice(2, -1)) : variables.filter(variable => variable.name === name);
			if (matches.length !== 1) { return invalidPrototypeExpression(); }
			left = { kind: 'variable', id: matches[0].id };
		}
		while (Object.hasOwn(prototypeOperatorPrecedence, tokens[index] ?? '') && prototypeOperatorPrecedence[tokens[index] as PrototypeOperator] >= minimum) { const operator = tokens[index++] as PrototypeOperator; left = { kind: 'binary', operator, left, right: expression(prototypeOperatorPrecedence[operator] + 1) }; }
		depth--; return left;
	};
	const result = readPrototypeExpression(expression(0));
	if (index !== tokens.length) { invalidPrototypeExpression(); }
	prototypeExpressionType(result, variables);
	return result;
}
