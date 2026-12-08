import { ColorScheme, isDarkColorScheme } from '../../../../platform/theme/common/theme.js';
import type { FileIconDefinition, IWorkbenchFileIconTheme } from '../common/workbenchThemeService.js';
import { fileIconSelectorEscape, getIconClassesForLanguageId } from '../../../../editor/common/services/getIconClasses.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { getLxiconDefinition } from '../../../../base/common/lxiconsUtil.js';
import { builtinFileIcons } from '../../../common/fileIcons.js';

interface Associations {
	readonly file?: string;
	readonly folder?: string;
	readonly folderExpanded?: string;
	readonly rootFolder?: string;
	readonly rootFolderExpanded?: string;
	readonly selectors: ReadonlyMap<string, string>;
	readonly expandedFolders: ReadonlyMap<string, string>;
}

/** Validates extension icon documents and resolves their package-relative resources. */
export class FileIconThemeData implements IWorkbenchFileIconTheme {
	public readonly hasFileIcons: boolean;
	public readonly hasFolderIcons: boolean;
	private constructor(
		public readonly id: string,
		public readonly label: string,
		public readonly styleSheetContent: string,
		private readonly icons: ReadonlyMap<string, FileIconDefinition>,
		private readonly normal: Associations,
		private readonly light: Associations,
		private readonly highContrast: Associations,
		public readonly hidesExplorerArrows: boolean,
	) {
		this.hasFileIcons = [normal, light, highContrast].some(associations => associations.file !== undefined || [...associations.selectors.keys()].some(selector => selector.endsWith('-file-icon')));
		this.hasFolderIcons = [normal, light, highContrast].some(associations => associations.folder !== undefined || associations.folderExpanded !== undefined || associations.rootFolder !== undefined || associations.rootFolderExpanded !== undefined || associations.expandedFolders.size > 0 || [...associations.selectors.keys()].some(selector => selector.endsWith('-folder-icon')));
	}

	public static createBuiltin(): FileIconThemeData {
		const icons = new Map<string, FileIconDefinition>();
		for (const productIcon of new Set([Lxicon.file, ...builtinFileIcons.values()])) {
			const definition = getLxiconDefinition(productIcon.id);
			if (!definition) throw new ReferenceError(`Unknown file icon: ${productIcon.id}`);
			icons.set(productIcon.id, {
				productIcon, character: definition.fontCharacter, color: '', image: '',
				fontFamily: 'Ash UI Icons', fontSize: '100%', fontWeight: 'normal', fontStyle: 'normal',
			});
		}
		const normal: Associations = {
			file: Lxicon.file.id,
			selectors: new Map(Array.from(builtinFileIcons, ([extension, icon]) => [`${fileIconSelectorEscape(extension)}-ext-file-icon`, icon.id])),
			expandedFolders: new Map(),
		};
		const empty: Associations = { selectors: new Map(), expandedFolders: new Map() };
		return new FileIconThemeData('ash', 'Ash', suggestionStyles(icons, normal, empty, empty).join('\n'), icons, normal, empty, empty, false);
	}

