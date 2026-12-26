import { type LanguageDiagnosticsSource } from '../languages.js';
import { type Event } from '../../../base/common/event.js';
import { type IDisposable } from '../../../base/common/lifecycle.js';
import { URI } from '../../../base/common/uri.js';
import { createDecorator } from '../../../platform/instantiation/common/instantiation.js';
import { themeColorFromId } from '../../../base/common/themables.js';
import { accentForeground, errorForeground, warningForeground } from '../../../platform/theme/common/colors/baseColors.js';
import { MarkerSeverity, type IMarker } from '../../../platform/markers/common/markers.js';
import { Range } from '../core/range.js';
import { MinimapPosition, OverviewRulerLane, type IModelDecorationOptions, type IModelDecoration, type ITextModel } from '../model.js';

export const IMarkerDecorationsService = createDecorator<IMarkerDecorationsService>('markerDecorationsService');

export interface IMarkerLimit {
	readonly isMarkersSourceTruncated: boolean;
	readonly isMarkersTruncated: number | undefined;
}

export interface IMarkerDecorationsService {
	readonly _serviceBrand: undefined;
	/** Holds the model while at least one editor displays its markers. */
	acquire(model: ITextModel, diagnostics?: LanguageDiagnosticsSource): IDisposable;
	readonly onDidChangeMarker: Event<ITextModel>;
	readonly onDidChangeMarkerLimit: Event<ITextModel>;
	getMarkerLimits(uri: URI): IMarkerLimit | undefined;
	getMarker(uri: URI, decoration: IModelDecoration): IMarker | null;
	getLiveMarkers(uri: URI): [Range, IMarker][];
	addMarkerSuppression(uri: URI, range: Range): IDisposable;
}

/** Both live diagnostics and persisted markers use the same severity, hover and ruler styling. */
export function markerDecorationOptions(severity: MarkerSeverity, message: string, source?: string, code?: string | number): Omit<IModelDecorationOptions, 'stickiness'> {
	const prefix = [source, code].filter(value => value !== undefined).join(' ');
	const options = {
		description: 'marker-decoration',
		className: `squiggly-${MarkerSeverity[severity].toLowerCase()}`,
		showIfCollapsed: true,
		hoverMessage: { value: prefix ? `${prefix}: ${message}` : message },
	};
	if (severity === MarkerSeverity.Hint) return { ...options, zIndex: 0 };
	const color = themeColorFromId(severity === MarkerSeverity.Error ? errorForeground : severity === MarkerSeverity.Warning ? warningForeground : accentForeground);
	return {
		...options,
		overviewRuler: { color, position: OverviewRulerLane.Right },
		minimap: { color, position: MinimapPosition.Inline },
		zIndex: severity === MarkerSeverity.Error ? 30 : severity === MarkerSeverity.Warning ? 20 : 10,
	};
}
