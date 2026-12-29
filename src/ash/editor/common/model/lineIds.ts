// A leaf represents consecutive default IDs. A history entry holds one
// immutable root, so deleting a range never renumbers any surviving line.
type Tree = Leaf | Branch;
type Leaf = { readonly first: number; readonly length: number; readonly height: 1; };
type Branch = { readonly left: Tree; readonly right: Tree; readonly length: number; readonly height: number; };

function leaf(first: number, length: number): Leaf {
	return { first, length, height: 1 };
}

function branch(left: Tree, right: Tree): Branch {
	return { left, right, length: left.length + right.length, height: Math.max(left.height, right.height) + 1 };
}

// AVL concatenation only modifies the two spines along the join.
function balance(left: Tree, right: Tree): Tree {
	if ('left' in left && left.height > right.height + 1) {
		const middle = left.right;
		if ('left' in middle && middle.height > left.left.height) {
			return branch(branch(left.left, middle.left), branch(middle.right, right));
		}
		return branch(left.left, branch(middle, right));
	}
	if ('left' in right && right.height > left.height + 1) {
		const middle = right.left;
		if ('left' in middle && middle.height > right.right.height) {
			return branch(branch(left, middle.left), branch(middle.right, right.right));
		}
		return branch(branch(left, middle), right.right);
	}
	return branch(left, right);
}

function join(left: Tree | undefined, right: Tree | undefined): Tree | undefined {
	if (!left) return right;
	if (!right) return left;
	if ('left' in left && left.height > right.height + 1) return balance(left.left, join(left.right, right)!);
	if ('left' in right && right.height > left.height + 1) return balance(join(left, right.left)!, right.right);
	if ('first' in left && 'first' in right && left.first + left.length === right.first) {
		return leaf(left.first, left.length + right.length);
	}
	return branch(left, right);
}

function slice(tree: Tree, from: number, to: number): Tree | undefined {
	if (from === to) return undefined;
	if (from === 0 && to === tree.length) return tree;
	if ('first' in tree) return leaf(tree.first + from, to - from);
	const at = tree.left.length;
	if (to <= at) return slice(tree.left, from, to);
	if (from >= at) return slice(tree.right, from - at, to - at);
	return join(slice(tree.left, from, at), slice(tree.right, 0, to - at));
}

function* runs(tree: Tree): IterableIterator<Leaf> {
	if ('first' in tree) yield tree;
	else {
		yield* runs(tree.left);
		yield* runs(tree.right);
	}
}

export type LineIds = GeneratedIds | readonly string[];

export class GeneratedIds {
	private constructor(private readonly root: Tree) {
		// History snapshots share subtrees. Enumerating each entry must not walk them again.
		Object.defineProperty(this, 'root', { enumerable: false });
		Object.freeze(this);
	}

	static initial(length: number): GeneratedIds {
		return new GeneratedIds(leaf(1, length));
	}

	get length(): number {
		return this.root.length;
	}

	at(index: number): string | undefined {
		if (index < 0 || index >= this.length) return undefined;
		let node = this.root;
		while ('left' in node) {
			if (index < node.left.length) node = node.left;
			else {
				index -= node.left.length;
				node = node.right;
			}
		}
		return 'line:' + (node.first + index);
	}

	// The model caches this index only for the current version. Keeping it
	// on the root would retain a second directory for every historical query.
	reverseIndex(): (id: string) => number {
		let offset = 0;
		const table = Array.from(runs(this.root), (run) => {
			const row = { first: run.first, length: run.length, offset };
			offset += run.length;
			return row;
		}).sort((a, b) => a.first - b.first);
		return (id) => {
			if (typeof id !== 'string' || !/^line:[1-9]\d*$/.test(id)) return -1;
			const number = Number(id.slice(5));
			let lo = 0,
				hi = table.length;
			while (lo < hi) {
				const mid = (lo + hi) >>> 1;
				const run = table[mid]!;
				if (number < run.first) hi = mid;
				else if (number >= run.first + run.length) lo = mid + 1;
				else return run.offset + number - run.first;
			}
			return -1;
		};
	}

	*[Symbol.iterator](): IterableIterator<string> {
		for (const run of runs(this.root)) {
			for (let i = 0; i < run.length; i++) yield 'line:' + (run.first + i);
		}
	}

	map<T>(fn: (id: string, index: number) => T): T[] {
		return Array.from(this, fn);
	}

	replace(
		edits: readonly { replaceRange: { start: number; endExclusive: number; }; newLength: number; }[],
		first: number,
	): GeneratedIds {
		let result: Tree | undefined;
		let cursor = 0;
		for (const { replaceRange, newLength } of edits) {
			result = join(result, slice(this.root, cursor, replaceRange.start));
			if (newLength) result = join(result, leaf(first, newLength));
			cursor = replaceRange.endExclusive;
			first += newLength;
		}
		return new GeneratedIds(join(result, slice(this.root, cursor, this.length))!);
	}
}
