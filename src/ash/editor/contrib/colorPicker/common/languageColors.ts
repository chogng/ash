import { ITextModel } from '../../../common/model.js';
import { throwIfCancelled, CancellationToken } from '../../../../base/common/cancellation.js';
import { Color, RGBA } from '../../../../base/common/color.js';
import { type Event } from '../../../../base/common/event.js';
import { type URI } from '../../../../base/common/uri.js';
import { Range } from '../../../common/core/range.js';
import { computeDefaultDocumentColors, computeDefaultDocumentColorsAsync } from '../../../common/languages/defaultDocumentColorsComputer.js';

import { createLanguageFeatureRequest, isLanguageFeatureRequestCurrent, type IColor, type IColorInformation, type IColorPresentation, type LanguageColorRequest, type LanguageColorPresentationRequest, type DocumentColorProvider } from '../../../common/languages.js';
import { LanguageFeatureRegistry } from '../../../common/languageFeatureRegistry.js';
import { type TextModel } from '../../../common/model/textModel.js';

export interface ColorData {
	readonly information: IColorInformation & { readonly range: Range; };
	readonly provider: DocumentColorProvider;
}

export type DefaultColorDecoratorsEnablement = 'auto' | 'always' | 'never';

/** Resolves version-bound document colors while retaining the provider that owns each presentation. */
export class ColorService {
	private readonly defaultProvider = new DefaultDocumentColorProvider();
	readonly onDidChange: Event<number>;

	constructor(
		private readonly model: TextModel,
		private readonly providers: LanguageFeatureRegistry<DocumentColorProvider>,
		private readonly resource?: URI,
		private readonly onError: (error: unknown) => void = error => console.error('Stanza document color provider failed', error),
	) {
		this.onDidChange = providers.onDidChange;
	}

	async provideDocumentColors(languageId: string, enablement: DefaultColorDecoratorsEnablement, token: CancellationToken): Promise<readonly ColorData[]> {
		const request = this.createRequest(languageId, token);
		const result: ColorData[] = [];
		let validProviderFound = false;
		for (const provider of this.providers.ordered(this.model)) {
			const colors = await this.requestDocumentColors(provider, request, token);
			if (!isLanguageFeatureRequestCurrent(request)) return Object.freeze([]);
			if (!colors) continue;
			validProviderFound = true;
			const normalized = await this.normalizeColors(colors, provider, request);
			if (!isLanguageFeatureRequestCurrent(request)) return Object.freeze([]);
			for (const color of normalized) result.push(color);
		}
		if (enablement === 'always' || enablement === 'auto' && !validProviderFound) {
			const colors = await this.defaultProvider.provideDocumentColors(this.model, token);
			if (!isLanguageFeatureRequestCurrent(request)) return Object.freeze([]);
			const normalized = await this.normalizeColors(colors, this.defaultProvider, request);
			if (!isLanguageFeatureRequestCurrent(request)) return Object.freeze([]);
			for (const color of normalized) result.push(color);
		}
		return Object.freeze(result);
	}

	async provideColorPresentations(languageId: string, data: ColorData, color: IColor, token: CancellationToken): Promise<readonly IColorPresentation[]> {
		return await this.requestColorPresentations(languageId, data, color, token) ?? Object.freeze([]);
	}

	public async provideColorPresentationsFromProviders(languageId: string, range: Range, color: IColor, enablement: DefaultColorDecoratorsEnablement, token: CancellationToken): Promise<readonly IColorPresentation[]> {
		const request = this.createRequest(languageId, token);
		const result: IColorPresentation[] = [];
		let validProviderFound = false;
		for (const provider of this.providers.ordered(this.model)) {
			const values = await this.requestColorPresentations(languageId, { provider, information: { range, color } }, color, token);
			if (!isLanguageFeatureRequestCurrent(request)) { return Object.freeze([]); }
			if (!values) { continue; }
			validProviderFound = true;
			result.push(...values);
		}
		if (enablement === 'always' || enablement === 'auto' && !validProviderFound) {
			const values = await this.provideColorPresentations(languageId, { provider: this.defaultProvider, information: { range, color } }, color, token);
			if (!isLanguageFeatureRequestCurrent(request)) { return Object.freeze([]); }
			result.push(...values);
		}
		return Object.freeze(result);
	}

	private async requestColorPresentations(languageId: string, data: ColorData, color: IColor, token: CancellationToken): Promise<readonly IColorPresentation[] | undefined> {
		const request: LanguageColorPresentationRequest = Object.freeze({
			...this.createRequest(languageId, token),
			color,
			range: data.information.range,
		});
		try {
			const values = await data.provider.provideColorPresentations(this.model, request, token);
			if (!isLanguageFeatureRequestCurrent(request)) return Object.freeze([]);
			return values ? Object.freeze(values.map(normalizePresentation)) : undefined;
		} catch (error) {
			if (!isLanguageFeatureRequestCurrent(request)) return Object.freeze([]);
			this.onError(error);
			return undefined;
		}
	}

