import type { Node, Parser, Query } from '@vscode/tree-sitter-wasm';
import type * as syntax from '../../../../../../.build/syntax-viewport/web/ash_syntax_viewport.js';
import type { TextModel } from '../../../../editor/common/model/textModel.js';
import type { RelativeToken, TreeSitterSyntaxSession } from '../../../../editor/common/services/treeSitter/treeSitterLibraryService.js';
import { flattenCaptures } from '../../../../editor/common/services/treeSitter/treeSitterCaptures.js';

/** One synchronous parser per window. Each call starts with an empty tree.
 * Only a successfully verified source line can witness the next revision. */
export class StatementViewport {
	constructor(
		private readonly wasm: Pick<typeof syntax, 'Statement' | 'Capture' | 'classify' | 'parse_statement'>,
		private readonly parser: Parser,
		private readonly query: Query,
	) { }

	forModel(model: TextModel): NonNullable<TreeSitterSyntaxSession['parseLocal']> {
		let last: { version: number; line: number; text: string; verified?: string; } | undefined;
		return (change, tokens, previousLine) => {
			if (change.changes.length !== 1 || change.isEolChange || model.version !== change.version) return;
			const edit = change.changes[0]!;
			const { startLineNumber: line, endLineNumber, startColumn } = edit.range;
			if (line !== endLineNumber || edit.text.length > 1024 || /[\r\n]/.test(edit.text) || model.getLineLength(line) > 1024) return;
			const source = model.getLineContent(line);
			const offset = startColumn - 1;
			const known = last?.version === change.version - 1 && last.line === line ? last.text : undefined;
			// Insertions have an exact inverse. A replacement needs the original
			// text; never guess it from the length or the style of the new row.
			const before = known ?? (edit.rangeLength === 0 ? source.slice(0, offset) + source.slice(offset + edit.text.length) : undefined);
			if (!before || !tokens.length || tokens.some(t => t.languageId)) return;
			const { Statement, classify } = this.wasm;
			let prefix = '', guard = '';
			if (tokens.length === 1 && tokens[0]!.name === 'comment') {
				// ECMAScript also treats LS and PS as line terminators for ASI.
				if (/[\u2028\u2029]/.test(edit.text) || /[\u2028\u2029]/.test(before.slice(offset, offset + edit.rangeLength))) return;
				const unit = commentUnit(model, line, offset, before, source, tokens[0]!, previousLine);
				if (!unit) return;
				prefix = unit.prefix;
				guard = unit.suffix;
			}
			const old = classify(prefix + before + guard);
			const parsed = this.wasm.parse_statement(prefix + source + guard);
			const next = parsed[0]!;
			if (old === Statement.Unsupported || next === Statement.Unsupported) return;
			if (guard) {
				if (old !== Statement.BlockComment || next !== old) return;
			} else if (line !== 1 || old === Statement.Return || next === Statement.Return) {
				// Take over a return only with native evidence of a real member
				// access. Preserve the entry keyword and the statement kind.
				const witness = old === Statement.Return ? 'property' : 'variable';
				if (old !== next || old === Statement.RecoveredAssignment ||
					(!known && !tokens.some(t => t.stableIdentifier && t.name === witness)) ||
					tokens[0]?.name !== 'keyword' || before.slice(0, tokens[0].end) !== source.slice(0, tokens[0].end)) return;
			}
			if ((old === Statement.RecoveredAssignment || next === Statement.RecoveredAssignment) && model.getLineCount() > 1) {
				// Include a closed right neighbor. Recovery at BOF can introduce
				// an error node or a missing semicolon; neither may eat the guard.
				if (model.getLineLength(2) > 1024) return;
				const neighbor = model.getLineContent(2);
				if (classify(neighbor) !== Statement.Declaration) return;
				guard = '\n' + neighbor;
			}
			const binding = parsed.length > 1 ? decodeStatement(source, parsed, this.wasm.Capture, prefix.length) : undefined;
			let verifiedShape = known ? last?.verified : undefined;
			if (!known) {
				// The native query already ran on the previous revision. If the
				// bounded parser reproduces every capture, that row witnesses its
				// shape just like a local query. Recovery still needs a tree.
				const prior = binding && old === next && old !== Statement.RecoveredAssignment
					? decodeStatement(before, this.wasm.parse_statement(prefix + before + guard), this.wasm.Capture, prefix.length) : undefined;
				if (prior && sameCaptures(prior.tokens, tokens)) {
					verifiedShape = prior.shape;
				} else {
					const baseline = this.parse(before, guard, old, prefix);
					if (!baseline || !sameCaptures(baseline, tokens)) return;
				}
			}
			if (binding && verifiedShape === binding.shape) {
				last = { version: change.version, line, text: source, verified: binding.shape };
				return { tokens: binding.tokens, parser: 'rust' };
			}
			const result = this.parse(source, guard, next, prefix);
			if (!result) return;
			const verified = binding && sameCaptures(binding.tokens, result) ? binding.shape : undefined;
			last = { version: change.version, line, text: source, verified };
			return { tokens: result, parser: 'tree-sitter' };
		};
	}

