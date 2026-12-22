import { localize } from '../../../../nls.js';
import type { ChartType } from '../common/sheetCharts.js';

export const chartLabels: Record<ChartType, string> = {
	bar: localize({ bundle: 'ash.artifacts', key: 'chart_bar' }, 'Bar chart'),
	line: localize({ bundle: 'ash.artifacts', key: 'chart_line' }, 'Line chart'),
	horizontal: localize({ bundle: 'ash.artifacts', key: 'chart_horizontal' }, 'Horizontal bar chart'),
	stacked: localize({ bundle: 'ash.artifacts', key: 'chart_stacked' }, 'Stacked bar chart'),
	normalized: localize({ bundle: 'ash.artifacts', key: 'chart_normalized' }, '100% stacked bar chart'),
	area: localize({ bundle: 'ash.artifacts', key: 'chart_area' }, 'Area chart'),
	pie: localize({ bundle: 'ash.artifacts', key: 'chart_pie' }, 'Pie chart'),
	timeline: localize({ bundle: 'ash.artifacts', key: 'chart_timeline' }, 'Timeline'),
	board: localize({ bundle: 'ash.artifacts', key: 'chart_board' }, 'Status board'),
	kpi: localize({ bundle: 'ash.artifacts', key: 'chart_kpi' }, 'KPI tiles'),
	funnel: localize({ bundle: 'ash.artifacts', key: 'chart_funnel' }, 'Funnel'),
	progress: localize({ bundle: 'ash.artifacts', key: 'chart_progress' }, 'Progress bars'),
	waterfall: localize({ bundle: 'ash.artifacts', key: 'chart_waterfall' }, 'Waterfall'),
	heatmap: localize({ bundle: 'ash.artifacts', key: 'chart_heatmap' }, 'Heatmap'),
	sparklines: localize({ bundle: 'ash.artifacts', key: 'chart_sparklines' }, 'Sparklines'),
};
