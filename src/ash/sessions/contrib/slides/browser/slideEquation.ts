import { generateUuid } from '../../../../base/common/uuid.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import type { SlideBounds } from './slideDrawing.js';

interface EquationFont {
	readonly height: number;
	readonly italic: boolean;
	readonly bold: boolean;
	readonly symbol: boolean;
}

function symbol(code: number): string | undefined {
	if (code >= 65 && code <= 90) return 'ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ'[code - 65];
	if (code >= 97 && code <= 122) return 'αβχδεφγηιϕκλμνοπθρστυϖωξψζ'[code - 97];
	switch (code) {
		case 0xe5: return '∑';
		case 0xb1: return '±';
		case 0xb4: return '×';
		case 0xa3: return '≤';
		case 0xb3: return '≥';
		case 0xa5: return '∞';
		case 0xb9: return '≠';
		case 0xb8: return '÷';
		case 0xd6: return '√';
		default: return code >= 32 && code < 127 ? String.fromCharCode(code) : undefined;
	}
}

/**
 * Read the positioned glyphs and fraction bars in a placeable WMF equation preview.
 * Only baseline-aligned text and simple lines are supported. Never dispatch WMF to
 * the OS, interpret escape payloads, or open the underlying embedded document.
 */
export function equationPreview(bytes: Uint8Array, bounds: SlideBounds): CanvasShape | undefined {
	if (bytes.length < 46 || bytes.length > 256 * 1024) return undefined;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const short = (at: number) => view.getInt16(at, true);
	const word = (at: number) => view.getUint16(at, true);
	const dword = (at: number) => view.getUint32(at, true);
	if (dword(0) !== 0x9ac6cdd7 || word(24) !== 9 || short(6) || short(8)) return undefined;
	const width = short(10), height = short(12);
	if (width <= 0 || height <= 0 || word(32) > 256) return undefined;
	const sx = bounds.width / width, sy = bounds.height / height;
	const objects: (EquationFont | number | undefined)[] = new Array<EquationFont | number | undefined>(word(32)).fill(undefined);
	const children: CanvasShape[] = [];
	let x = 0, y = 0, pen = 1, font: EquationFont | undefined, baseline = false;
	let records = 0;
	for (let pos = 40; pos + 6 <= bytes.length && ++records <= 2048;) {
		const end = pos + dword(pos) * 2, kind = word(pos + 4);
		pos += 6;
		if (end < pos || end > bytes.length || children.length > 512) return undefined;
		const size = end - pos;
		switch (kind) {
			case 0:
				if (!children.length) return undefined;
				return {
					...bounds, id: generateUuid(), kind: 'group', children, fill: '#00000000',
					contentWidth: bounds.width, contentHeight: bounds.height,
				};
			case 0x012e: // SetTextAlign
				if (size < 2 || word(pos) !== 25) return undefined;
				baseline = true;
				break;
			case 0x02fb: // CreateFontIndirect
			case 0x02fa: { // CreatePenIndirect
				const slot = objects.indexOf(undefined);
				if (slot < 0 || size < (kind === 0x02fa ? 10 : 25)) return undefined;
				objects[slot] = kind === 0x02fa ? Math.max(1, short(pos + 2)) : {
					height: Math.abs(short(pos)), bold: short(pos + 8) >= 600, italic: !!bytes[pos + 10],
					symbol: String.fromCharCode(...bytes.subarray(pos + 18, pos + 24)) === 'Symbol',
				};
				break;
			}
			case 0x012d: { // SelectObject
				if (size < 2) return undefined;
				const object = objects[word(pos)];
				if (object === undefined) return undefined;
				if (typeof object === 'number') pen = object;
				else font = object;
				break;
			}
			case 0x01f0: // DeleteObject
				if (size < 2 || word(pos) >= objects.length) return undefined;
				objects[word(pos)] = undefined;
				break;
			case 0x0214: // MoveTo
			case 0x0213: { // LineTo
				if (size < 4) return undefined;
				const tx = short(pos + 2), ty = short(pos);
				if (kind === 0x0213) {
					if (ty !== y) return undefined;
					children.push({
						id: generateUuid(), kind: 'rectangle', fill: '#000000', rotation: 0,
						x: Math.min(x, tx) * sx, y: (y - pen / 2) * sy, width: Math.max(1, Math.abs(tx - x) * sx), height: Math.max(.5, pen * sy)
					});
				}
				x = tx;
				y = ty;
				break;
			}
			case 0x0a32: { // ExtTextOut with a character advance array
				if (!font?.height || !baseline || size < 8 || word(pos + 6)) return undefined;
				const length = word(pos + 4), advances = pos + 8 + length + length % 2;
				if (advances + 2 * length !== end || children.length + length > 512) return undefined;
				const fontSize = font.height * sy;
				for (let i = 0; i < length; i++) {
					const code = bytes[pos + 8 + i];
					const text = font.symbol ? symbol(code) : code >= 32 && code < 127 ? String.fromCharCode(code) : undefined;
					if (!text) return undefined;
					children.push({
						id: generateUuid(), kind: 'text', text, rotation: 0, fill: '#000000', fontFamily: 'Times New Roman',
						fontSize, fontWeight: font.bold ? 700 : 400, fontStyle: font.italic ? 'italic' : 'normal',
						lineHeight: fontSize, x: x * sx, y: y * sy - .83 * fontSize, width: fontSize * 1.5, height: fontSize * 1.2,
					});
					x += short(advances + 2 * i);
				}
				break;
			}
			case 0x020b: case 0x020c: case 0x0102: case 0x0201: case 0x0209: case 0x0626:
				break;
			default: return undefined;
		}
		pos = end;
	}
	return undefined;
}
