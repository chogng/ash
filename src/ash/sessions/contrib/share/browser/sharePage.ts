import type { IShareFile } from '../../../../platform/share/common/shareProtocol.js';

/** Only the presentation DOM and fixed styles belong in the public file. */
export function sharePage(title: string, body: HTMLElement, styles = ''): IShareFile {
	const heading = body.ownerDocument.createElement('title');
	heading.textContent = title;
	const content = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${heading.outerHTML}
<style>
:root{--ash-charts-blue:#2563eb;--ash-charts-orange:#c65d0a;--ash-charts-green:#13805c;--ash-charts-purple:#8345cc;--ash-charts-red:#d13438;--ash-charts-yellow:#ad8110;--ash-charts-foreground:#233043;--ash-charts-lines:#d8dee8;--ash-editor-background:#fff}
body{margin:0 auto;padding:0 clamp(16px,4vw,48px) 56px;max-width:1160px;color:#1d2839;background:white;font:15px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
header{display:flex;gap:12px;align-items:center;border-bottom:1px solid #e1e6ed;padding:20px 0;margin-bottom:28px;font-weight:600}
header svg{flex:none;color:#66768c}
h1,h2,h3{line-height:1.25}a{color:#185abc;text-underline-offset:3px}
table{border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{border:1px solid #e1e6ed;padding:7px 12px;text-align:left;white-space:pre-wrap}
th{background:#f3f6fa;color:#354258}
${styles}
</style></head><body>
<header><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4" ry="10"/><path d="M2 12h20"/></svg>${heading.innerHTML}</header>
<main>${body.outerHTML}</main></body></html>`;
	return { path: 'index.html', contentType: 'text/html', content };
}
