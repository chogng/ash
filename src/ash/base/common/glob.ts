import { escapeRegExpCharacters } from './strings.js';

export interface IRelativePattern {
	readonly base: string;
	readonly pattern: string;
}

export interface IExpression {
	[pattern: string]: boolean | { when: string; };
}

export type ParsedPattern = (path: string, basename?: string) => boolean;
export type ParsedExpression = (path: string, basename?: string, hasSibling?: (name: string) => boolean) => string | null;

export interface IGlobOptions {
	readonly ignoreCase?: boolean;
}

export function parse(pattern: string | IRelativePattern, options?: IGlobOptions): ParsedPattern;
export function parse(expression: IExpression, options?: IGlobOptions): ParsedExpression;
export function parse(input: string | IRelativePattern | IExpression, options: IGlobOptions = {}): ParsedPattern | ParsedExpression {
	if (typeof input === 'string' || typeof input.base === 'string' && typeof input.pattern === 'string') {
		const pattern = input as string | IRelativePattern;
		const regexp = globRegExp((typeof pattern === 'string' ? pattern : pattern.pattern).replaceAll('\\', '/'), options.ignoreCase);
		return (path: string): boolean => {
			const normalized = path.replaceAll('\\', '/');
			const candidate = typeof pattern === 'string' ? normalized : relativePath(pattern.base.replaceAll('\\', '/'), normalized, options.ignoreCase);
			return candidate !== undefined && regexp.test(candidate);
		};
	}
	const rules = Object.entries(input).filter(([, value]) => value !== false).map(([pattern, value]) => ({ pattern, value, matches: parse(pattern, options) }));
	return (path: string, name?: string, hasSibling?: (name: string) => boolean): string | null => {
		for (const rule of rules) {
			if (!rule.matches(path)) {
				continue;
			}
			if (typeof rule.value === 'object') {
				const filename = name ?? path.replaceAll('\\', '/').split('/').at(-1)!;
				const dot = filename.lastIndexOf('.');
				const stem = dot > 0 ? filename.slice(0, dot) : filename;
				if (!hasSibling?.(rule.value.when.replaceAll('$(basename)', stem))) {
					continue;
				}
			}
			return rule.pattern;
		}
		return null;
	};
}

export interface IParsedExcludeExpression {
	readonly matches: ParsedExpression;
	readonly matchesExclude: ParsedExpression;
	readonly exceptions: readonly string[];
	isExcepted(path: string): boolean;
	couldExceptionMatchBeneath(folderPath: string): boolean;
}

export function isExcludeException(pattern: string): boolean {
	return pattern.trimStart().startsWith('!');
}

export function getExcludeExceptions(expression: IExpression | undefined): string[] {
	if (!expression) return [];
	return Object.keys(expression).filter(key => expression[key] === true && isExcludeException(key))
		.map(key => key.trimStart().slice(1).trim().replaceAll('\\', '/').replace(/\/+$/, ''))
		.filter(pattern => pattern && !/^(?:\/|[a-z]:\/)/i.test(pattern));
}

