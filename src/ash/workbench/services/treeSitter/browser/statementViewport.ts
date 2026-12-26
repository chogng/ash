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
		let last: { version: number; line: number; text: string; verified?: string } | undefined;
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
			// Verify the entry context against every capture of the authoritative
			// row when taking over. Subsequent edits have an exact predecessor.
			if (!known) {
				const baseline = this.parse(before, guard, old, prefix);
				if (!baseline || !sameCaptures(baseline, tokens)) return;
			}
			const binding = parsed.length > 1 ? decodeStatement(source, parsed, this.wasm.Capture, prefix.length) : undefined;
			// Verify each production against the loaded query on entry. No
			// prior offsets are used to produce this revision's captures.
			if (binding && known && last?.verified === binding.shape) {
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

// Only the edited line can change. Require a witnessed opener, then cut the
// unchanged suffix at its first close. Code beyond it stays on its original
// line and at its original column. Rust rejects an earlier close in either input.
function commentUnit(model: TextModel, line: number, offset: number, before: string, source: string, token: RelativeToken,
	previousLine: ((line: number) => readonly RelativeToken[] | undefined) | undefined) {
	if (!source || token.end !== before.length) return;
	let prefix = '', suffix = '';
	let start = line;
	let text = before;
	let remaining = 1024 - Math.max(before.length, source.length);
	for (;;) {
		// A column-zero capture below BOF can be a continuation. Look back
		// through certified comment rows only, never through arbitrary text.
		if ((start === 1 || token.start > 0) && text.startsWith('/*', token.start)) {
			if (start === line && offset < token.start + 2) return;
			break;
		}
		if (token.start || start === 1 || line - start >= 14) return;
		start--;
		const row = previousLine?.(start);
		if (row?.length !== 1 || row[0]!.languageId || row[0]!.name !== 'comment') return;
		token = row[0]!;
		remaining -= model.getLineLength(start) + 1;
		if (remaining < 0) return;
		text = model.getLineContent(start);
		if (token.end !== text.length) return;
		prefix = text + '\n' + prefix;
	}
	const last = Math.min(start + 15, model.getLineCount());
	for (let i = line + 1; i <= last; i++) {
		remaining -= model.getLineLength(i) + 1;
		if (remaining < 0) return;
		const next = model.getLineContent(i);
		const close = next.indexOf('*/');
		if (close >= 0) return { prefix, suffix: suffix + '\n' + next.slice(0, close + 2) };
		suffix += '\n' + next;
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
