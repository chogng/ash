import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { optimize } from 'svgo';
import { opticalArtwork } from './artwork.ts';
import { generateToTs } from './generate-to-ts.ts';

const repositoryDirectory = resolve(import.meta.dirname, '../../..');
const iconDirectory = resolve(repositoryDirectory, 'resources/icons');
const defaultOutputs: IconOutputs = {
	manifestFile: resolve(iconDirectory, 'manifest.json'),
	typescriptFile: resolve(repositoryDirectory, 'src/ash/base/common/lxiconsLibrary.ts'),
};
const iconFilePattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.svg$/;
const unsafeSvgPattern = /<(?:script|foreignObject)\b|\son[a-z]+\s*=|(?:href|xlink:href)\s*=/i;
const paintAttributePattern = /\b(?:fill|stroke)="([^"]+)"/g;
const symbolicPaints = new Set([
	'#000',
	'#000000',
	'#fff',
	'#ffffff',
	'black',
	'currentcolor',
	'none',
	'white',
]);

export type IconRendering = 'multicolor' | 'symbolic';
type IconSourceHandling = 'check' | 'ignore' | 'write';

export interface IconOutputs {
	readonly manifestFile?: string;
	readonly typescriptFile?: string;
}

export interface GenerateIconsOptions {
	readonly outputs?: IconOutputs;
	readonly sourceDirectory?: string;
	readonly sourceHandling?: IconSourceHandling;
}

export interface GenerateIconsReport {
	readonly count: number;
	readonly outputChanged: boolean;
	readonly sourceChanged: boolean;
}

export interface GeneratedIcon {
	readonly fileName: string;
	readonly id: string;
	readonly propertyName: string;
	readonly rendering: IconRendering;
	readonly onlySize?: 16 | 20;
	readonly sourcePath: string;
	readonly svg: string;
	readonly fontCharacter?: string;
	readonly layers?: readonly { readonly id: string; readonly fontCharacter: string; readonly origin: readonly [number, number]; }[];
}

interface IconSourceUpdate {
	readonly content: string;
	readonly fileName: string;
	readonly path: string;
}

interface IconCompilation {
	readonly size: number;
	readonly icons: GeneratedIcon[];
	readonly sourceUpdates: readonly IconSourceUpdate[];
}

interface GeneratedOutput {
	readonly content: string;
	readonly label: string;
	readonly path: string;
}

