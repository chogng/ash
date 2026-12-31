import { canvasRuntime } from '../../canvasEditor/common/engine/canvasRuntime.js';
import type { CanvasVariable } from '../../canvasEditor/common/model/canvasResources.js';
import { invalidInteractionExpression, interactionExpressionType, type InteractionExpression, type InteractionValue } from '../../canvasEditor/common/model/canvasInteractions.js';

/** Undefined propagates rather than coercing missing variables, division by zero, or invalid operands. */
export function evaluateInteractionExpression(expression: InteractionExpression, resolve: (id: string) => InteractionValue | undefined): InteractionValue | undefined {
	const value = canvasRuntime().evaluateExpression(JSON.stringify(expression), {
		read(id) {
			const value = resolve(id);
			return value === undefined ? undefined : JSON.stringify(value);
		}
	});
	return value === undefined ? undefined : JSON.parse(value);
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
	const parsed = canvasRuntime().parseExpression(tokens, JSON.stringify(variables.map(variable => [variable.id, variable.name])));
	if (!parsed) return invalidInteractionExpression();
	const result: InteractionExpression = JSON.parse(parsed);
	interactionExpressionType(result, variables);
	return result;
}