/** Exceptions take precedence over excludes and cover the descendants of an included folder. */
export function parseExcludeExpression(expression: IExpression, options: IGlobOptions = {}): IParsedExcludeExpression {
	const matchesExclude = parse(Object.fromEntries(Object.entries(expression).filter(([key]) => !isExcludeException(key))), options);
	const exceptions = getExcludeExceptions(expression);
	if (!exceptions.length) {
		return { matches: matchesExclude, matchesExclude, exceptions, isExcepted: () => false, couldExceptionMatchBeneath: () => false };
	}
	const normalize = (value: string) => options.ignoreCase ? value.toLowerCase() : value;
	const skipped = ['.git', '.hg', '.svn', '.jj'].filter(folder => !exceptions.some(pattern => normalize(pattern).split(/[/,{}]/).includes(folder)));
	const isSkipped = (path: string) => normalize(path).split('/').some(part => skipped.includes(part));
	const include = exceptions.map(pattern => parse(pattern, options));
	const prefixes = exceptions.map(pattern => {
		const ancestors: string[] = [];
		globSource(pattern, prefix => ancestors.push(prefix));
		return ancestors.length ? new RegExp(`^(?:${ancestors.join('|')})$`, options.ignoreCase ? 'i' : '') : undefined;
	});
	const isExcepted = (path: string) => {
		if (isSkipped(path)) return false;
		for (let end = path.length; end > 0; end = path.lastIndexOf('/', end - 1)) {
			const ancestor = path.slice(0, end);
			if (include.some(matches => matches(ancestor))) return true;
		}
		return false;
	};
	return {
		matchesExclude, exceptions, isExcepted,
		matches: (path, name, hasSibling) => isExcepted(path) ? null : matchesExclude(path, name, hasSibling),
		couldExceptionMatchBeneath: folder => !isSkipped(folder) && prefixes.some(prefix => prefix?.test(folder)),
	};
}

/** Matches a path using the same glob grammar as configured expressions. */
export function match(pattern: string | IRelativePattern, path: string): boolean {
	return parse(pattern)(path);
}

function relativePath(base: string, candidate: string, ignoreCase = false): string | undefined {
	if (ignoreCase) {
		base = base.toLowerCase();
		candidate = candidate.toLowerCase();
	}
	const normalizedBase = base.endsWith('/') ? base.slice(0, -1) : base;
	// A broad relative pattern must still stay inside its base directory.
	return candidate === normalizedBase ? '' : candidate.startsWith(`${normalizedBase}/`) ? candidate.slice(normalizedBase.length + 1) : undefined;
}

function globRegExp(pattern: string, ignoreCase = false): RegExp {
	return new RegExp(`^${globSource(pattern)}$`, ignoreCase ? 'i' : '');
}

/** Record possible ancestor paths while parsing, including separators inside brace alternatives. */
function globSource(pattern: string, onFolder?: (source: string) => void): string {
	let expression = '';
	for (let index = 0; index < pattern.length; index += 1) {
		const character = pattern[index]!;
		if (character === '/') onFolder?.(expression);
		if (character === '*') {
			if (pattern[index + 1] === '*') {
				index += 1;
				while (pattern[index + 1] === '*') {
					index += 1;
				}
				if (pattern[index + 1] === '/' || index === pattern.length - 1) onFolder?.(expression + '.+');
				if (pattern[index + 1] === '/') {
					expression += '(?:.*/)?';
					index += 1;
				} else {
					expression += '.*';
				}
			} else expression += '[^/]*';
		} else if (character === '?') {
			expression += '[^/]';
		} else if (character === '{') {
			let depth = 1;
			let end = index + 1;
			const alternatives: string[] = [];
			let start = end;
			for (; end < pattern.length && depth > 0; end += 1) {
				if (pattern[end] === '{') {
					depth += 1;
				} else if (pattern[end] === '}') {
					depth -= 1;
				}
				if (depth === 0 || depth === 1 && pattern[end] === ',') {
					alternatives.push(globSource(pattern.slice(start, end), onFolder && (prefix => onFolder(expression + prefix))));
					start = end + 1;
				}
			}
			if (depth === 0) {
				expression += `(?:${alternatives.join('|')})`;
				index = end - 1;
			} else {
				expression += '\\{';
			}
		} else if (character === '[') {
			const end = pattern.indexOf(']', index + 1);
			if (end > index + 1) {
				const content = pattern.slice(index + 1, end);
				const negate = content[0] === '!' || content[0] === '^';
				const characters = (negate ? content.slice(1) : content).replaceAll('\\', '\\\\').replaceAll('[', '\\[');
				expression += `(?!/)[${negate ? '^' : ''}${characters}]`;
				index = end;
			} else {
				expression += '\\[';
			}
		} else {
			expression += escapeRegExpCharacters(character);
		}
	}
	return expression;
}
