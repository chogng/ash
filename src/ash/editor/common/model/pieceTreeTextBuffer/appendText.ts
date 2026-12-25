// Pieces hold offsets into this append-only store. A snapshot captures the
// immutable page strings, never this mutable directory or the current index.
const size = 16 * 1024;

export class AppendText {
	private pages: string[] = [];
	length = 0;

	// Only the directory is copied. Future appends replace, never mutate, page strings.
	snapshot(): Pick<AppendText, 'slice'> {
		const captured = new AppendText();
		captured.pages = this.pages.slice();
		captured.length = this.length;
		return captured;
	}

	append(text: string): void {
		for (let i = 0; i < text.length; ) {
			const page = Math.floor(this.length / size);
			const n = Math.min(text.length - i, size - (this.length % size));
			this.pages[page] = (this.pages[page] ?? '') + text.slice(i, i + n);
			this.length += n;
			i += n;
		}
	}

	visit(offset: number, length: number, read: (text: string, start: number, count: number) => void): void {
		while (length > 0) {
			const page = this.pages[Math.floor(offset / size)]!;
			const start = offset % size;
			const n = Math.min(length, size - start);
			read(page, start, n);
			length -= n;
			offset += n;
		}
	}

	charCodeAt(offset: number): number {
		return this.pages[Math.floor(offset / size)]!.charCodeAt(offset % size);
	}

	slice(start: number, end: number): string {
		let result = '';
		this.visit(start, end - start, (text, at, n) => {
			result += text.slice(at, at + n);
		});
		return result;
	}
}
