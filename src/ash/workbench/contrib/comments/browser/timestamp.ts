import { getNLSLanguage } from '../../../../nls.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';

export function commentTime(timestamp: number, config: IConfigurationService): string {
	if (config.getValue('comments.useRelativeTime') === false) return new Date(timestamp).toLocaleString(getNLSLanguage());
	const seconds = (timestamp - Date.now()) / 1000;
	const formatter = new Intl.RelativeTimeFormat(getNLSLanguage(), { numeric: 'auto' });
	for (const [unit, size] of [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]] as const) {
		if (Math.abs(seconds) >= size || unit === 'second') return formatter.format(Math.round(seconds / size), unit);
	}
	return '';
}
