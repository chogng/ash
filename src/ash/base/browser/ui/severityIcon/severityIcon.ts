import type { Icon } from '../../../common/icon.js';
import { Lxicon } from '../../../common/lxicons.js';
import Severity from '../../../common/severity.js';
import { ThemeIcon } from '../../../common/themables.js';
import { localize } from '../../../../nls.js';

/** Resolve the glyph before rendering so window-specific icon themes still apply. */
export namespace SeverityIcon {
	export function className(severity: Severity): string {
		const classes = ThemeIcon.asClassName(getIcon(severity));
		return severity === Severity.Ignore ? `severity-ignore ${classes}` : classes;
	}

	export function getIcon(severity: Severity, filled = false): Icon {
		switch (severity) {
			case Severity.Error: return filled ? Lxicon.errorFilled : Lxicon.error;
			case Severity.Warning: return filled ? Lxicon.warningFilled : Lxicon.warning;
			default: return filled ? Lxicon.infoFilled : Lxicon.info;
		}
	}

	export function getLabel(severity: Severity): string {
		switch (severity) {
			case Severity.Error: return localize('severity.error', 'Error');
			case Severity.Warning: return localize('severity.warning', 'Warning');
			default: return localize('severity.info', 'Information');
		}
	}
}
