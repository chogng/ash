import { isRecord } from '../../../../../base/common/types.js';
import { isUUID } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import type { CanvasVariable, CanvasVariableType } from './canvasResources.js';

export type PrototypeValue = string | number | boolean;
export type PrototypeOperator = '+' | '-' | '*' | '/' | '==' | '!=' | '<' | '<=' | '>' | '>=' | 'and' | 'or';
export type PrototypeExpression =
	| { readonly kind: 'literal'; readonly value: PrototypeValue; }
	| { readonly kind: 'variable'; readonly id: string; }
	| { readonly kind: 'unary'; readonly operator: '-' | 'not'; readonly operand: PrototypeExpression; }
	| { readonly kind: 'binary'; readonly operator: PrototypeOperator; readonly left: PrototypeExpression; readonly right: PrototypeExpression; };
export const prototypeOperatorPrecedence: Readonly<Record<PrototypeOperator, number>> = { or: 1, and: 2, '==': 3, '!=': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6 };
export function invalidPrototypeExpression(): never { throw new TypeError(localize('sessions.design.prototype.invalidExpression', 'Enter a valid expression with compatible values and operators.')); }

/** Persist identities, not variable names. Neither imported expressions nor typed input execute JavaScript. */
export function readPrototypeExpression(value: unknown): PrototypeExpression {
	let count = 0;
	const visit = (raw: unknown, depth: number): PrototypeExpression => {
		if (!isRecord(raw) || ++count > 256 || depth > 32) { return invalidPrototypeExpression(); }
		const only = (keys: readonly string[]): boolean => Object.keys(raw).every(key => keys.includes(key));
		if (raw.kind === 'literal' && only(['kind', 'value']) && (typeof raw.value === 'boolean' || typeof raw.value === 'number' && Number.isFinite(raw.value) || typeof raw.value === 'string' && raw.value.length <= 4096)) { return { kind: 'literal', value: raw.value as PrototypeValue }; }
		if (raw.kind === 'variable' && only(['kind', 'id']) && typeof raw.id === 'string' && isUUID(raw.id)) { return { kind: 'variable', id: raw.id }; }
		if (raw.kind === 'unary' && only(['kind', 'operator', 'operand']) && (raw.operator === '-' || raw.operator === 'not')) { return { kind: 'unary', operator: raw.operator, operand: visit(raw.operand, depth + 1) }; }
		if (raw.kind === 'binary' && only(['kind', 'operator', 'left', 'right']) && typeof raw.operator === 'string' && Object.hasOwn(prototypeOperatorPrecedence, raw.operator)) { return { kind: 'binary', operator: raw.operator as PrototypeOperator, left: visit(raw.left, depth + 1), right: visit(raw.right, depth + 1) }; }
		return invalidPrototypeExpression();
	};
	return visit(value, 0);
}

/** Missing library variables are unresolved; known type errors are rejected at the input boundary. */
export function prototypeExpressionType(expression: PrototypeExpression, variables: readonly CanvasVariable[]): CanvasVariableType | undefined {
	if (expression.kind === 'literal') { return typeof expression.value as 'string' | 'number' | 'boolean'; }
	if (expression.kind === 'variable') { return variables.find(variable => variable.id === expression.id)?.type; }
	if (expression.kind === 'unary') { const type = prototypeExpressionType(expression.operand, variables); const expected = expression.operator === 'not' ? 'boolean' : 'number'; if (type && type !== expected) { invalidPrototypeExpression(); } return expected; }
	const a = prototypeExpressionType(expression.left, variables), b = prototypeExpressionType(expression.right, variables);
	const requireTypes = (allowed: readonly CanvasVariableType[]): void => { if (a && !allowed.includes(a) || b && !allowed.includes(b)) { invalidPrototypeExpression(); } };
	if (expression.operator === 'and' || expression.operator === 'or') { requireTypes(['boolean']); return 'boolean'; }
	if (expression.operator === '==' || expression.operator === '!=') { if (a && b && a !== b) { invalidPrototypeExpression(); } return 'boolean'; }
	if (['<', '<=', '>', '>='].includes(expression.operator)) { requireTypes(['number']); return 'boolean'; }
	if (expression.operator === '+') { requireTypes(['number', 'string']); return a === 'string' || b === 'string' ? 'string' : a && b ? 'number' : undefined; }
	requireTypes(['number']); return 'number';
}