	public static async load(id: string, label: string, value: unknown, readResource: (path: string) => Promise<Uint8Array>): Promise<FileIconThemeData> {
		const document = record(value);
		if (document.hidesExplorerArrows !== undefined && typeof document.hidesExplorerArrows !== 'boolean') { throw new Error('hidesExplorerArrows must be a boolean'); }
		if (document.usesCurrentColor !== undefined && typeof document.usesCurrentColor !== 'boolean') { throw new Error('usesCurrentColor must be a boolean'); }
		const fonts = new Map<string, { family: string; size: string; weight: string; style: string; }>();
		const styles: string[] = [];
		if (document.fonts !== undefined && !Array.isArray(document.fonts)) { throw new Error('Icon fonts must be an array'); }
		for (const [index, candidate] of ((document.fonts ?? []) as unknown[]).entries()) {
			const font = record(candidate);
			const fontId = text(font.id);
			if (fonts.has(fontId)) { throw new Error('Duplicate icon font'); }
			const family = 'ash-file-icon-' + Array.from(id).map(c => c.codePointAt(0)!.toString(16)).join('-') + '-' + index;
			if (!Array.isArray(font.src) || font.src.length === 0) { throw new Error('Icon font requires a source'); }
			const sources: string[] = [];
			for (const candidate of font.src) {
				const source = record(candidate);
				const format = text(source.format);
				if (!['woff', 'woff2', 'truetype', 'opentype'].includes(format)) { throw new Error('Unsupported icon font format'); }
				const data = dataUrl(await readResource(assetPath(source.path)), 'application/octet-stream');
				sources.push('url("' + data + '") format("' + format + '")');
			}
			const size = font.size === undefined ? '100%' : fontSize(font.size);
			const weight = font.weight === undefined ? 'normal' : text(font.weight);
			const style = font.style === undefined ? 'normal' : text(font.style);
			if (!/^(?:normal|bold|[1-9]00)$/.test(weight) || !['normal', 'italic', 'oblique'].includes(style)) { throw new Error('Invalid icon font weight or style'); }
			fonts.set(fontId, { family, size, weight, style });
			styles.push('@font-face{font-family:"' + family + '";src:' + sources.join(',') + ';font-weight:' + weight + ';font-style:' + style + ';font-display:block;}');
		}
		const icons = new Map<string, FileIconDefinition>();
		for (const [key, candidate] of Object.entries(record(document.iconDefinitions))) {
			const definition = record(candidate);
			const font = definition.fontId === undefined ? fonts.values().next().value : fonts.get(text(definition.fontId));
			const source = definition.iconPath === undefined ? '' : await readIconImage(definition.iconPath, readResource);
			const mask = document.usesCurrentColor === true && source
				? source
				: definition.iconMaskPath === undefined ? undefined : await readIconImage(definition.iconMaskPath, readResource);
			const image = document.usesCurrentColor === true ? '' : source;
			const character = definition.fontCharacter === undefined ? '' : text(definition.fontCharacter);
			if (!image && !mask && character && !font) { throw new Error('Unknown icon font'); }
			const color = definition.fontColor === undefined ? '' : text(definition.fontColor);
			if (color && !/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color)) { throw new Error('Invalid icon color'); }
			const escape = /^\\([0-9a-f]{1,6})$/i.exec(character);
			icons.set(key, Object.freeze({
				character: escape ? String.fromCodePoint(parseInt(escape[1]!, 16)) : character,
				fontWeight: font?.weight ?? 'normal', fontStyle: font?.style ?? 'normal',
				color, fontFamily: font?.family ?? '', fontSize: definition.fontSize === undefined ? font?.size ?? '100%' : fontSize(definition.fontSize), image, mask,
			}));
		}
		const normal = associations(document, icons);
		const light = associations(document.light ?? {}, icons);
		const highContrast = associations(document.highContrast ?? {}, icons);
		styles.push(...suggestionStyles(icons, normal, light, highContrast));
		return new FileIconThemeData(id, label, styles.join('\n'), icons, normal, light, highContrast, document.hidesExplorerArrows === true);
	}

	public resolveFileIcon(classes: readonly string[], colorScheme: ColorScheme, expanded = false): FileIconDefinition | undefined {
		const fallback = (associations: Associations): string | undefined =>
			classes.includes('rootfolder-icon')
				? (expanded ? associations.rootFolderExpanded : undefined) ?? associations.rootFolder ?? (expanded ? associations.folderExpanded : undefined) ?? associations.folder
				: classes.includes('folder-icon') ? (expanded ? associations.folderExpanded : undefined) ?? associations.folder : associations.file;
		const dark = isDarkColorScheme(colorScheme);
		const contrast = colorScheme === ColorScheme.HighContrastDark || colorScheme === ColorScheme.HighContrastLight;
		const variants: Associations[] = [];
		if (contrast) variants.push(this.highContrast);
		if (!dark) variants.push(this.light);
		variants.push(this.normal);
		const matches: FileIconDefinition[] = [];
		// Match filename/compound extension precision before applying color-scheme overrides.
		for (const className of classes) {
			for (const variant of variants) {
				const match = (expanded ? variant.expandedFolders.get(className) : undefined) ?? variant.selectors.get(className);
				if (match) matches.push(this.icons.get(match)!);
			}
		}
		for (const variant of variants) {
			const match = fallback(variant);
			if (match) matches.push(this.icons.get(match)!);
		}
		const icon = matches[0];
		if (!icon || icon.color) return icon;
		// A glyph-only association retains the color supplied by a less specific match.
		const color = matches.find(match => match.color)?.color;
		return color ? { ...icon, color } : icon;
	}
}