export async function generateIcons(options: GenerateIconsOptions = {}): Promise<GenerateIconsReport> {
	const sourceDirectory = options.sourceDirectory ?? iconDirectory;
	const sourceHandling = options.sourceHandling ?? 'write';
	const outputs = options.outputs ?? defaultOutputs;
	const profile = resolve(sourceDirectory, 'font/sessions.json');
	const fixedBrands = new Set<string>(existsSync(profile) ? JSON.parse(await readFile(profile, 'utf8')).fixedBrands : []);
	const [ide, agent, ...optical] = await Promise.all([
		compileIcons(sourceDirectory, 'ide', 16),
		compileIcons(sourceDirectory, 'agent-window', 20, fixedBrands),
		...opticalArtwork.map(async ({ directory, size }) => [directory, await compileIcons(sourceDirectory, directory, size)] as const),
	]);
	const byId = new Map<string, GeneratedIcon>();
	const propertyNames = new Set<string>();
	for (const [size, face] of [[16, ide], [20, agent]] as const) {
		for (const icon of face.icons) {
			const other = byId.get(icon.id);
			if (!other && propertyNames.has(icon.propertyName)) {
				throw new Error(`Duplicate generated TypeScript icon name '${icon.propertyName}'`);
			}
			propertyNames.add(icon.propertyName);
			byId.set(icon.id, other ? { ...other, onlySize: undefined } : { ...icon, onlySize: size });
		}
	}
	// Optical drawings share the Agent Window glyph and its existing codepoint.
	const agentIds = new Set(agent.icons.map(icon => icon.id));
	for (const [directory, face] of optical) {
		for (const icon of face.icons) {
			if (!agentIds.has(icon.id)) {
				throw new Error(`Missing 20px source for ${directory}/${icon.fileName}`);
			}
		}
	}
	const faces = [['ide', ide], ['agent-window', agent], ...optical] as const;
	const compilation = { icons: [...byId.values()], sourceUpdates: faces.flatMap(([, face]) => face.sourceUpdates) };
	if (outputs.typescriptFile) {
		const path = resolve(sourceDirectory, 'font/manifest.json');
		// A missing prepared font must never silently turn the catalog into SVG icons.
		const font: { codepoints: Record<string, string>; sources: Record<string, Record<string, string>>; layers?: Record<string, readonly { id: string; glyph: string; origin: readonly [number, number]; }[]>; } = JSON.parse(await readFile(path, 'utf8'));
		for (const [directory, face] of faces) {
			const size = directory === 'ide' ? '16px (IDE)' : `${face.size}px (Agent Window)`;
			for (const icon of face.icons) {
				if (font.sources[directory]?.[icon.id] !== createHash('sha256').update(icon.svg).digest('hex')) {
					throw new Error(`Icon font is stale for '${icon.id}' at ${size}. Run 'pnpm icons:build'.`);
				}
			}
			if (Object.keys(font.sources[directory] ?? {}).length !== face.icons.length) {
				throw new Error(`Icon font is stale at ${size}. Run 'pnpm icons:build'.`);
			}
		}
		for (let i = 0; i < compilation.icons.length; i++) {
			const icon = compilation.icons[i]!;
			const point = font.codepoints[icon.id];
			if (!point || !/^[E-F][0-9A-F]{3}$/u.test(point)) throw new TypeError(`Missing icon font codepoint: ${icon.id}`);
			const preparedLayers = Object.hasOwn(font.layers ?? {}, icon.id) ? font.layers![icon.id] : undefined;
			if (preparedLayers && !Array.isArray(preparedLayers)) throw new TypeError(`Invalid prepared font layers: ${icon.id}`);
			const layers = preparedLayers?.map(layer => {
				const point = font.codepoints[layer.glyph];
				if (!/^[a-z][a-z0-9-]*$/u.test(layer.id) || !point || !/^[E-F][0-9A-F]{3}$/u.test(point)
					|| !Array.isArray(layer.origin) || layer.origin.length !== 2 || layer.origin.some((value: number) => !Number.isFinite(value) || value < 0 || value > 1)) {
					throw new TypeError(`Invalid prepared font layer: ${icon.id}`);
				}
				return { id: layer.id, fontCharacter: String.fromCodePoint(Number.parseInt(point, 16)), origin: layer.origin };
			});
			compilation.icons[i] = { ...icon, fontCharacter: String.fromCodePoint(Number.parseInt(point, 16)), ...(layers ? { layers } : {}) };
		}
	}
	const generatedOutputs = compileOutputs(compilation.icons, outputs);
	const staleOutputs = await findStaleOutputs(generatedOutputs);

	if (sourceHandling === 'check') {
		const failures = [
			...compilation.sourceUpdates.map((update) => `source:${update.fileName}`),
			...staleOutputs.map((output) => output.label),
		];
		if (failures.length > 0) {
			throw new Error(`Product icons require generation: ${failures.join(', ')}. Run 'pnpm icons:generate'.`);
		}
		return { count: compilation.icons.length, outputChanged: false, sourceChanged: false };
	}

	if (sourceHandling === 'write') {
		await Promise.all(compilation.sourceUpdates.map((update) => writeFile(update.path, update.content, 'utf8')));
	}
	await Promise.all(staleOutputs.map((output) => writeTextFile(output.path, output.content)));
	return {
		count: compilation.icons.length,
		outputChanged: staleOutputs.length > 0,
		sourceChanged: sourceHandling === 'write' && compilation.sourceUpdates.length > 0,
	};
}

export async function checkIcons(options: Omit<GenerateIconsOptions, 'sourceHandling'> = {}): Promise<GenerateIconsReport> {
	return generateIcons({ ...options, sourceHandling: 'check' });
}

async function compileIcons(root: string, directory: string, size: number, fixedBrands?: ReadonlySet<string>): Promise<IconCompilation> {
	const sourceDirectory = resolve(root, directory);
	const optical = directory !== 'ide' && directory !== 'agent-window';
	if (optical && !existsSync(sourceDirectory)) {
		return { size, icons: [], sourceUpdates: [] };
	}
	const iconFiles = (await readdir(sourceDirectory, { withFileTypes: true }))
		.filter((entry) => entry.isFile() && extname(entry.name) === '.svg')
		.map((entry) => entry.name)
		.sort((left, right) => {
			const leftId = basename(left, '.svg');
			const rightId = basename(right, '.svg');
			return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
		});
	if (!optical && iconFiles.length === 0) {
		throw new Error(`No product icons found in ${sourceDirectory}`);
	}

	const icons: GeneratedIcon[] = [];
	const sourceUpdates: IconSourceUpdate[] = [];
	const viewBox = new RegExp(`^<svg\\b[^>]*\\sviewBox=["']0 0 ${size} ${size}["']`, 'u');
	for (const fileName of iconFiles) {
		if (!iconFilePattern.test(fileName)) {
			throw new Error(`Invalid product icon filename '${fileName}'`);
		}
		const sourcePath = resolve(sourceDirectory, fileName);
		const source = await readFile(sourcePath, 'utf8');
		const svg = source.trim();
		validateSvg(fileName, svg);
		if (directory !== 'ide' && (!viewBox.test(svg) || /\stransform\s*=/u.test(svg))) {
			throw new Error(`${directory}/${fileName} must be drawn directly in viewBox="0 0 ${size} ${size}" without transforms`);
		}
		// Rounding brand curves can change their silhouettes and animated layer origins.
		let optimizedSvg = svg;
		if (!fixedBrands?.has(basename(fileName, '.svg'))) {
			const optimized = optimizeSvg(fileName, svg);
			optimizedSvg = size === 16 ? optimized : optimized.replace('<svg ', `<svg width="${size}" height="${size}" `);
			validateSvg(fileName, optimizedSvg);
		}

		const canonicalSource = `${optimizedSvg}\n`;
		if (source !== canonicalSource) {
			sourceUpdates.push({ content: canonicalSource, fileName: directory + '/' + fileName, path: sourcePath });
		}

		const id = basename(fileName, '.svg');
		const propertyName = typescriptPropertyName(id);
		icons.push({
			fileName,
			id,
			propertyName,
			rendering: renderingMode(optimizedSvg),
			sourcePath,
			svg: optimizedSvg,
		});
	}
	return { size, icons, sourceUpdates };
}

