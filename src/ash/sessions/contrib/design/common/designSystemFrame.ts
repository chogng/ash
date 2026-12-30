import { Color } from '../../../../base/common/color.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { createCanvasVariableResolver, getCanvasResourceCatalog, resolveCanvasResources, type CanvasLibrary, type CanvasResources, type CanvasStyle } from '../../canvasEditor/common/model/canvasResources.js';

type Frame = Extract<CanvasShape, { kind: 'frame'; }>;
interface Swatch { readonly fill: string; readonly bindings?: { readonly fill: string; }; }

/** The card renders the same bound layers that the editor inserts. Use the document's current modes. */
export function createDesignSystemFrame(library: CanvasLibrary, resources: CanvasResources): Frame | undefined {
	const system = library.document.resources;
	if (!library.enabled || !system) return undefined;
	const resolve = createCanvasVariableResolver(getCanvasResourceCatalog(resources));
	const colors = system.variables.filter(variable => variable.type === 'color').flatMap(variable => {
		const fill = resolve(variable.id, resources.modes);
		return typeof fill === 'string' ? [{ name: variable.name, fill, bindings: { fill: variable.id } }] : [];
	});
	const styles = system.styles.filter(style => style.kind === 'text' && style.values.fontSize);
	if (!colors.length && !styles.length) return undefined;

	const surface = colors.find(item => /^(surface|background|canvas|page|paper|bg)([-./ ]?(0|100|default))?$/iu.test(item.name));
	const background = Color.fromHex(surface?.fill ?? '#ffffff').makeOpaque(Color.white);
	const contrast = (fill: string) => background.getContrastRatio(Color.fromHex(fill).makeOpaque(background));
	const ink = colors.find(item => /^(ink|text|foreground|fg|on[-./ ]?surface)([-./ ]?primary)?$/iu.test(item.name) && contrast(item.fill) >= 4.5)
		?? colors.find(item => contrast(item.fill) >= 4.5);
	const foreground: Swatch = ink ?? { fill: contrast('#000000') >= contrast('#ffffff') ? '#000000' : '#ffffff' };
	const heading = styles.find(style => /^(display|title|heading|h1)$/iu.test(style.name))
		?? styles.sort((left, right) => right.values.fontSize! - left.values.fontSize!)[0];
	const body = styles.find(style => /^(body|paragraph|regular)$/iu.test(style.name) && style !== heading);
	const text = (content: string, y: number, style: CanvasStyle | undefined, fontSize: number): CanvasShape => ({
		id: generateUuid(), kind: 'text', text: content, x: 48, y, width: 544, height: 80, rotation: 0,
		fill: foreground.fill, ...(foreground.bindings && { bindings: foreground.bindings }),
		fontSize, ...(style && { styleBindings: { text: style.id } }),
	});
	const palette = colors.filter(item => item !== surface).slice(0, 6);
	if (!palette.length && surface) palette.push(surface);
	const children: CanvasShape[] = [
		text(library.name, 48, heading, 42),
		text('Aa Bb Cc Dd Ee   0123456789', 136, body, 22),
	];
	const width = (544 + 8) / Math.max(1, palette.length) - 8;
	for (const [index, swatch] of palette.entries()) {
		children.push({
			id: generateUuid(), kind: 'rectangle', name: swatch.name, x: 48 + index * (width + 8), y: 232,
			width, height: 120, rotation: 0, fill: swatch.fill, bindings: swatch.bindings,
		});
	}
	const frame: Frame = {
		id: generateUuid(), name: library.name, kind: 'frame', x: 0, y: 0, width: 640, height: 400, rotation: 0, clip: true,
		fill: surface?.fill ?? '#ffffff', ...(surface && { bindings: surface.bindings }), children,
	};
	return resolveCanvasResources([frame], resources)[0] as Frame;
}