	private parse(source: string, guard: string, kind: syntax.Statement, prefix: string) {
		const input = prefix + source + guard;
		const tree = this.parser.parse(input);
		if (!tree) return;
		try {
			const root = tree.rootNode;
			if (kind === this.wasm.Statement.BlockComment) {
				const node = root.child(0);
				if (root.childCount !== 1 || node?.type !== 'comment' || node.hasError || node.endIndex !== input.length) return;
				const matches = this.query.captures(root);
				if (this.query.didExceedMatchLimit() || matches.length !== 1 || matches[0]!.name !== 'comment') return;
				return [{ name: 'comment', start: Math.max(0, node.startIndex - prefix.length), end: source.length, languageId: undefined }];
			}
			const count = root.childCount - (guard ? 1 : 0);
			if (count < 1 || (guard && !declaration(root.child(count), 1))) return;
			if (kind === this.wasm.Statement.RecoveredAssignment) {
				if (!recoveredBinding(root, count)) return;
			} else {
				const node = root.child(0);
				if (count !== 1 || !node || node.hasError) return;
				if (kind === this.wasm.Statement.Return ? node.type !== 'return_statement' : !declaration(node, 0)) return;
			}
			const captures = this.query.captures(root, { endPosition: { row: 0, column: source.length } });
			if (this.query.didExceedMatchLimit()) return;
			const result = flattenCaptures(captures.flatMap(({ node, name, patternIndex }) => {
				const start = node.startIndex, end = node.endIndex;
				return start >= end || end > source.length || name.startsWith('_') || name === 'spell' || name === 'nospell'
					? [] : [{ start, end, name, priority: patternIndex }];
			}));
			return result.length ? result : undefined;
		} finally {
			tree.delete();
		}
	}
}

function sameCaptures(a: readonly RelativeToken[], b: readonly RelativeToken[]): boolean {
	return a.length === b.length && a.every((t, i) => t.start === b[i]!.start && t.end === b[i]!.end && t.name === b[i]!.name);
}

