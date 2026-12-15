import { Emitter } from './base/common/event.js';

const languageChanged = new Emitter<string>();
/** Fired after the complete catalog for this realm is available to all NLS callers. */
export const onDidChangeLanguage = languageChanged.event;

export type LocalizationParameters = Readonly<Record<string, string | number>>;

/** Stable bundle/key metadata that can be consumed without Workbench services. */
export interface LocalizationKey {
	readonly bundle: string;
	readonly key: string;
}

export interface ILocalizeInfo {
	readonly key: string;
	readonly comment: string[];
}

export interface ILocalizedString {
	readonly original: string;
	readonly value: string;
}

type LocalizeArgument = string | number | boolean | undefined | null;

export type NlsResolver = (
	bundle: string,
	key: string,
	fallback: string,
	parameters?: LocalizationParameters,
) => string;

let language = 'en';
let messages: Readonly<Record<string, Readonly<Record<string, string>>>> = {};

/** Snapshot for client-owned isolated views that cannot share this realm's resolver. */
export function getNlsMessages(): typeof messages { return messages; }
const fallbackResolver: NlsResolver = (_bundle, _key, fallback, parameters) =>
	formatNlsMessage(fallback, parameters);
let resolver: NlsResolver = fallbackResolver;

export function getNLSLanguage(): string { return language; }

/** Bootstrap must finish before importing modules that register translated metadata. */
export function setNlsMessages(locale: string, bundles: Readonly<Record<string, Readonly<Record<string, string>>>>): void {
	const changed = language !== locale || messages !== bundles;
	language = locale;
	messages = bundles;
	resolver = (bundle, key, original, parameters) => formatNlsMessage(bundles[bundle]?.[key] ?? original, parameters);
	if (changed) languageChanged.fire(locale);
}

export function localize(info: ILocalizeInfo, message: string, ...args: LocalizeArgument[]): string;
export function localize(info: LocalizationKey, message: string, ...args: LocalizeArgument[]): string;
export function localize(key: string, message: string, ...args: LocalizeArgument[]): string;
export function localize(info: ILocalizeInfo | LocalizationKey | string, message: string, ...args: LocalizeArgument[]): string {
	const key = typeof info === 'string' ? info : info.key;
	const bundle = typeof info === 'string' || !('bundle' in info) ? 'ash' : info.bundle;
	const parameters = args.length === 0 ? undefined : Object.fromEntries(args.map((value, index) => [String(index), String(value)]));
	return resolver(bundle, key, message, parameters);
}

type LocalizedArgument = LocalizeArgument | ILocalizedString;

export function localize2(info: ILocalizeInfo, message: string, ...args: LocalizedArgument[]): ILocalizedString;
export function localize2(info: LocalizationKey, message: string, ...args: LocalizedArgument[]): ILocalizedString;
export function localize2(key: string, message: string, ...args: LocalizedArgument[]): ILocalizedString;
export function localize2(info: ILocalizeInfo | LocalizationKey | string, message: string, ...args: LocalizedArgument[]): ILocalizedString {
	const original = formatNlsMessage(message, Object.fromEntries(args.map((value, index) =>
		[String(index), String(typeof value === 'object' && value ? value.original : value)])));
	return {
		original,
		// Command metadata outlives the language in which it was registered.
		get value() {
			if (!args.length) return localize(info as string, message);
			return localize(info as string, message, ...args.map(value => typeof value === 'object' && value ? value.value : value));
		},
	};
}

/** Installs the resolver for the current renderer realm. */
export function setNlsResolver(next: NlsResolver): void {
	resolver = next;
}

/** Restores source-language fallback behavior for isolated tests and hosts. */
export function resetNlsResolver(): void {
	resolver = fallbackResolver;
	language = 'en';
	messages = {};
}

export function formatNlsMessage(
	message: string,
	parameters: LocalizationParameters | undefined,
): string {
	if (!parameters) return message;
	return message.replaceAll(/\{([A-Za-z0-9_.-]+)\}/gu, (placeholder, key: string) => {
		const value = parameters[key];
		return value === undefined ? placeholder : String(value);
	});
}
