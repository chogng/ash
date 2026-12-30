import { h } from '../../../../base/browser/dom.js';
import { draftShareSource } from '../../artifact/browser/artifactDraftCatalog.js';
import { sharePage } from '../../share/browser/sharePage.js';
import { isArtifactWebLink } from '../../artifact/common/artifactWebLink.js';
import { dashboardHref, dataHref } from '../common/dataDocument.js';
import type { DataModel } from '../common/dataModel.js';
import { renderVisual, visualTitle } from './dataCharts.js';

/** Use the filtered dashboard results. A source preview can contain unrelated private rows. */
export function renderDashboard(model: DataModel, title: string, doc: Document) {
	const body = h(doc, 'div', { className: 'dashboard', attributes: { id: 'dashboard' } });
	const places = new Map([[dashboardHref, 'dashboard']]);
	model.dashboard.widgets.forEach((widget, index) => places.set(dataHref('widget', widget.id), 'card-' + (index + 1)));
	for (const widget of model.dashboard.widgets) {
		const card = h(doc, 'section', { className: widget.type, attributes: { id: places.get(dataHref('widget', widget.id))! } });
		const link = model.cardLink(widget.id);
		const target = link && places.get(link);
		const href = target ? '#' + target : isArtifactWebLink(link) ? link : undefined;
		const label = (text: string) => href ? h(doc, 'a', { attributes: { href, rel: 'noopener noreferrer' } }, text) : text;
		if (widget.type === 'text') card.append(h(doc, 'p', { className: 'ash-data-text' }, label(widget.title ?? '')));
		else {
			card.append(h(doc, 'h2', {}, label(visualTitle(model, widget))));
			renderVisual(card, model, widget, 0, Infinity, 'all');
		}
		body.append(card);
	}
	if (!body.childElementCount) return [];
	return [sharePage(title, body, `.dashboard{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr));gap:18px}
section{border:1px solid #e1e6ed;border-radius:12px;padding:20px;min-width:0;overflow:auto}
section:target{outline:2px solid #2563eb;scroll-margin:24px}section:not(.metric){grid-column:1/-1}h2{margin:0 0 12px;font-size:17px}small{display:block;color:#62708a}
table{width:100%;margin-top:16px}.ash-data-value{font-size:32px}.ash-data-text{white-space:pre-wrap}
.ash-data-bar{display:grid;grid-template-columns:minmax(80px,24%) 1fr auto;align-items:center;gap:10px;margin:8px 0}
.ash-data-track{position:relative;background:#f1f4f8}.ash-data-track div{height:14px}.ash-data-zero{position:absolute;height:100%;border-left:1px solid #8792a5}
.ash-data-line{position:relative;height:220px;margin:42px 12% 56px;border-bottom:1px solid #d8dee8}
.ash-data-line svg{width:100%;height:100%;overflow:visible;fill:none}.ash-data-line path{stroke-width:2;vector-effect:non-scaling-stroke}
.ash-data-tick,.ash-data-dot,.ash-data-dot span{position:absolute;font-size:12px;text-align:center}
.ash-data-tick{top:105%;transform:translateX(-50%)}.ash-data-dot{width:7px;height:7px;border-radius:50%;transform:translate(-50%,-50%)}
.ash-data-dot span{bottom:8px;left:50%;transform:translateX(-50%)}.ash-data-legend{display:flex;flex-wrap:wrap;gap:12px}.ash-data-legend span{border-left:4px solid;padding-left:6px}`)];
}

export const dataShareSource = draftShareSource(renderDashboard);
