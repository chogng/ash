import { type Event } from '../../../base/common/event.js';
import { type IDisposable } from '../../../base/common/lifecycle.js';
import { type URI } from '../../../base/common/uri.js';
import Severity from '../../../base/common/severity.js';
import { localize } from '../../../nls.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

/** Severity used by resource markers. */
export enum MarkerSeverity {
	Hint = 1,
	Info = 2,
	Warning = 4,
	Error = 8,
}

export namespace MarkerSeverity {
	export const ordered = Object.freeze([MarkerSeverity.Error, MarkerSeverity.Warning, MarkerSeverity.Info, MarkerSeverity.Hint]);

	export function compare(a: MarkerSeverity, b: MarkerSeverity): number { return b - a; }

	export function toString(severity: MarkerSeverity): string {
		switch (severity) {
			case MarkerSeverity.Error: return localize('sev.error', 'Error');
			case MarkerSeverity.Warning: return localize('sev.warning', 'Warning');
			case MarkerSeverity.Info: return localize('sev.info', 'Info');
			case MarkerSeverity.Hint: return localize('sev.hint', 'Hint');
		}
	}

	export function toStringPlural(severity: MarkerSeverity): string {
		switch (severity) {
			case MarkerSeverity.Error: return localize('sev.errors', 'Errors');
			case MarkerSeverity.Warning: return localize('sev.warnings', 'Warnings');
			case MarkerSeverity.Info: return localize('sev.infos', 'Information');
			case MarkerSeverity.Hint: return localize('sev.hints', 'Hints');
		}
	}

	export function fromSeverity(severity: Severity): MarkerSeverity {
		switch (severity) {
			case Severity.Ignore: return MarkerSeverity.Hint;
			case Severity.Info: return MarkerSeverity.Info;
			case Severity.Warning: return MarkerSeverity.Warning;
			case Severity.Error: return MarkerSeverity.Error;
		}
	}

	export function toSeverity(severity: MarkerSeverity): Severity {
		switch (severity) {
			case MarkerSeverity.Hint: return Severity.Ignore;
			case MarkerSeverity.Info: return Severity.Info;
			case MarkerSeverity.Warning: return Severity.Warning;
			case MarkerSeverity.Error: return Severity.Error;
		}
	}
}

export const enum MarkerTag {
	Unnecessary = 1,
	Deprecated = 2,
}

export interface IRelatedInformation {
	resource: URI;
	message: string;
	startLineNumber: number;
	startColumn: number;
	endLineNumber: number;
	endColumn: number;
}

/** Diagnostic data uses one-based lines and UTF-16 columns, like editor ranges. */
export interface IMarkerData {
	code?: string | { value: string; target: URI; };
	severity: MarkerSeverity;
	message: string;
	source?: string;
	startLineNumber: number;
	startColumn: number;
	endLineNumber: number;
	endColumn: number;
	modelVersionId?: number;
	relatedInformation?: IRelatedInformation[];
	tags?: MarkerTag[];
	origin?: string;
}

export interface IResourceMarker {
	resource: URI;
	marker: IMarkerData;
}

/** The service assigns ownership; decoration identifiers remain editor-owned. */
export interface IMarker extends IMarkerData {
	owner: string;
	resource: URI;
}

export interface IMarkerReadOptions {
	owner?: string;
	resource?: URI;
	severities?: number;
	take?: number;
	ignoreResourceFilters?: boolean;
}

export interface IMarkerChangeOptions {
	readonly isTruncated?: boolean;
}

export interface MarkerStatistics {
	errors: number;
	warnings: number;
	infos: number;
	unknowns: number;
}

/** Window-scoped aggregation shared by diagnostics producers and UI consumers. */
export interface IMarkerService {
	readonly _serviceBrand: undefined;
	readonly onMarkerChanged: Event<readonly URI[]>;

	getStatistics(): MarkerStatistics;
	isSourceTruncated(resource: URI): boolean;
	changeOne(owner: string, resource: URI, markers: IMarkerData[], options?: IMarkerChangeOptions): void;
	changeAll(owner: string, data: IResourceMarker[]): void;
	remove(owner: string, resources: URI[]): void;
	read(filter?: IMarkerReadOptions): IMarker[];
	installResourceFilter(resource: URI, reason: string): IDisposable;
}

export const IMarkerService = createDecorator<IMarkerService>('markerService');