function compileOutputs(icons: readonly GeneratedIcon[], outputs: IconOutputs): GeneratedOutput[] {
	const generated: GeneratedOutput[] = [];
	if (outputs.manifestFile) {
		generated.push({ content: generateManifest(icons), label: 'manifest', path: outputs.manifestFile });
	}
	if (outputs.typescriptFile) {
		generated.push({ content: generateToTs(icons), label: 'typescript', path: outputs.typescriptFile });
	}
	if (generated.length === 0) {
		throw new Error('Product icon generation requires at least one output');
	}
	return generated;
}

function generateManifest(icons: readonly GeneratedIcon[]): string {
	return `${JSON.stringify({
		version: 2,
		icons: icons.map(({ fileName, id, rendering, onlySize }) => ({
			id,
			files: { 16: onlySize === 20 ? undefined : `ide/${fileName}`, 20: onlySize === 16 ? undefined : `agent-window/${fileName}` },
			rendering,
		})),
	}, null, 2)}\n`;
}

function renderingMode(svg: string): IconRendering {
	for (const [, paint] of svg.matchAll(paintAttributePattern)) {
		if (!symbolicPaints.has(paint.toLowerCase())) {
			return 'multicolor';
		}
	}
	return 'symbolic';
}

function validateSvg(fileName: string, svg: string): void {
	if (!svg.startsWith('<svg') || !svg.endsWith('</svg>')) {
		throw new Error(`Product icon '${fileName}' must contain one SVG root`);
	}
	if ((svg.match(/<svg\b/g) ?? []).length !== 1 || (svg.match(/<\/svg>/g) ?? []).length !== 1) {
		throw new Error(`Product icon '${fileName}' must contain exactly one SVG root`);
	}
	if (unsafeSvgPattern.test(svg)) {
		throw new Error(`Product icon '${fileName}' contains unsupported active or external content`);
	}
}

function optimizeSvg(fileName: string, svg: string): string {
	const iconName = basename(fileName, '.svg');
	const layered = iconName === 'ash-mark' || iconName === 'voice-mode' || iconName === 'mic' || iconName === 'projects';
	return optimize(svg, {
		path: fileName,
		multipass: true,
		plugins: [
			// Layer IDs are build inputs for the animated glyphs.
			layered ? { name: 'preset-default' as const, params: { overrides: { cleanupIds: false } } } : 'preset-default',
			...(layered ? [] : [{
				name: 'prefixIds' as const,
				params: {
					delim: '-',
					prefix: `ash-${iconName}`,
				},
			}]),
			'removeDimensions',
		],
	}).data.trim();
}

function typescriptPropertyName(id: string): string {
	const words = id.split('-');
	return `${words[0]}${words.slice(1).map(capitalize).join('')}`;
}

function capitalize(value: string): string {
	return `${value[0].toUpperCase()}${value.slice(1)}`;
}

async function findStaleOutputs(outputs: readonly GeneratedOutput[]): Promise<GeneratedOutput[]> {
	const stale: GeneratedOutput[] = [];
	for (const output of outputs) {
		try {
			const current = await readFile(output.path, 'utf8');
			if (normalizeNewlines(current) !== output.content) {
				stale.push(output);
			}
		} catch (error: unknown) {
			if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
				throw error;
			}
			stale.push(output);
		}
	}
	return stale;
}

function normalizeNewlines(content: string): string {
	return content.replaceAll('\r\n', '\n');
}

async function writeTextFile(path: string, content: string): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, content, 'utf8');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const { values } = parseArgs({
		options: {
			check: { type: 'boolean' },
			'catalog-only': { type: 'boolean' },
			'source-directory': { type: 'string' },
			'typescript-file': { type: 'string' },
		}
	});
	if (values.check && values['catalog-only']) throw new Error('--check and --catalog-only are mutually exclusive');
	const sourceDirectory = resolve(values['source-directory'] ?? iconDirectory);
	const options: GenerateIconsOptions = {
		sourceDirectory,
		outputs: {
			manifestFile: resolve(sourceDirectory, 'manifest.json'),
			...(values['catalog-only'] ? {} : { typescriptFile: resolve(values['typescript-file'] ?? defaultOutputs.typescriptFile!) }),
		},
	};
	if (values.check) {
		const report = await checkIcons(options);
		console.log(`Validated ${report.count} product icons and generated outputs.`);
	} else {
		const report = await generateIcons(options);
		const status = report.outputChanged || report.sourceChanged ? 'Generated' : 'Already generated';
		console.log(`${status} ${report.count} product icons and generated outputs.`);
	}
}
