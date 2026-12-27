import type { CanvasVariable } from '../../../canvasEditor/common/model/canvasResources.js';
import { invalidInteractionExpression, interactionExpressionType, interactionOperatorPrecedence, readInteractionExpression, type InteractionExpression, type InteractionOperator, type InteractionValue } from '../../../canvasEditor/common/model/canvasInteractionExpression.js';

/** Undefined propagates rather than coercing missing variables, division by zero, or invalid operands. */
export function evaluateInteractionExpression(expression: InteractionExpression, resolve: (id: string) => InteractionValue | undefined): InteractionValue | undefined {
	if (expression.kind === 'literal') { return expression.value; }
	if (expression.kind === 'variable') { return resolve(expression.id); }
	if (expression.kind === 'unary') { const value = evaluateInteractionExpression(expression.operand, resolve); return expression.operator === 'not' ? typeof value === 'boolean' ? !value : undefined : typeof value === 'number' ? -value : undefined; }
	const a = evaluateInteractionExpression(expression.left, resolve);
	if (a === undefined) { return undefined; }
	if (expression.operator === 'and' && a === false) { return false; }
	if (expression.operator === 'or' && a === true) { return true; }
	const b = evaluateInteractionExpression(expression.right, resolve);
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
export function formatInteractionExpression(expression: InteractionExpression, variables: readonly CanvasVariable[]): string {
	if (expression.kind === 'literal') { return JSON.stringify(expression.value); }
	if (expression.kind === 'variable') {
		const variable = variables.find(variable => variable.id === expression.id);
		if (!variable || variables.filter(item => item.name === variable.name).length !== 1) { return `@{${expression.id}}`; }
		return /^[\p{L}_][\p{L}\p{N}_]*$/u.test(variable.name) && !['true', 'false', 'and', 'or', 'not'].includes(variable.name) ? variable.name : '`' + variable.name.replace(/[`\\]/gu, '\\$&') + '`';
	}
	if (expression.kind === 'unary') { return `${expression.operator} (${formatInteractionExpression(expression.operand, variables)})`; }
	return `(${formatInteractionExpression(expression.left, variables)} ${expression.operator} ${formatInteractionExpression(expression.right, variables)})`;
}

export function parseInteractionExpression(text: string, variables: readonly CanvasVariable[]): InteractionExpression {
	if (!text.trim() || text.length > 8192) { invalidInteractionExpression(); }
	const tokens: string[] = [];
	let position = 0;
	const token = /\s*("(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|@\{[\da-f-]+\}|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[\p{L}_][\p{L}\p{N}_]*|==|!=|<=|>=|[()+\-*/<>!])/uy;
	while (position < text.trimEnd().length) { token.lastIndex = position; const match = token.exec(text); if (!match || tokens.length >= 1024) { invalidInteractionExpression(); } tokens.push(match![1]); position = token.lastIndex; }
	let index = 0, depth = 0;
	const expression = (minimum: number): InteractionExpression => {
		if (++depth > 32) { invalidInteractionExpression(); }
		const current = tokens[index++];
		let left: InteractionExpression;
		if (current === '(') { left = expression(0); if (tokens[index++] !== ')') { invalidInteractionExpression(); } }
		else if (current === '-' || current === 'not' || current === '!') { left = { kind: 'unary', operator: current === '-' ? '-' : 'not', operand: expression(7) }; }
		else if (current?.startsWith('"')) { try { left = { kind: 'literal', value: JSON.parse(current) as string }; } catch { return invalidInteractionExpression(); } }
		else if (current === 'true' || current === 'false') { left = { kind: 'literal', value: current === 'true' }; }
		else if (/^(?:\d|\.)/u.test(current ?? '')) { const value = Number(current); if (!Number.isFinite(value)) { invalidInteractionExpression(); } left = { kind: 'literal', value }; }
		else {
			const name = current?.startsWith('`') ? current.slice(1, -1).replace(/\\([`\\])/gu, '$1') : current;
			const matches = current?.startsWith('@{') ? variables.filter(variable => variable.id === current.slice(2, -1)) : variables.filter(variable => variable.name === name);
			if (matches.length !== 1) { return invalidInteractionExpression(); }
			left = { kind: 'variable', id: matches[0].id };
		}
		while (Object.hasOwn(interactionOperatorPrecedence, tokens[index] ?? '') && interactionOperatorPrecedence[tokens[index] as InteractionOperator] >= minimum) { const operator = tokens[index++] as InteractionOperator; left = { kind: 'binary', operator, left, right: expression(interactionOperatorPrecedence[operator] + 1) }; }
		depth--; return left;
	};
	const result = readInteractionExpression(expression(0));
	if (index !== tokens.length) { invalidInteractionExpression(); }
	interactionExpressionType(result, variables);
	return result;
}