// ECMAScript block comments neither nest nor escape a close. Once the
// predecessor proves the entry state, a newline followed by a close tests
// the exit state of this row independently of the distance to the real close.
// Both the old and new fragments must parse as one complete comment.
function commentUnit(model: TextModel, line: number, offset: number, before: string, source: string, token: RelativeToken,
	previousLine: ((line: number) => readonly RelativeToken[] | undefined) | undefined) {
	if (!source || token.end !== before.length || line === model.getLineCount()) return;
	let prefix = '';
	if ((line === 1 || token.start > 0) && before.startsWith('/*', token.start)) {
		if (offset < token.start + 2) return;
	} else {
		if (token.start || line === 1) return;
		// A full-row capture can also be a line comment. If its start
		// is ambiguous, look back through certified rows within the old
		// budget. Plain continuation text itself proves block context.
		let remaining = 1024;
		for (let i = line - 1; ; i--) {
			if (i < 1 || line - i > 14) return;
			const previous = previousLine?.(i);
			if (previous?.length !== 1 || previous[0]!.languageId || previous[0]!.name !== 'comment') return;
			const prior = previous[0]!;
			remaining -= prior.end + 1;
			if (remaining < 0 || prior.end !== model.getLineLength(i)) return;
			const text = model.getLineContent(i).slice(prior.start);
			if (text.includes('*/')) return;
			if (text.startsWith('/*') || /^[ *\t\p{L}\p{N}]/u.test(text)) break;
			if (prior.start) return;
		}
		prefix = '/*\n';
	}
	const next = previousLine?.(line + 1);
	if (next) {
		const first = next[0];
		if (first && (first.start !== 0 || first.name !== 'comment' || first.languageId)) return;
		if (!first && model.getLineLength(line + 1) !== 0) return;
		return { prefix, suffix: '\n*/' };
	}
	// At the viewport edge the next capture may be unavailable. Keep the
	// bounded source check for short comments without an accurate next row.
	let suffix = '';
	const last = Math.min(line + 15, model.getLineCount());
	const remaining = 1024 - prefix.length - Math.max(before.length, source.length);
	for (let i = line + 1; i <= last; i++) {
		if (suffix.length + model.getLineLength(i) + 1 > remaining) return;
		const text = model.getLineContent(i);
		const close = text.indexOf('*/');
		if (close >= 0) return { prefix, suffix: suffix + '\n' + text.slice(0, close + 2) };
		suffix += '\n' + text;
	}
	return;
}

function decodeStatement(source: string, parsed: Uint16Array, capture: typeof syntax.Capture, prefixLength: number) {
	const tokens: RelativeToken[] = [];
	let shape = String(parsed[0]);
	for (let i = 1; i < parsed.length; i += 3) {
		const tag = parsed[i]!, start = parsed[i + 1]!, end = parsed[i + 2]!;
		let name: string;
		switch (tag) {
			case capture.Keyword: name = 'keyword'; break;
			case capture.Variable: name = 'variable'; break;
			case capture.Property: name = 'property'; break;
			case capture.Operator: name = 'operator'; break;
			case capture.Number: name = 'number'; break;
			case capture.String: name = 'string'; break;
			case capture.Delimiter: name = 'punctuation.delimiter'; break;
			case capture.Comment: name = 'comment'; break;
			default: return;
		}
		shape += '/' + tag;
		if (tag === capture.Keyword || tag === capture.Operator || tag === capture.Delimiter) shape += source.slice(start, end);
		if (tag === capture.String) shape += source[start];
		// Only the edited row is republished. The closing lines have not changed.
		tokens.push({ name, start: Math.max(0, start - prefixLength), end: tag === capture.Comment ? source.length : end, languageId: undefined });
	}
	return { shape, tokens };
}

function declaration(node: Node | null, row: number): boolean {
	return !!node && !node.hasError && node.startPosition.row === row && node.endPosition.row === row
		&& (node.type === 'lexical_declaration' || node.type === 'variable_declaration');
}

// Mirror the two recovery shapes in ash-syntax's statement_unit.rs. The
// restricted parser has already required a literal RHS and an explicit ';'.
function recoveredBinding(root: Node, count: number): boolean {
	const statement = root.child(count - 1);
	if (statement?.type !== 'expression_statement' || statement.childCount !== 2 || statement.endPosition.row !== 0
		|| statement.child(1)?.type !== ';' || statement.child(1)?.isMissing) return false;
	const assignment = statement.child(0);
	if (assignment?.type !== 'assignment_expression' || assignment.childForFieldName('left')?.type !== 'identifier'
		|| assignment.childForFieldName('right')?.type !== 'number') return false;
	const stray = (node: Node | null) => node?.isError && node.childCount === 1 && node.child(0)?.type === 'identifier';
	if (count === 1) return assignment.childCount === 4 && !!stray(assignment.child(1)) && assignment.child(2)?.type === '=';
	const head = root.child(0);
	return count === 2 && !statement.hasError && !!head && (!!stray(head) || (head.type === 'expression_statement'
		&& head.childCount === 2 && head.child(0)?.type === 'identifier' && head.child(1)?.type === ';' && head.child(1)?.isMissing === true));
}
