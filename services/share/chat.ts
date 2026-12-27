import zhCN from '../../localization/zh-CN/sessions-share.json';
import { Marked } from '../../src/ash/base/common/marked/marked.js';
import { chatSharePageLabels, type ChatShareSnapshot } from '../../src/ash/platform/chat/common/chatShare.ts';

function escapeHtml(value: string): string {
	return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

const markdown = new Marked({
	renderer: {
		html: ({ text }) => escapeHtml(text),
		image: ({ text }) => escapeHtml(text),
		link({ href, text, tokens, autolink }) {
			const label = autolink ? escapeHtml(text) : this.parser.parseInline(tokens);
			const url = URL.parse(href);
			if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return label;
			return `<a href="${escapeHtml(url.href)}" rel="noreferrer noopener">${label}</a>`;
		},
	}
});

export function serveChat(request: Request, snapshot: ChatShareSnapshot, headers: Record<string, string>): Response {
	const chinese = /^zh(?:-|\b)/iu.test(request.headers.get('Accept-Language') ?? '');
	const labels = chatSharePageLabels(chinese ? zhCN.ash : undefined);
	const title = escapeHtml(snapshot.title);
	const messages = snapshot.messages.map(message => {
		const speaker = message.role === 'user' ? labels.user : labels.assistant;
		let content: string;
		try { content = markdown.parse(message.text, { async: false, breaks: true }); }
		catch { content = `<pre>${escapeHtml(message.text)}</pre>`; }
		return `<article><header><strong>${speaker}</strong></header>${content}</article>`;
	}).join('');
	return new Response(request.method === 'HEAD' ? null : `<!doctype html><html lang="${chinese ? 'zh-CN' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · Ash</title>
<style>
:root{color-scheme:light dark;font:16px/1.6 system-ui,sans-serif}
main{max-width:48rem;margin:auto;padding:2.5rem 1rem;overflow-wrap:anywhere}
h1{font-size:1.75rem;line-height:1.25;margin:0 0 .5rem}
small{color:GrayText}
article{border-top:1px solid color-mix(in srgb,CanvasText 22%,Canvas);margin-top:1.5rem;padding-top:1rem}
pre{overflow:auto;padding:1rem;background:color-mix(in srgb,CanvasText 7%,Canvas)}
blockquote{border-inline-start:3px solid GrayText;padding-inline-start:1rem;margin-inline:0}
table{display:block;overflow:auto;border-collapse:collapse}
td,th{border:1px solid GrayText;padding:.35rem .6rem}
</style></head><body><main><h1>${title}</h1><small>${labels.snapshot}</small>${messages}</main></body></html>`, {
		headers: {
			...headers, 'Content-Type': 'text/html; charset=utf-8',
			'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
		}
	});
}
