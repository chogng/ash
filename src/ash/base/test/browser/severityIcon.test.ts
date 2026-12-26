import assert from 'node:assert/strict';
import { test } from 'mocha';
import { SeverityIcon } from '../../browser/ui/severityIcon/severityIcon.js';
import { Lxicon } from '../../common/lxicons.js';
import Severity from '../../common/severity.js';

test('SeverityIcon uses matching outlined and filled glyphs and accessible names', () => {
	for (const [severity, outline, filled, label] of [
		[Severity.Error, Lxicon.error, Lxicon.errorFilled, 'Error'],
		[Severity.Warning, Lxicon.warning, Lxicon.warningFilled, 'Warning'],
		[Severity.Info, Lxicon.info, Lxicon.infoFilled, 'Information'],
		[Severity.Ignore, Lxicon.info, Lxicon.infoFilled, 'Information'],
	] as const) {
		assert.equal(SeverityIcon.getIcon(severity), outline);
		assert.equal(SeverityIcon.getIcon(severity, true), filled);
		assert.equal(SeverityIcon.className(severity), `${severity === Severity.Ignore ? 'severity-ignore ' : ''}ash-icon ash-icon-${outline.id}`);
		assert.equal(SeverityIcon.getLabel(severity), label);
	}
});