	private createRequest(languageId: string, token: CancellationToken): LanguageColorRequest {
		return Object.freeze({
			...createLanguageFeatureRequest(this.model, languageId, token),
			...(this.resource ? { resource: this.resource } : {}),
		});
	}

	private async requestDocumentColors(provider: DocumentColorProvider, request: LanguageColorRequest, token: CancellationToken): Promise<readonly IColorInformation[] | undefined> {
		try {
			return await provider.provideDocumentColors(this.model, token) ?? undefined;
		} catch (error) {
			if (!token.isCancellationRequested) this.onError(error);
			return undefined;
		}
	}

	private async normalizeColors(values: readonly IColorInformation[], provider: DocumentColorProvider, request: LanguageColorRequest): Promise<readonly ColorData[]> {
		const result: ColorData[] = [];
		for (let index = 0; index < values.length; index++) {
			if (index > 0 && index % 512 === 0) {
				await new Promise<void>(resolve => setTimeout(resolve, 0));
				if (!isLanguageFeatureRequestCurrent(request)) return [];
			}
			const value = values[index];
			const range = Range.lift(value.range);
			this.model.offsetAt(range.getStartPosition());
			this.model.offsetAt(range.getEndPosition());
			assertColor(value.color);
			result.push(Object.freeze({
				information: Object.freeze({ range, color: normalizedColor(value.color.red, value.color.green, value.color.blue, value.color.alpha) }),
				provider,
			}));
		}
		return result;
	}
}

/** Detects common CSS color literals when a language does not provide document colors. */
export class DefaultDocumentColorProvider implements DocumentColorProvider {
	provideDocumentColors(document: ITextModel, token: CancellationToken): readonly IColorInformation[] | Promise<readonly IColorInformation[]> {
		throwIfCancelled(token);
		const text = document.createVersionedSnapshot().getText();
		let lineNumber = 1, lineStart = 0, nextLineBreak: number | undefined;
		// Regex matches arrive in order. Advance snapshot coordinates only as far
		// as a match instead of allocating a second whole-document line index.
		const target = {
			getValue: () => text,
			findMatches: (regex: RegExp) => text.matchAll(regex),
			positionAt: (offset: number) => {
				throwIfCancelled(token);
				nextLineBreak ??= text.indexOf('\n', lineStart);
				while (nextLineBreak !== -1 && nextLineBreak < offset) {
					lineNumber++;
					lineStart = nextLineBreak + 1;
					nextLineBreak = text.indexOf('\n', lineStart);
				}
				return { lineNumber, column: offset - lineStart + 1 };
			},
		};
		return text.length < 65_536
			? Object.freeze(computeDefaultDocumentColors(target))
			: computeDefaultDocumentColorsAsync(target, token).then(colors => Object.freeze(colors));
	}

	provideColorPresentations(document: ITextModel, colorInfo: IColorInformation, token: CancellationToken): readonly IColorPresentation[] {
		return createColorPresentations(Range.lift(colorInfo.range), colorInfo.color);
	}
}

function createColorPresentations(range: Range, color: IColor): readonly IColorPresentation[] {
	const red = Math.round(color.red * 255);
	const green = Math.round(color.green * 255);
	const blue = Math.round(color.blue * 255);
	const alphaByte = Math.round(color.alpha * 255);
	const alpha = rounded(color.alpha, 3);
	const rgb = alphaByte === 255 ? `rgb(${red}, ${green}, ${blue})` : `rgba(${red}, ${green}, ${blue}, ${alpha})`;
	const hsla = new Color(new RGBA(red, green, blue, color.alpha)).hsla;
	const hue = hsla.h;
	const saturation = Math.round(hsla.s * 100);
	const lightness = Math.round(hsla.l * 100);
	const hsl = alphaByte === 255 ? `hsl(${hue}, ${saturation}%, ${lightness}%)` : `hsla(${hue}, ${saturation}%, ${lightness}%, ${alpha})`;
	const hex = `#${[red, green, blue, ...(alphaByte === 255 ? [] : [alphaByte])].map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
	return Object.freeze([rgb, hsl, hex].map(label => Object.freeze({ label, textEdit: Object.freeze({ range, text: label }) })));
}

function normalizePresentation(value: IColorPresentation): IColorPresentation {
	if (!value || typeof value.label !== 'string' || value.label.trim().length === 0) throw new TypeError('Language color presentation must provide a label');
	return {
		label: value.label,
		...(value.textEdit ? { textEdit: { range: value.textEdit.range, text: value.textEdit.text } } : {}),
		...(value.additionalTextEdits ? { additionalTextEdits: [...value.additionalTextEdits] } : {}),
	};
}

function assertColor(value: IColor): void {
	for (const component of [value?.red, value?.green, value?.blue, value?.alpha]) {
		if (!Number.isFinite(component) || component < 0 || component > 1) throw new TypeError('Language color provider must return color components in the range [0, 1]');
	}
}

function normalizedColor(red: number, green: number, blue: number, alpha: number): IColor {
	return Object.freeze({ red, green, blue, alpha });
}

function rounded(value: number, digits: number): number {
	const factor = 10 ** digits;
	return Math.round(value * factor) / factor;
}