function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) { throw new Error('Expected an icon theme object'); }
	return value as Record<string, unknown>;
}
function text(value: unknown): string {
	if (typeof value !== 'string' || !value || value.length > 1024) { throw new Error('Invalid icon theme text'); }
	return value;
}
function fontSize(value: unknown): string {
	const size = text(value);
	if (!/^(?:[1-9][0-9]{0,2})(?:\.[0-9]+)?%$/.test(size)) { throw new Error('Icon font size must be a percentage'); }
	return size;
}
function assetPath(value: unknown): string {
	const path = text(value).replace(/^\.\//, '');
	if (path.split('/').some(part => !part || part === '.' || part === '..') || /[\\:%?#\x00-\x1f]/.test(path)) { throw new Error('Icon asset must stay inside its theme directory'); }
	return path;
}
async function readIconImage(value: unknown, readResource: (path: string) => Promise<Uint8Array>): Promise<string> {
	const path = assetPath(value);
	const extension = path.split('.').at(-1)?.toLowerCase();
	const mime = extension === 'svg' ? 'image/svg+xml' : extension === 'png' ? 'image/png' : undefined;
	if (!mime) throw new Error('Unsupported icon image format');
	return dataUrl(await readResource(path), mime);
}
function dataUrl(bytes: Uint8Array, mime: string): string {
	let binary = '';
	for (let index = 0; index < bytes.length; index += 32768) { binary += String.fromCharCode(...bytes.subarray(index, index + 32768)); }
	return 'data:' + mime + ';base64,' + btoa(binary);
}
function associations(value: unknown, icons: ReadonlyMap<string, FileIconDefinition>): Associations {
	const input = record(value);
	const checked = (value: unknown): string => {
		const id = text(value);
		if (!icons.has(id)) { throw new Error('Unknown file icon definition: ' + id); }
		return id;
	};
	const selectors = new Map<string, string>();
	const add = (value: unknown, suffix: string, target = selectors): void => {
		for (const [name, icon] of Object.entries(record(value ?? {}))) {
			target.set(`${fileIconSelectorEscape(name.toLowerCase())}-${suffix}`, checked(icon));
		}
	};
	const expandedFolders = new Map<string, string>();
	add(input.fileNames, 'name-file-icon');
	add(input.fileExtensions, 'ext-file-icon');
	add(input.folderNames, 'name-folder-icon');
	add(input.rootFolderNames, 'root-name-folder-icon');
	add(input.folderNamesExpanded, 'name-folder-icon', expandedFolders);
	add(input.rootFolderNamesExpanded, 'root-name-folder-icon', expandedFolders);
	for (const [name, icon] of Object.entries(record(input.languageIds ?? {}))) {
		selectors.set(getIconClassesForLanguageId(name.toLowerCase())[1]!, checked(icon));
	}
	return {
		...(input.file === undefined ? {} : { file: checked(input.file) }),
		...(input.folder === undefined ? {} : { folder: checked(input.folder) }),
		...(input.folderExpanded === undefined ? {} : { folderExpanded: checked(input.folderExpanded) }),
		...(input.rootFolder === undefined ? {} : { rootFolder: checked(input.rootFolder) }),
		...(input.rootFolderExpanded === undefined ? {} : { rootFolderExpanded: checked(input.rootFolderExpanded) }),
		selectors, expandedFolders,
	};
}

function suggestionStyles(icons: ReadonlyMap<string, FileIconDefinition>, normal: Associations, light: Associations, highContrast: Associations): string[] {
	const styles: string[] = [];
	const hasMasks = Array.from(icons.values()).some(icon => !!icon.mask);
	const add = (selector: string, iconId: string | undefined): void => {
		if (!iconId) return;
		const icon = icons.get(iconId)!;
		styles.push(`${selector}{font-size:0;min-width:16px;inline-size:16px;}`);
		const common = 'display:inline-block;width:16px;height:16px;vertical-align:middle;';
		// The wrapper hides fallback text at 0px; theme percentages still scale the UI font.
		const glyphFont = icon.productIcon
			? `font:var(--ash-icon-font-style, normal) var(--ash-icon-font-weight, 400) var(--ash-lxiconFontSize)/16px var(--ash-icon-font-family, ${cssString(icon.fontFamily)});`
			: `font-family:${cssString(icon.fontFamily)};font-size:calc(var(--ash-fontSize-body1) * ${parseFloat(icon.fontSize) / 100});font-weight:${icon.fontWeight};font-style:${icon.fontStyle};line-height:16px;`;
		styles.push(icon.image
			? `${selector}::before{${common}content:"";background:url(${cssString(icon.image)}) center/contain no-repeat;}`
			: `${selector}::before{${common}content:${cssString(icon.character)};${icon.color ? `color:${icon.color};` : ''}${glyphFont}}`);
		if (icon.mask) {
			styles.push(`${selector}{position:relative;} ${selector}::after{position:absolute;inset:0;content:"";background:currentColor;mask:url(${cssString(icon.mask)}) center/contain no-repeat;}`);
		} else if (hasMasks) {
			styles.push(`${selector}::after{content:none;}`);
		}
	};
	const base = ':where(.ash-workbench) .ash-themed-file-icon';
	const lightBase = ':where(.ash-workbench[data-color-scheme="light"],.ash-workbench[data-color-scheme="hcLight"]) .ash-themed-file-icon';
	const contrastBase = ':where(.ash-workbench[data-color-scheme="hcDark"],.ash-workbench[data-color-scheme="hcLight"]) .ash-themed-file-icon';
	const defaults = (prefix: string, associations: Associations): void => {
		add(`${prefix}.file-icon`, associations.file);
		add(`${prefix}.folder-icon`, associations.folder);
		add(`${prefix}.rootfolder-icon`, associations.rootFolder ?? associations.folder);
	};
	// All scheme variants share one precision order; scheme overrides break ties.
	const entries = [
		...[...normal.selectors].map(([className, iconId]) => ({ prefix: base, className, iconId })),
		...[...light.selectors].map(([className, iconId]) => ({ prefix: lightBase, className, iconId })),
		...[...highContrast.selectors].map(([className, iconId]) => ({ prefix: contrastBase, className, iconId })),
	].sort((left, right) => iconSelectorPriority(left.className) - iconSelectorPriority(right.className) || left.className.length - right.className.length);
	defaults(base, normal);
	defaults(lightBase, light);
	defaults(contrastBase, highContrast);
	for (const { prefix, className, iconId } of entries) {
		const kind = className.endsWith('-folder-icon') ? className.endsWith('-root-name-folder-icon') ? 'rootfolder-icon' : 'folder-icon' : 'file-icon';
		add(`${prefix}.${kind}[class~=${cssString(className)}]`, iconId);
	}
	return styles;
}

function iconSelectorPriority(className: string): number {
	if (className.endsWith('-lang-file-icon')) return 0;
	if (className.endsWith('-ext-file-icon')) return 1;
	return 2;
}

function cssString(value: string): string {
	return '"' + Array.from(value, character => /[a-z0-9_-]/i.test(character) ? character : `\\${character.codePointAt(0)!.toString(16)} `).join('') + '"';
}
