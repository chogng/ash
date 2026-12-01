import { createServer } from 'node:http';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from '../../../automation/test.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { Menus } from '../../../automation/menus.js';
import { Editor } from '../../../automation/editor.js';
import { drawImageAnnotation } from '../../../automation/design.js';
import type { Workbench } from '../../../automation/workbench.js';
import { readUserSettings, writeUserSettings } from '../../../automation/settings.js';
import { simpleChatGPTModelCatalog } from '../../../fixtures/chatGPTModels.js';
import { chatGPTAuthDocument } from '../../../fixtures/chatGPTAuth.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { parseOpenSessionLinkUri } from '../../../../src/ash/platform/agentHost/common/openSessionLink.js';
import { URI } from '../../../../src/ash/base/common/uri.js';
import { connectProfile } from './sessionProfileFixture.js';

declare global {
	var ashNativeFixture: {
		advance(): void; readonly sends: number; readonly cancelledEntityDetails: number; readonly pendingInitializations: number; readonly cancelledInitializations: number; releaseInitialization(): void; setOffline(value: boolean): void; setRecentHistoryRateLimited(value: boolean): void; setClockOffset(milliseconds: number): void; readonly recentHistoryRequests: number; holdUploads(value: boolean): void; readonly heldUploads: number; readonly uploadedFiles: Record<string, string>;
		seedProjectMemory(versions: readonly string[]): void;
		holdProjectDetails(value: boolean): void;
		holdProjectFileDownload(value: boolean): void;
		readonly projectFileDownloads: number;
		readonly projectSummaryReads: number;
		readonly projectDetailsReads: number;
		releaseNextUpload(): void;
		readonly projectMemoryBodies: readonly string[];
		readonly workbookRequests: number;
		readonly verificationPreparations: number;
		readonly verificationFinalizations: number;
		readonly conversationPreparations: number;
		readonly preparedWithoutMessages: boolean;
		readonly shares: readonly { readonly conversation_id: string; readonly current_node_id: string; readonly is_anonymous: boolean; }[];
		readonly replyFrames: readonly { readonly send: number; readonly at: number; readonly text: string; }[];
	};
	var ashLibraryLinkFixture: { readonly opened: string[]; restore(): void; };
	var ashTableCsvSaveFixture: { readonly calls: number; finish(filePath?: string): void; restore(): void; };
}

interface FixtureReply {
	readonly suffix: string;
	readonly streamSuffix?: string;
	readonly timestamp?: number;
	readonly sources?: readonly { readonly ref_id: string; readonly url: string; readonly title: string; readonly snippet: string; }[];
	readonly workbook?: { readonly name: string; readonly bytes: readonly number[]; };
	readonly files?: readonly { readonly name: string; readonly bytes: readonly number[]; }[];
}

/** Keep production IPC, Rust authentication, transport, verification and UI; replace only service I/O. */
async function installService(application: ElectronApplication, holdInitialization = false, historyReplySuffix: string | FixtureReply = '', historyImage = false, projectFiles = false, holdVerificationLoad = false, projectFile?: { readonly name: string; readonly body: string; }): Promise<void> {
	await application.evaluate(async ({ app, session, webContents }, { catalog, authentication, holdInitialization, historyReplySuffix, historyImage, projectFiles, holdVerificationLoad, projectFile }) => {
		const fs = process.getBuiltinModule('fs/promises');
		const path = process.getBuiltinModule('path');
		const home = path.join(process.env.HOME!, '.codex');
		await fs.mkdir(home, { recursive: true });
		await fs.writeFile(path.join(home, 'auth.json'), authentication);
		let sends = 0; let step = 0; let reply: ReadableStreamDefaultController<Uint8Array> | undefined;
		let cancelledInitializations = 0;
		let cancelledEntityDetails = 0;
		let offline = false;
		let recentHistoryRateLimited = false;
		let recentHistoryRequests = 0;
		let workbookRequests = 0;
		let verificationPreparations = 0;
		let verificationFinalizations = 0;
		const replyFrames: { send: number; at: number; text: string; }[] = [];
		const conversationPreparations: { messages: unknown[]; }[] = [];
		const shares: typeof ashNativeFixture.shares[number][] = [];
		let uploadsHeld = false;
		let heldUploads = 0;
		let projectSummaryReads = 0;
		let projectDetailsReads = 0;
		let projectDetailsGate: { readonly promise: Promise<void>; readonly resolve: () => void; } | undefined;
		let projectFileDownloadGate: typeof projectDetailsGate;
		let projectFileDownloads = 0;
		let createdProject: { id: string; display: { name: string; }; instructions: string; memory_scope: string; } | undefined;
		const now = Date.now;
		const uploadedFiles: Record<string, string> = {};
		const projectMemory = new Map<string, { file_id: string; name: string; body: string; }>();
		const initializing = new Set<() => void>();
		const pendingUploads = new Set<() => void>();
		const message = (id: string, role: string, text: string, create_time?: number) => ({ id, author: { role }, content: { content_type: 'text', parts: [text] }, create_time });
		const historyReply = typeof historyReplySuffix === 'string' ? { suffix: historyReplySuffix } : historyReplySuffix;
		const live: Record<string, { parent: string | null; message: ReturnType<typeof message>; }> = {};
		let head: string | null = null;
		let userId = '';
		let liveTitle = 'Live fixture';
		let finishVerificationLoad: (() => void) | undefined;
		const chunk = (text: string) => {
			replyFrames.push({ send: sends, at: performance.timeOrigin + performance.now(), text });
			const id = `reply-live-${sends}`;
			live[id] = { parent: userId, message: message(id, 'assistant', text, 1_794_245_520 + (sends - 1) * 60) }; head = id;
			return new TextEncoder().encode(`data: ${JSON.stringify({ conversation_id: 'fixture-live', message: live[id]!.message })}\n\n`);
		};
		globalThis.ashNativeFixture = {
			get sends() { return sends; },
			get cancelledEntityDetails() { return cancelledEntityDetails; },
			get pendingInitializations() { return initializing.size; },
			get cancelledInitializations() { return cancelledInitializations; },
			setOffline(value) { offline = value; },
			setRecentHistoryRateLimited(value) { recentHistoryRateLimited = value; },
			setClockOffset(milliseconds) { Date.now = milliseconds === 0 ? now : () => now() + milliseconds; },
			get recentHistoryRequests() { return recentHistoryRequests; },
			get workbookRequests() { return workbookRequests; },
			get verificationPreparations() { return verificationPreparations; },
			get verificationFinalizations() { return verificationFinalizations; },
			get conversationPreparations() { return conversationPreparations.length; },
			get preparedWithoutMessages() { return conversationPreparations.every(body => body.messages.length === 0); },
			get shares() { return shares; },
			get replyFrames() { return replyFrames; },
			holdUploads(value) {
				uploadsHeld = value;
				if (!value) for (const release of pendingUploads) release();
			},
			releaseNextUpload() { pendingUploads.values().next().value?.(); },
			get heldUploads() { return heldUploads; },
			holdProjectDetails(value) {
				if (value) projectDetailsGate ??= Promise.withResolvers<void>();
				else {
					projectDetailsGate?.resolve();
					projectDetailsGate = undefined;
				}
			},
			get projectSummaryReads() { return projectSummaryReads; },
			get projectDetailsReads() { return projectDetailsReads; },
			holdProjectFileDownload(value) {
				if (value) projectFileDownloadGate ??= Promise.withResolvers<void>();
				else {
					projectFileDownloadGate?.resolve();
					projectFileDownloadGate = undefined;
				}
			},
			get projectFileDownloads() { return projectFileDownloads; },
			get uploadedFiles() { return uploadedFiles; },
			seedProjectMemory(versions) {
				for (const [index, body] of versions.entries()) {
					const file_id = `file-memory-seed-${index}`;
					const name = `Ash project memory ${1_000_000_000_000 + index}-00000000-0000-0000-0000-000000000000.md`;
					projectMemory.set(file_id, { file_id, name, body: `<!-- ash-project-memory:g-p-files-fixture -->\n${body}` });
				}
			},
			get projectMemoryBodies() { return [...projectMemory.values()].map(file => file.body); },
			releaseInitialization() {
				holdInitialization = false;
				for (const release of [...initializing]) { release(); }
			},
			advance() {
				step++;
				reply!.enqueue(chunk(step === 1 ? 'First chunk, second chunk' : 'First chunk, second chunk, complete' + (historyReply.streamSuffix ?? '')));
				if (step === 2) {
					// The server continuation can be a hidden leaf after the visible reply.
					const id = `leaf-${sends}`; live[id] = { parent: head, message: message(id, 'assistant', '') }; head = id;
					reply!.enqueue(new TextEncoder().encode('data: [DONE]\n\n')); reply!.close();
				}
			},
		};
		const installed = new WeakSet<Electron.Session>();
		const browserFavicon = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" rx="3" fill="#4279ff"/><circle cx="8" cy="8" r="4" fill="white"/></svg>';
		const install = (storage: Electron.Session) => {
			if (installed.has(storage)) { return; } installed.add(storage);
			// protocol.handle replaces Chromium I/O, including its webRequest callbacks.
			// Preserve the production observer contract for these synthetic SDK requests.
			let verificationRequestId = 1_000_000;
			let beforeHeaders: ((details: { id: number; url: string; method: string; requestHeaders: object; }, callback: (value: unknown) => void) => void) | undefined;
			let completed: ((details: { id: number; statusCode: number; }) => void) | undefined;
			for (const event of ['onBeforeSendHeaders', 'onCompleted'] as const) {
				const register = storage.webRequest[event];
				Object.defineProperty(storage.webRequest, event, {
					value: (...args: unknown[]) => {
						const listener = args.at(-1);
						if (event === 'onBeforeSendHeaders') beforeHeaders = typeof listener === 'function' ? listener as typeof beforeHeaders : undefined;
						else completed = typeof listener === 'function' ? listener as typeof completed : undefined;
						return Reflect.apply(register, storage.webRequest, args);
					}
				});
			}
			storage.protocol.handle('https', request => {
				const url = new URL(request.url);
				if (url.hostname === 'example.com' && url.pathname === '/fixture-favicon.svg') {
					return new Response(browserFavicon, { headers: { 'Content-Type': 'image/svg+xml' } });
				}
				if (url.hostname === 'example.com' && url.pathname.startsWith('/browser-')) {
					const title = url.pathname.endsWith('one') ? 'First browser tab' : 'Second browser tab';
					return new Response(`<!doctype html><title>${title}</title><link rel="icon" href="/fixture-favicon.svg"><p>${title}</p>`, { headers: { 'Content-Type': 'text/html' } });
				}
				if (url.hostname !== 'chatgpt.com') { return new Response(null, { status: 404 }); }
				if (url.pathname === '/pending-resource.svg') {
					return new Response(new ReadableStream<Uint8Array>({
						start(controller) {
							finishVerificationLoad = () => {
								controller.enqueue(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'));
								controller.close();
							};
						}
					}), { headers: { 'Content-Type': 'image/svg+xml' } });
				}
				if (/^\/backend-api\/sentinel\/chat-requirements\/(?:prepare|finalize)$/u.test(url.pathname)) {
					const id = ++verificationRequestId;
					const respond = () => {
						const prepare = url.pathname.endsWith('/prepare');
						if (prepare) verificationPreparations++; else verificationFinalizations++;
						queueMicrotask(() => completed?.({ id, statusCode: 200 }));
						return Response.json(prepare ? { prepare_token: 'synthetic-sidebar-proof' } : { token: 'synthetic-proof' });
					};
					return beforeHeaders ? new Promise<Response>(resolve => beforeHeaders!({ id, url: url.href, method: 'POST', requestHeaders: {} }, () => resolve(respond()))) : respond();
				}
				if (url.pathname === '/sentinel-fixture.js') {
					return new Response(`
						let authenticated = false;
						let prepared;
						let finalized;
						export const api = {
							primeChatRequirements(value) { authenticated = value; },
							primeChatRequirementsEnforcement(_names, value) {
								authenticated = value;
								if (prepared) return;
								prepared = fetch('/backend-api/sentinel/chat-requirements/prepare').then(response => response.json());
								finalized = prepared.then(() => fetch('/backend-api/sentinel/chat-requirements/finalize')).then(response => response.json());
							},
							waitForPrimedChatRequirements() { return prepared; },
							async finalizeChatRequirements({ allowPreparedOnly }) {
								if (!allowPreparedOnly) {
									if (finalized) await finalized;
									prepared = undefined; finalized = undefined;
									return { chatRequirementsToken: 'synthetic-proof' };
								}
								if (!authenticated) throw new Error('Expected authenticated preparation');
								prepared = undefined; finalized = undefined;
								const response = await fetch('/backend-api/sentinel/chat-requirements/prepare');
								return { chatRequirementsPrepareToken: (await response.json()).prepare_token };
							},
						};
					`, { headers: { 'Content-Type': 'text/javascript' } });
				}
				return new Response('<!doctype html><title>ChatGPT verification fixture</title><script type="module" src="/sentinel-fixture.js"></script>'
					+ (holdVerificationLoad ? '<img src="/pending-resource.svg">' : ''), { headers: { 'Content-Type': 'text/html' } });
			});
			storage.fetch = async (input, init) => {
				const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
				if (url.origin === 'https://example.com' && url.pathname === '/fixture-favicon.svg') {
					return new Response(browserFavicon, { headers: { 'Content-Type': 'image/svg+xml' } });
				}
				if (url.origin === 'https://fixture.oaiusercontent.com' && init?.method === 'PUT') {
					uploadedFiles[decodeURIComponent(url.pathname.slice(1))] = Buffer.from(init.body as Uint8Array).toString('utf8');
					return new Response(null, { status: 204 });
				}
				if (url.origin === 'https://images.openai.com' && ['/static-rsc-4/fixture-zed', '/static-rsc-4/fixture-zed-alt'].includes(url.pathname)) {
					if (offline) return new Response(null, { status: 503 });
					if (init?.credentials !== 'omit' || new Headers(init.headers).has('Authorization')) throw new Error('Image CDN requests must be unauthenticated');
					const png = url.pathname.endsWith('-alt')
						? 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGNQSbn0H4QBEisEs9MpNToAAAAASUVORK5CYII='
						: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
					return new Response(Buffer.from(png, 'base64'), { headers: { 'Content-Type': 'image/png' } });
				}
				if (url.hostname !== 'chatgpt.com') { throw new Error('Unexpected fixture origin'); }
				if (url.pathname === '/backend-api/sidebar/conversation') {
					if (offline) return new Response(null, { status: 503 });
					const input = JSON.parse(String(init?.body));
					if (input.conversation_id !== 'history-one' || input.message_id !== 'answer' || !['GPUI', 'Floem'].includes(input.generic_entity_params.name) || input.locale !== 'zh-CN'
						|| new Headers(init?.headers).get('OpenAI-Sentinel-Chat-Requirements-Prepare-Token') !== 'synthetic-sidebar-proof') {
						throw new Error('Unexpected entity detail request');
					}
					if (input.generic_entity_params.name === 'Floem') {
						const frame = { c: 0, o: 'add', p: '', v: { type: 'message', data: message('floem-detail', 'assistant', 'Floem 详情首段') } };
						return new Response(new ReadableStream({
							start(controller) { controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`)); },
							cancel() { cancelledEntityDetails++; },
						}), { headers: { 'Content-Type': 'text/event-stream' } });
					}
					const imageMarker = '\uE200image_group\uE202{"layout":"carousel","query":["Zed screenshots"]}\uE201';
					const gallery = {
						type: 'image_group', matched_text: imageMarker, images: [{
							image_result: {
								content_url: 'https://images.openai.com/static-rsc-4/fixture-zed?purpose=fullsize', title: 'Zed 截图', url: 'https://example.com/zed',
							}
						}, {
							image_result: {
								content_url: 'https://images.openai.com/static-rsc-4/fixture-zed-alt?purpose=fullsize', title: 'Zed 第二张截图', url: 'https://example.com/zed-alt',
							}
						}]
					};
					const frames = [
						{ c: 0, o: 'add', p: '', v: { type: '__debug', data: {} } },
						{ c: 1, v: { type: 'message', data: message('detail', 'assistant', 'GPUI 使用 ') } },
						{ o: 'patch', v: [{ o: 'append', p: '/data/content/parts/0', v: '**GPU**' }] },
						{ v: [{ o: 'append', p: '/data/content/parts/0', v: ' 渲染。 [Zed 文档](https://example.com/zed)\n\n' + imageMarker }] },
						{ v: [{ o: 'add', p: '/data/metadata', v: { content_references: [gallery] } }] },
					];
					return new Response(frames.map(frame => `event: delta\ndata: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
				}
				if (historyImage && url.pathname === '/backend-api/files/file_diagram/download') {
					return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="#396da8"/></svg>', { headers: { 'Content-Type': 'image/svg+xml' } });
				}
				if (historyReply.workbook && (url.pathname === '/backend-api/files/file_workbook/download' || url.searchParams.get('sandbox_path') === '/mnt/data/report.xlsx')) {
					workbookRequests++;
					return new Response(new Uint8Array(historyReply.workbook.bytes), { headers: { 'Content-Type': 'application/octet-stream' } });
				}
				const file = historyReply.files?.find(file => url.searchParams.get('sandbox_path') === `/mnt/data/${file.name}`);
				if (file) {
					return new Response(new Uint8Array(file.bytes), { headers: { 'Content-Type': 'application/octet-stream' } });
				}
				if (url.pathname === '/backend-api/conversations') { recentHistoryRequests++; }
				if (offline) { return new Response(null, { status: 503 }); }
				const projectFilePath = '/backend-api/projects/g-p-files-fixture/files';
				if (projectFiles && url.pathname === projectFilePath && init?.method === 'POST') {
					const [{ file_id, name }] = JSON.parse(String(init.body)).files;
					const body = uploadedFiles[name];
					if (body === undefined) return new Response(null, { status: 400 });
					projectMemory.set(file_id, { file_id, name, body });
					return new Response(null, { status: 204 });
				}
				if (projectFiles && url.pathname.startsWith(`${projectFilePath}/`) && init?.method === 'DELETE') {
					const removed = projectMemory.delete(url.pathname.split('/').at(-1)!);
					return new Response(null, { status: removed ? 204 : 404 });
				}
				if (projectFiles && url.pathname === '/backend-api/files/process_upload_stream' && init?.method === 'POST') {
					return new Response(JSON.stringify({ event: 'file.processing.completed', file_id: JSON.parse(String(init.body)).file_id }) + '\n', {
						headers: { 'Content-Type': 'application/x-ndjson' },
					});
				}
				if (url.pathname.endsWith('/files') && init?.method === 'POST') {
					const { file_name: name } = JSON.parse(String(init.body));
					if (uploadsHeld) {
						heldUploads++;
						await new Promise<void>((resolve, reject) => {
							const signal = init.signal!;
							const release = () => { pendingUploads.delete(release); signal.removeEventListener('abort', abort); resolve(); };
							const abort = () => { pendingUploads.delete(release); reject(signal.reason); };
							signal.throwIfAborted();
							pendingUploads.add(release);
							signal.addEventListener('abort', abort, { once: true });
						});
					}
					return Response.json({ file_id: 'file-' + name.replace(/[^a-z0-9]/gu, '-'), upload_url: 'https://fixture.oaiusercontent.com/' + encodeURIComponent(name) + '?fixture=1' });
				}
				if (url.pathname.endsWith('/uploaded')) { return Response.json({ status: 'success' }); }
				if (url.pathname.endsWith('/models')) {
					if (holdInitialization) {
						await new Promise<void>((resolve, reject) => {
							const release = () => { initializing.delete(release); init?.signal?.removeEventListener('abort', abort); resolve(); };
							const abort = () => { cancelledInitializations++; initializing.delete(release); reject(init!.signal!.reason); };
							init?.signal?.throwIfAborted();
							initializing.add(release);
							init?.signal?.addEventListener('abort', abort, { once: true });
						});
					}
					return Response.json(catalog);
				}
				if (url.pathname.endsWith('/pins')) { return Response.json([{ item: { id: 'history-pin', title: 'Pinned native history' } }]); }
				if (url.pathname === '/backend-api/projects' && init?.method === 'POST') {
					const { name, instructions, memory_scope } = JSON.parse(String(init.body));
					createdProject = { id: 'g-p-created-fixture', display: { name }, instructions, memory_scope };
					return Response.json({ resource: { gizmo: createdProject } });
				}
				if (url.pathname.endsWith('/gizmos/snorlax/sidebar')) {
					projectSummaryReads++;
					const items = projectFiles ? [{ gizmo: { id: 'g-p-files-fixture', display: { name: 'File project fixture' } } }] : [];
					if (createdProject) items.push({ gizmo: createdProject });
					return Response.json({ items, cursor: null });
				}
				if (createdProject && url.pathname === '/backend-api/gizmos/g-p-created-fixture') {
					projectDetailsReads++;
					await projectDetailsGate?.promise;
					return Response.json({ gizmo: createdProject, files: [] });
				}
				if (createdProject && url.pathname === '/backend-api/gizmos/g-p-created-fixture/conversations') {
					return Response.json({ items: [], cursor: null });
				}
				if (projectFiles && url.pathname === '/backend-api/gizmos/g-p-files-fixture') {
					projectDetailsReads++;
					await projectDetailsGate?.promise;
					return Response.json({
						gizmo: { id: 'g-p-files-fixture', display: { name: 'File project fixture' } },
						files: [{ file_id: 'file-fixture-notes', name: projectFile?.name ?? 'project-fixture.txt' }, { file_id: 'file-fixture-other', name: 'other-fixture.txt' },
						...[...projectMemory.values()].map(({ file_id, name }) => ({ file_id, name }))],
					});
				}
				if (projectFiles && url.pathname.startsWith('/backend-api/files/download/file-fixture-')) {
					projectFileDownloads++;
					await projectFileDownloadGate?.promise;
					return new Response(url.pathname.endsWith('-notes') ? projectFile?.body ?? 'Saved project material fixture' : 'Second project file');
				}
				if (projectFiles && url.pathname.startsWith('/backend-api/files/download/')) {
					const file = projectMemory.get(url.pathname.split('/').at(-1)!);
					if (file) return new Response(file.body);
				}
				if (url.pathname.endsWith('/conversations')) {
					if (recentHistoryRateLimited) return new Response(null, { status: 429 });
					const first = { id: 'history-one', title: 'First native history', ...(projectFiles && { gizmo_id: 'g-p-files-fixture' }) };
					if (projectFiles && url.pathname === '/backend-api/gizmos/g-p-files-fixture/conversations') {
						return Response.json({ items: [first], cursor: null });
					}
					const items = [first, { id: 'history-two', title: 'Second native history' }, ...Array.from({ length: 30 }, (_, index) => ({ id: `history-extra-${index}`, title: `Additional history ${index}` }))];
					return Response.json({ items, total: items.length });
				}
				if (url.pathname === '/backend-api/conversations/history-one') {
					return Response.json({
						title: 'First native history', current_node: 'native-answer',
						messages: [message('native-answer', 'assistant', 'Experimental history answer' + historyReply.suffix)],
						page_info: { has_previous_page: true, start_cursor: 'fixture-before' },
					});
				}
				if (url.pathname === '/backend-api/conversations/history-one/messages' && url.searchParams.get('before') === 'fixture-before') {
					return Response.json({
						messages: [message('native-question', 'user', 'Experimental earlier question')],
						page_info: { has_previous_page: false },
					});
				}
				if (url.pathname === '/backend-api/conversations/fixture-live') {
					return Response.json({
						title: 'Live fixture', current_node: head,
						messages: Object.values(live).map(node => node.message),
						page_info: { has_previous_page: false },
					});
				}
				if (url.pathname.endsWith('/conversation/fixture-live')) {
					if (init?.method === 'PATCH' && typeof JSON.parse(String(init.body)).is_starred === 'boolean') return Response.json({ success: true });
					return Response.json({ title: liveTitle, current_node: head, mapping: live });
				}
				if (url.pathname.endsWith('/conversation/id/fixture-live/rename') && init?.method === 'POST') {
					liveTitle = JSON.parse(String(init.body)).title;
					return Response.json({ success: true });
				}
				if (url.pathname.endsWith('/conversation/id/fixture-live') && init?.method === 'DELETE') {
					return Response.json({ success: true });
				}
				if (url.pathname === '/backend-api/share/v2/create' && init?.method === 'POST') {
					const body = JSON.parse(String(init.body));
					shares.push(body);
					const validNode = body.conversation_id === 'fixture-live' ? Object.hasOwn(live, body.current_node_id)
						: body.conversation_id === 'history-one' && body.current_node_id === 'answer';
					if (!validNode || body.is_anonymous !== true) {
						return Response.json({ error: 'Wrong share target' }, { status: 400 });
					}
					return Response.json({ share_url: `https://chatgpt.com/share/fixture-${body.current_node_id}` });
				}
				if (url.pathname.endsWith('/conversation/new_branch') && init?.method === 'POST') {
					const body = JSON.parse(String(init.body));
					if (body.conversation_id !== 'fixture-live' || body.message_id !== 'reply-live-1') {
						return Response.json({ error: 'Wrong fork target' }, { status: 400 });
					}
					return Response.json({
						conversation: {
							title: 'Fork preview', current_node: body.message_id,
							mapping: { ...live, [body.message_id]: { parent: live[body.message_id]!.parent, message: message(body.message_id, 'assistant', 'Fork history from ChatGPT') } },
						}
					});
				}
				if (url.pathname.includes('/conversation/history-')) {
					const first = url.pathname.endsWith('history-one');
					const question = historyImage && first ? {
						...message('question', 'user', 'History question'),
						content: {
							content_type: 'multimodal_text', parts: [
								{ content_type: 'image_asset_pointer', asset_pointer: 'sediment://file_diagram', width: 80, height: 40 }, 'History question',
							]
						},
						metadata: { attachments: [{ id: 'file_diagram', name: 'diagram.svg', mime_type: 'image/svg+xml', size: 126 }] },
					} : message('question', 'user', 'History question');
					const answer = message('answer', 'assistant', first ? 'History one answer' + historyReply.suffix : 'History two answer', first ? historyReply.timestamp : undefined);
					const metadata = {
						content_references: historyReply.sources,
						attachments: historyReply.workbook && [{ id: 'file_workbook', name: historyReply.workbook.name }],
					};
					return Response.json({
						title: first ? 'First native history' : 'Second native history', current_node: 'answer', mapping: {
							question: { parent: null, message: question },
							answer: { parent: 'question', message: first ? { ...answer, metadata } : answer },
						}
					});
				}
				if (url.pathname.endsWith('/prepare')) {
					conversationPreparations.push(JSON.parse(String(init?.body)));
					return Response.json({ conduit_token: `header.${Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 60 })).toString('base64url')}.signature` });
				}
				if (url.pathname.endsWith('/stop_conversation')) { return Response.json({ success: true }); }
				if (url.pathname === '/realtime/vp') { return Response.json({ error: 'Synthetic unavailable voice service' }, { status: 404 }); }
				if (url.pathname.endsWith('/f/conversation') && init?.method === 'POST') {
					// Only an accepted message releases the unrelated page resource. Waiting
					// for did-finish-load instead of document readiness deadlocks this send.
					finishVerificationLoad?.(); finishVerificationLoad = undefined;
					const request = JSON.parse(String(init.body));
					if (sends && (request.conversation_id !== 'fixture-live' || request.parent_message_id !== head)) { return Response.json({ error: 'Wrong continuation' }, { status: 400 }); }
					userId = request.messages[0].id; live[userId] = { parent: head, message: request.messages[0] };
					sends++; step = 0;
					return new Response(new ReadableStream<Uint8Array>({ start(controller) { reply = controller; controller.enqueue(chunk('First chunk')); } }), { headers: { 'Content-Type': 'text/event-stream' } });
				}
				throw new Error(`Unexpected fixture path: ${url.pathname}`);
			};
		};
		install(session.defaultSession); for (const contents of webContents.getAllWebContents()) { install(contents.session); }
		app.on('session-created', install);
	}, { catalog: simpleChatGPTModelCatalog([{ slug: 'fixture', title: 'Fixture model' }]), authentication: chatGPTAuthDocument(), holdInitialization, historyReplySuffix, historyImage, projectFiles, holdVerificationLoad, projectFile });
}

const ashFixtureModel = { provider: 'custom-chat-routing-fixture', model: 'ash-routing-fixture' };

function createAshModelServer(ashRequests: string[], replySuffix = '', codeMatch?: { url: string; license: string; snippet: string; }, firstReply?: Promise<void>) {
	return createServer(async (request, response) => {
		if (request.method === 'GET') {
			response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: ashFixtureModel.model }] }));
			return;
		}
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(Buffer.from(chunk));
		ashRequests.push((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; }).model);
		if (ashRequests.length === 1) await firstReply;
		const content = JSON.stringify('Answer from Ash' + replySuffix);
		const annotations = codeMatch ? `data: ${JSON.stringify({ choices: [{ index: 0, delta: { copilot_annotations: { IPCodeCitations: [{ citations: codeMatch }] } } }] })}\n\n` : '';
		response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(`data: {"id":"ash-chat","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":${content}},"finish_reason":null}]}\n\n${annotations}data: {"id":"ash-chat","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`);
	});
}

async function configureAshModel(catalog: ReturnType<typeof createAshModelServer>, application: ElectronApplication, workbench: Workbench, workspace: string): Promise<void> {
	await new Promise<void>(resolve => catalog.listen(0, '127.0.0.1', resolve));
	const address = catalog.address();
	if (!address || typeof address === 'string') throw new Error('Ash model fixture has no port');
	const connection = await connectProfile(application, undefined, workspace, workbench.page);
	try {
		const config = await connection.client.request(APP_SERVER_METHODS['config/read'], {});
		await connection.client.request(APP_SERVER_METHODS['provider/configure'], {
			commandId: 'chat-routing-fixture', expectedRevision: config.revision, config: {
				connection: ashFixtureModel.provider, provider: ashFixtureModel.provider, baseUrl: `http://127.0.0.1:${address.port}/v1`,
				custom: { name: 'Ash routing fixture', protocol: 'chatCompletions', order: 0, contextWindow: 272_000 },
				modelContext: { [ashFixtureModel.model]: { contextWindow: 272_000 } },
			},
		});
		await connection.client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: ashFixtureModel.provider, apiKey: 'isolated-fixture-key' });
	} finally { await connection.close(); }
	const settings = await readUserSettings(workbench.page);
	await writeUserSettings(workbench.page, JSON.stringify({ ...JSON.parse(settings.content), 'models.hidden': [{ ...ashFixtureModel, visible: true }] }), settings.revision);
}

test('shows the Code conversation separator after the first send', { tag: ['@electron-app-server'] }, async ({ application: browser, target, workbench, testWorkspace }) => {
	const application = browser as ElectronApplication;
	const requests: string[] = [];
	await using catalog = createAshModelServer(requests);
	await configureAshModel(catalog, application, workbench, testWorkspace.directory);
	const page = await workbench.openAgentsWindow(target.kind);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	const conversation = page.locator('[data-part="sessions"] .ash-sessions-chat-slot.active:visible');
	const separatorWidth = () => conversation.evaluate(element => getComputedStyle(element, '::before').borderTopWidth);
	await expect(conversation.locator('[data-untitled-session-id]')).toBeVisible();
	await expect.poll(separatorWidth).toBe('0px');
	await conversation.getByRole('group', { name: 'Recent projects', exact: true })
		.getByRole('button', { name: basename(testWorkspace.directory), exact: true }).click();
	await conversation.locator('.ash-chat-input-model-action').press('ArrowDown');
	const picker = page.getByRole('dialog', { name: 'Choose a chat model' });
	const automaticModel = picker.getByRole('switch', { name: 'Auto', exact: true });
	if (await automaticModel.isChecked()) await automaticModel.press('Space');
	await picker.getByRole('menuitemradio', { name: ashFixtureModel.model, exact: true }).click();
	const composer = new Editor(conversation);
	await composer.waitForEditorFocus();
	await composer.waitForTypeInEditor('Test the Code conversation separator');
	await expect.poll(separatorWidth).toBe('0px');
	await conversation.getByRole('button', { name: 'Send', exact: true }).click();
	await expect(conversation.locator('[data-session-id]')).toBeVisible();
	await expect.poll(separatorWidth).toBe('1px');
	await expect(conversation).toContainText('Answer from Ash');
	expect(requests).toEqual([ashFixtureModel.model]);
	const sessionId = (await conversation.locator('[data-session-id]').getAttribute('data-session-id'))!;
	await page.locator('[data-action-id="sessions.newSession"] button').click();
	await expect(conversation.locator('[data-untitled-session-id]')).toBeVisible();
	await expect.poll(separatorWidth).toBe('0px');
	await page.locator(`[data-part="sidebar"] [data-item="session:${sessionId}"] .ash-sessions-list-item`).click();
	await expect(conversation.locator('[data-session-id]')).toHaveAttribute('data-session-id', sessionId);
	await expect.poll(separatorWidth).toBe('1px');
});

test.describe('Experimental ChatGPT desktop entry', () => {
	test.use({ electronUserSettings: { 'window.startupWindow': 'ide', 'workbench.locale': 'zh-CN' } });

	test('displays the first response without waiting for later chunks or completion', { tag: ['@electron-app-server'] }, async ({ application, workbench }, testInfo) => {
		await installService(application as ElectronApplication);
		const page = await workbench.openAgentsWindow('electron');
		const native = page.getByRole('region', { name: 'ChatGPT（实验性）', exact: true });
		await expect(native).toBeVisible();
		await expect.poll(() => (application as ElectronApplication).evaluate(() => ashNativeFixture.verificationFinalizations)).toBe(1);
		const samples: unknown[] = [];
		for (let iteration = 1; iteration <= 3; iteration++) {
			const input = new Editor(native);
			await input.waitForEditorFocus();
			await input.waitForTypeInEditor(`Response latency sample ${iteration}`);
			const observed = page.evaluate(async iteration => {
				const clock = () => performance.timeOrigin + performance.now();
				let ipcAt: number | undefined;
				let clickedAt: number | undefined;
				const bridge = (globalThis as unknown as { ash: { ipcRenderer: { on(channel: string, listener: (value: Uint8Array) => void): { dispose(): void; }; }; }; }).ash.ipcRenderer;
				const subscription = bridge.on('ash:message', bytes => {
					const packet = JSON.parse(new TextDecoder().decode(bytes));
					if (packet.format === 'buffer' && typeof packet.data === 'string' && atob(packet.data).includes(`reply-live-${iteration}`)) ipcAt ??= clock();
				});
				const click = (event: MouseEvent) => { if ((event.target as Element).closest('button[aria-label="发送"]')) clickedAt = clock(); };
				document.addEventListener('click', click, true);
				return new Promise<{ ipcAt?: number; clickedAt?: number; domAt: number; frameAt: number; }>((resolve, reject) => {
					const timer = setTimeout(() => { cleanup(); reject(new Error('The first response did not appear')); }, 15_000);
					const cleanup = () => { clearTimeout(timer); observer.disconnect(); subscription.dispose(); document.removeEventListener('click', click, true); };
					const observer = new MutationObserver(() => {
						const row = [...document.querySelectorAll<HTMLElement>('.ash-chat-item[data-item-id]')].find(element => element.dataset.itemId?.includes(`reply-live-${iteration}`));
						if (!row?.textContent?.includes('First chunk') || !row.getClientRects().length) return;
						const domAt = clock();
						cleanup();
						requestAnimationFrame(() => resolve({ ipcAt, clickedAt, domAt, frameAt: clock() }));
					});
					observer.observe(document.body, { childList: true, characterData: true, subtree: true });
				});
			}, iteration);
			await native.getByRole('button', { name: '发送', exact: true }).click();
			const timing = await observed;
			const frames = await (application as ElectronApplication).evaluate(() => ashNativeFixture.replyFrames);
			expect(frames.filter(frame => frame.send === iteration)).toHaveLength(1);
			expect(timing.ipcAt).toBeDefined();
			samples.push({ iteration, ...timing, producedAt: frames.at(-1)!.at });
			await testInfo.attach(`response-latency-${iteration}.json`, { body: JSON.stringify(samples.at(-1), null, 2), contentType: 'application/json' });
			await (application as ElectronApplication).evaluate(() => { ashNativeFixture.advance(); ashNativeFixture.advance(); });
			await expect(native).toContainText('First chunk, second chunk, complete');
		}
		await testInfo.attach('response-latency.json', { body: JSON.stringify(samples, null, 2), contentType: 'application/json' });
	});

	test('streams a reply while unrelated verification page resources are still loading', { tag: ['@electron-app-server'] }, async ({ application, workbench }) => {
		await installService(application as ElectronApplication, false, '', false, false, true);
		const page = await workbench.openAgentsWindow('electron');
		const native = page.getByRole('region', { name: 'ChatGPT（实验性）', exact: true });
		await expect(native).toBeVisible();
		await expect.poll(() => (application as ElectronApplication).evaluate(() => ashNativeFixture.verificationFinalizations)).toBe(1);
		await expect.poll(() => (application as ElectronApplication).evaluate(() => ashNativeFixture.sends)).toBe(0);
		const input = new Editor(native);
		await input.waitForEditorFocus();
		await input.waitForTypeInEditor('Document-ready verification');
		await expect.poll(() => (application as ElectronApplication).evaluate(() => ashNativeFixture.conversationPreparations)).toBe(1);
		expect(await (application as ElectronApplication).evaluate(() => ashNativeFixture.preparedWithoutMessages)).toBe(true);
		await native.getByRole('button', { name: '发送', exact: true }).click();
		await expect(native).toContainText('First chunk');
		await (application as ElectronApplication).evaluate(() => { ashNativeFixture.advance(); ashNativeFixture.advance(); });
		await expect(native).toContainText('First chunk, second chunk, complete');
		await expect.poll(() => (application as ElectronApplication).evaluate(() => ashNativeFixture.sends)).toBe(1);
		await expect.poll(() => (application as ElectronApplication).evaluate(() => ashNativeFixture.verificationFinalizations)).toBe(2);
		expect(await (application as ElectronApplication).evaluate(() => ashNativeFixture.conversationPreparations)).toBe(1);
	});
	test('sticky prompt stays hidden with the Workbench during entry restoration', { tag: ['@electron-app-server'] }, async ({ application, workbench }, testInfo) => {
		await installService(application as ElectronApplication, false, { suffix: '', streamSuffix: ('\n\nLong fixture reply paragraph.').repeat(120) });
		const page = await workbench.openAgentsWindow('electron');
		const native = page.locator('.ash-chatgpt-widget:visible');
		const input = new Editor(native);
		await input.waitForEditorFocus();
		await input.waitForTypeInEditor('Sticky prompt fixture');
		await native.getByRole('button', { name: '发送', exact: true }).click();
		await expect(native).toContainText('First chunk');
		await (application as ElectronApplication).evaluate(() => { ashNativeFixture.advance(); ashNativeFixture.advance(); });
		await expect(page.locator('.ash-chatgpt-widget:visible')).toContainText('Long fixture reply paragraph');
		const viewport = page.locator('.ash-chatgpt-widget:visible .ash-chat-transcript-scrollable > .ash-scrollbar-viewport');
		await viewport.hover();
		await page.mouse.wheel(0, -100_000);
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBe(0);
		await page.mouse.wheel(0, 80);
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
		const prompt = page.locator('.ash-chatgpt-widget .ash-chat-sticky-prompt').filter({ hasText: 'Sticky prompt fixture' });
		await expect(prompt).toBeVisible();
		const workbenchRoot = page.locator('.ash-sessions-window');
		await workbenchRoot.evaluate(element => element.classList.add('restoring-entry'));
		try {
			await expect(prompt).toBeHidden();
			await page.screenshot({ path: testInfo.outputPath('restoring-entry-without-sticky-leak.png') });
		} finally {
			await workbenchRoot.evaluate(element => element.classList.remove('restoring-entry'));
		}
		await expect(prompt).toBeVisible();
		await expect(page.locator('[data-part="sidebar"]')).toBeVisible();
		await prompt.focus();
		await prompt.press('Enter');
		await expect(prompt).toBeHidden();
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`Chat keeps Share on the conversation side and opens browser tabs from the editor (${locale})`, { tag: ['@electron-app-server'] }, async ({ application, target, workbench }, testInfo) => {
			await installService(application as ElectronApplication, false, '\n\n[First browser tab](https://example.com/browser-one)');
			const settings = await readUserSettings(workbench.page);
			await writeUserSettings(workbench.page, JSON.stringify({ ...JSON.parse(settings.content), 'workbench.locale': locale }), settings.revision);
			const page = await workbench.openAgentsWindow(target.kind);
			const chinese = locale === 'zh-CN';
			const titlebar = page.locator('[data-part="titlebar"]');
			const conversationActions = titlebar.getByRole('toolbar', { name: chinese ? '对话操作' : 'Conversation actions', exact: true });
			const sidePane = titlebar.getByRole('toolbar', { name: chinese ? '侧面板' : 'Side panel', exact: true });
			const shareName = chinese ? '分享' : 'Share';
			const share = conversationActions.getByRole('button', { name: shareName, exact: true });
			const toggle = sidePane.getByRole('button', { name: chinese ? '切换侧面板' : 'Toggle Side Panel', exact: true });
			const editor = page.locator('[data-part="editor"]');
			const browserName = chinese ? '浏览器' : 'Browser';
			const add = page.getByRole('button', { name: chinese ? '添加标签页' : 'Add Tab', exact: true });
			const browserItem = page.getByRole('menuitem', { name: browserName, exact: true });
			const expectShareInsetFromDivider = async (): Promise<void> => {
				await expect(share).toBeVisible();
				await expect(sidePane.getByRole('button', { name: shareName, exact: true })).toHaveCount(0);
				await expect.poll(async () => {
					const shareBounds = (await share.boundingBox())!;
					return (await editor.boundingBox())!.x - shareBounds.x - shareBounds.width;
				}).toBeCloseTo(8, 0);
			};
			await expect(share).toHaveCount(0);
			await page.getByRole('button', { name: 'First native history', exact: true }).click();
			await expect(share).toBeVisible();
			await expect(titlebar.getByRole('button', { name: chinese ? '浏览器' : 'Browser', exact: true })).toHaveCount(0);
			await expect(share).toHaveClass(/\bash-button-quiet\b/u);
			await expect(share.locator('[data-ash-icon-id="share"]')).toBeVisible();
			await expect(share.locator('.ash-button-label')).toBeHidden();
			const shareBounds = (await share.boundingBox())!;
			const toggleBounds = (await toggle.boundingBox())!;
			expect(shareBounds).toMatchObject({ width: toggleBounds.width, height: toggleBounds.height });
			expect(shareBounds.x + shareBounds.width).toBeLessThanOrEqual(toggleBounds.x);
			expect(shareBounds.y + shareBounds.height / 2).toBeCloseTo(toggleBounds.y + toggleBounds.height / 2, 0);
			await testInfo.attach(`chat-titlebar-actions-${locale}`, { body: await titlebar.screenshot(), contentType: 'image/png' });
			await toggle.hover();
			await expect(toggle).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			const hoverBackground = await toggle.evaluate(button => getComputedStyle(button).backgroundColor);
			await share.hover();
			await expect(share).toHaveCSS('background-color', hoverBackground);
			await expect(page.getByRole('tooltip')).toHaveText(shareName);
			await share.press('Tab');
			await expect(toggle).toBeFocused();
			await toggle.press('Shift+Tab');
			await expect(share).toBeFocused();
			await expect(share).toHaveCSS('outline-style', 'solid');
			await page.keyboard.press('Enter');
			const confirmation = page.getByRole('dialog');
			await expect(confirmation.getByRole('button', { name: chinese ? '创建链接' : 'Create Link', exact: true })).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(confirmation).toBeHidden();
			await expect(share).toBeFocused();

			await expect(editor).toBeHidden();
			await toggle.press('Enter');
			await expect(editor).toBeVisible();
			await expectShareInsetFromDivider();
			const browserCard = editor.locator('.ash-empty-editor-group-add-tab').getByRole('button', { name: browserName, exact: true });
			await expect(browserCard).toBeVisible();
			await add.press('Enter');
			await expect(browserItem).toBeVisible();
			await expect(browserItem.locator('.ash-button-label')).toHaveText(await browserCard.innerText());
			await page.keyboard.press('Escape');
			await expect(add).toBeFocused();
			const split = (await editor.boundingBox())!;
			const dividerY = split.y + split.height / 2;
			await page.mouse.move(split.x, dividerY);
			await page.mouse.down();
			await page.mouse.move(split.x + 64, dividerY, { steps: 8 });
			await page.mouse.up();
			await expect.poll(async () => (await editor.boundingBox())!.x).toBeGreaterThan(split.x);
			await expectShareInsetFromDivider();
			await testInfo.attach(`chat-titlebar-split-${locale}`, { body: await titlebar.screenshot(), contentType: 'image/png' });
			await toggle.press('Enter');
			await expect(editor).toBeHidden();
			await expect.poll(() => share.boundingBox()).toEqual(shareBounds);

			await page.getByRole('link', { name: 'First browser tab', exact: true }).click();
			const tab = page.getByRole('tab', { name: 'First browser tab', exact: true });
			await expect(tab).toHaveAttribute('aria-selected', 'true');
			await expectShareInsetFromDivider();
			await toggle.press('Enter');
			await expect(editor).toBeHidden();
			await toggle.press('Enter');
			await expect(tab).toHaveAttribute('aria-selected', 'true');
			await add.press('Enter');
			await browserItem.press('Enter');
			await expect(page.getByRole('tab', { name: browserName, exact: true })).toHaveAttribute('aria-selected', 'true');
			await sidePane.getByRole('button', { name: chinese ? '最大化侧面板' : 'Maximize Side Panel', exact: true }).press('Enter');
			await expect(share).toHaveCount(0);
			await sidePane.getByRole('button', { name: chinese ? '还原侧面板大小' : 'Restore Side Panel Size', exact: true }).press('Enter');
			await expectShareInsetFromDivider();
			await page.locator('.ash-window-mode-control').getByRole('button', { name: chinese ? '代码' : 'Code', exact: true }).click();
			await expect(share).toHaveCount(0);
		});
	}

	test('opens native history, pages on demand, streams a reply, and switches the default entry in Settings', { tag: ['@electron-app-server'] }, async ({ application, workbench }) => {
		await installService(application as ElectronApplication);
		const page = await workbench.openAgentsWindow('electron');
		const commands = new QuickAccess(page);
		const web = page.getByRole('region', { name: 'ChatGPT', exact: true });
		const native = page.getByRole('region', { name: 'ChatGPT（实验性）', exact: true });
		const newChat = page.locator('[data-action-id="sessions.newSession"]').getByRole('button', { name: '新建聊天', exact: true });
		await expect(native).toBeVisible();
		await expect(web).toBeHidden();
		const savedChat = page.locator('[data-item="chatgpt-native:history-one"] .ash-sessions-list-item');
		await savedChat.click();
		await expect(native).toContainText('Experimental history answer');
		const experimentalReplyActions = native.getByRole('toolbar', { name: '回复操作', exact: true }).first();
		await expect(experimentalReplyActions.getByRole('button', { name: '分享回复', exact: true })).toBeVisible();
		await expect(experimentalReplyActions.getByRole('button', { name: '更多操作', exact: true })).toHaveCount(0);
		await expect(native.getByText('Experimental earlier question', { exact: true })).toHaveCount(0);
		await native.locator('.ash-chat-history-pagination').getByRole('button').click();
		await expect(native).toContainText('Experimental earlier question');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: '代码', exact: true }).click();
		await expect(native).toBeHidden();
		await expect(savedChat).toHaveCount(0);
		await page.locator('.ash-window-mode-control').getByRole('button', { name: '聊天 / Agents', exact: true }).click();
		await expect(savedChat).toBeVisible();
		await savedChat.click();
		await expect(native).toContainText('Experimental history answer');
		await expect(savedChat).toHaveAttribute('aria-current', 'page');
		await newChat.click();
		const nativeInput = new Editor(native);
		await nativeInput.waitForEditorFocus();
		await nativeInput.waitForTypeInEditor('Experimental draft');
		await native.getByRole('button', { name: '发送', exact: true }).click();
		await expect(native).toContainText('First chunk');
		await (application as ElectronApplication).evaluate(() => { ashNativeFixture.advance(); ashNativeFixture.advance(); });
		await expect(native).toContainText('First chunk, second chunk, complete');

		await commands.runCommand('workbench.action.openSettings');
		const settings = page.locator('.ash-sessions-settings-dialog');
		await settings.getByRole('button', { name: '通用', exact: true }).click();
		const backend = settings.getByRole('combobox', { name: '默认 ChatGPT 入口', exact: true });
		await expect(backend).toHaveText('ChatGPT（实验性）');
		await backend.press('Enter');
		await page.getByRole('option', { name: 'ChatGPT 网页版', exact: true }).click();
		await expect(backend).toHaveText('ChatGPT 网页版');
		await expect.poll(async () => JSON.parse((await readUserSettings(page)).content)['sessions.chatgpt.defaultBackend']).toBe('chatgptweb');
		await page.keyboard.press('Escape');
		await expect(settings).toBeHidden();
		await expect(native).toBeVisible();
		await newChat.click();
		await expect(web).toBeVisible();
		await expect(native).toBeHidden();
		await expect(page.locator('[data-item^="chatgpt-native:"]')).toHaveCount(0);
		await expect(web.locator('.ash-chat-input-model-action')).toHaveText('Fixture model');
		const webInput = new Editor(web);
		await webInput.waitForEditorFocus();
		await webInput.waitForTypeInEditor('Web draft');
		await commands.runCommand('sessions.open.experimentalChatgpt');
		await expect(native).toContainText('First chunk, second chunk, complete');
		await commands.runCommand('sessions.open.chatgpt');
		await webInput.waitForEditorContents(text => text.includes('Web draft'));
	});
});

test.describe('Unified Chat sidebar', () => {
	test.use({ electronWindowMode: 'active', electronUserSettings: { 'window.startupWindow': 'ide', 'workbench.locale': 'zh-CN', 'sessions.chatgpt.defaultBackend': 'chatgptweb' } });

	test('keeps ChatGPT composer commands in the active ChatGPT page', { tag: ['@electron-app-server'] }, async ({ application, workbench }) => {
		await installService(application as ElectronApplication);
		const page = await workbench.openAgentsWindow('electron');
		const chat = new Editor(page.getByRole('region', { name: 'ChatGPT', exact: true }));
		const mode = page.locator('.ash-window-mode-control');
		const palette = new QuickAccess(page);
		const commands = ['reload', 'toggleScrollOptimization', 'signIn', 'useCodexLogin', 'signOut'];
		const commandItem = (id: string) => palette.items.filter({ has: page.locator('.ash-quick-pick-row-description').getByText(`sessions.chatgpt.${id}`, { exact: true }) });
		await chat.waitForEditorFocus();
		await palette.open();
		for (const command of commands) {
			await palette.search(`>sessions.chatgpt.${command}`);
			await expect(commandItem(command)).toBeVisible();
		}
		await palette.close();
		await mode.getByRole('button', { name: '代码', exact: true }).click();
		await new Editor(page.locator('.ash-sessions-chat-slot.active:visible .chat-composer')).waitForEditorFocus();
		await palette.open();
		for (const command of commands) {
			await palette.search(`>sessions.chatgpt.${command}`);
			await expect(commandItem(command)).toHaveCount(0);
		}
		await palette.close();
		await mode.getByRole('button', { name: '聊天 / Agents', exact: true }).click();
		await chat.waitForEditorFocus();
		await palette.open('>sessions.chatgpt.reload');
		await expect(commandItem('reload')).toBeVisible();
		await palette.close();
	});

	test('sends slash text to ChatGPT without exposing Code composer commands', { tag: ['@electron-app-server'] }, async ({ application, workbench }) => {
		const electron = application as ElectronApplication;
		await installService(electron);
		const page = await workbench.openAgentsWindow('electron');
		const chat = page.getByRole('region', { name: 'ChatGPT', exact: true });
		const composer = new Editor(chat);
		await composer.waitForEditorFocus();
		const palette = new QuickAccess(page);
		await palette.open('>workbench.action.chat.openModelPicker');
		await expect(palette.items.filter({ hasText: '聊天：打开模型选择器' })).toBeVisible();
		for (const command of ['openAgentPicker', 'openPermissionPicker', 'openWorkspacePicker', 'configureTools', 'steerWithMessage']) {
			await palette.search(`>workbench.action.chat.${command}`);
			await expect(palette.items.filter({ has: page.locator('.ash-quick-pick-row-description').getByText(`workbench.action.chat.${command}`, { exact: true }) })).toHaveCount(0);
		}
		await palette.close();
		await composer.waitForEditorFocus();
		await page.keyboard.insertText('/btw check the draft');
		await composer.input.press('Enter');
		await expect(chat).toContainText('/btw check the draft');
		await expect(chat).toContainText('First chunk');
		expect(await electron.evaluate(() => ashNativeFixture.sends)).toBe(1);
	});

	test('exports chat Markdown tables as safe CSV through cancellation and repeated saves', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
		const electron = application as ElectronApplication;
		await installService(electron, false, '\n\n' + [
			'| Text | Code |', '| --- | --- |', '| =1+1 | `=1+1` |', '| +1+1 | `-42` |',
			'| @SUM(1) | &#160;=1+1 |', '| =1+1",=2+2 | `=SUM(1,2)` |',
			'', '| Name | Value |', '| --- | --- |', '| 中文 | 42 |', '| say "hi", please | `00123` |', '| line break | |',
		].join('\n'));
		const page = await workbench.openAgentsWindow(target.kind);
		await page.getByRole('button', { name: 'First native history', exact: true }).click();
		const chat = page.getByRole('region', { name: 'ChatGPT', exact: true });
		const exports = chat.getByRole('button', { name: '将表格导出为 CSV', exact: true });
		await expect(exports).toHaveCount(2);
		const cells = ['=1+1', '=1+1', '+1+1', '-42', '@SUM(1)', '\u00a0=1+1', '=1+1",=2+2', '=SUM(1,2)', '中文', '42', 'say "hi", please', '00123', 'line break', ''];
		await expect.poll(() => chat.getByRole('cell').allInnerTexts()).toEqual(cells);
		const actions = chat.locator('.ash-chat-content-actions').filter({ has: page.getByRole('button', { name: '将表格导出为 CSV', exact: true }) }).first();
		const directory = await realpath(testWorkspace.directory);
		const safePath = join(directory, 'safe-table.csv');
		const ordinaryPath = join(directory, 'ordinary-table.csv');
		const expected = '"Text","Code"\r\n"\'=1+1","\'=1+1"\r\n"\'+1+1","\'-42"\r\n"\'@SUM(1)","\'\u00a0=1+1"\r\n"\'=1+1"",=2+2","\'=SUM(1,2)"\r\n';
		await electron.evaluate(({ dialog }) => {
			const original = dialog.showSaveDialog;
			let calls = 0;
			let pending: ((value: { canceled: boolean; filePath: string; }) => void) | undefined;
			dialog.showSaveDialog = async () => {
				calls++;
				return new Promise(resolve => { pending = resolve; });
			};
			globalThis.ashTableCsvSaveFixture = {
				get calls() { return calls; },
				finish(filePath) { pending?.({ canceled: !filePath, filePath: filePath ?? '' }); pending = undefined; },
				restore() { dialog.showSaveDialog = original; pending?.({ canceled: true, filePath: '' }); },
			};
		});
		try {
			await exports.nth(0).press('Enter');
			await expect.poll(() => electron.evaluate(() => ashTableCsvSaveFixture.calls)).toBe(1);
			await exports.nth(0).press('Enter');
			expect(await electron.evaluate(() => ashTableCsvSaveFixture.calls)).toBe(1);
			await electron.evaluate(() => ashTableCsvSaveFixture.finish());
			await expect(actions).not.toHaveAttribute('aria-busy', 'true');
			expect((await readdir(directory)).filter(name => name.endsWith('.csv'))).toEqual([]);
			for (const [index, path, content] of [[0, safePath, expected], [1, ordinaryPath, '"Name","Value"\r\n"中文","42"\r\n"say ""hi"", please","00123"\r\n"line break",""\r\n'], [0, safePath, expected]] as const) {
				const previous = await electron.evaluate(() => ashTableCsvSaveFixture.calls);
				if (index === 0 && previous > 1) await writeFile(path, 'stale export');
				await exports.nth(index).press('Enter');
				await expect.poll(() => electron.evaluate(() => ashTableCsvSaveFixture.calls)).toBe(previous + 1);
				await electron.evaluate((_electron, path) => ashTableCsvSaveFixture.finish(path), path);
				await expect.poll(() => readFile(path, 'utf8').catch(() => '')).toBe(content);
				await expect(chat.locator('.ash-chat-content-actions[aria-busy="true"]')).toHaveCount(0);
			}
			expect(await chat.getByRole('cell').allInnerTexts()).toEqual(cells);
			await testInfo.attach('safe-table.csv', { path: safePath, contentType: 'text/csv' });
			await testInfo.attach('ordinary-table.csv', { path: ordinaryPath, contentType: 'text/csv' });
			await testInfo.attach('table-csv-export', { body: await page.screenshot(), contentType: 'image/png' });
		} finally {
			await electron.evaluate(() => ashTableCsvSaveFixture.restore());
		}
	});

	test('opens a ChatGPT Web writing block as an editable Docs copy', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
		const electron = application as ElectronApplication;
		const suffix = [
			'', '', ':::writing{title="First copy"}', 'First block only', ':::', '',
			':::writing{title="Travel draft"}', '## Weekend itinerary', '',
			'**Start early** and bring an [offline map](https://example.com/map).', '',
			'3. Take the train', '   - Pack lunch', '', '| Stop | Time |', '| --- | ---: |', '| Station | 08:30 |', '',
			'```sh', 'echo ready', '```', ':::',
		].join('\n');
		await installService(electron, false, suffix);
		const page = await workbench.openAgentsWindow(target.kind);
		await page.getByRole('button', { name: 'First native history', exact: true }).click();
		const chat = page.getByRole('region', { name: 'ChatGPT', exact: true });
		const edit = chat.getByRole('link', { name: '在 Docs 中编辑', exact: true });
		await expect(edit).toHaveCount(2);
		await edit.nth(1).press('Enter');
		const workspace = page.locator('.ash-code-page-group .ash-docs-workspace:visible');
		const header = page.locator('[data-part="titlebar"] .ash-sessions-titlebar-editor-page');
		const docs = workspace.locator('.stanza-arkdown-prose');
		await expect(docs).toBeVisible();
		await expect(header.getByRole('heading')).toHaveText('Travel draft.md');
		await expect(page.getByRole('tab', { name: /^Travel draft\.md/u })).toHaveCount(0);
		await expect(page.locator('.ash-window-mode-control').getByRole('button', { name: '聊天 / Agents', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await expect(docs.locator('table')).toBeVisible();
		await expect(docs.locator('ol')).toHaveAttribute('start', '3');
		await expect(docs.locator('ol ul')).toBeVisible();
		await expect(docs.locator('strong')).toHaveText('Start early');
		await expect(docs.getByText('First block only')).toHaveCount(0);
		await expect(docs).toBeFocused();
		await docs.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home');
		await docs.press(process.platform === 'darwin' ? 'Meta+Shift+ArrowRight' : 'Shift+End');
		await page.keyboard.insertText('Edited weekend itinerary');
		await page.screenshot({ path: testInfo.outputPath('chatgpt-writing-in-docs.png') });

		const path = join(await realpath(testWorkspace.directory), 'Travel draft.md');
		await electron.evaluate(({ dialog }, filePath) => {
			dialog.showSaveDialog = async () => ({ canceled: false, filePath });
		}, path);
		await header.getByRole('button', { name: '保存文档' }).press('Enter');
		await expect.poll(() => readFile(path, 'utf8').catch(() => '')).toContain('Edited weekend itinerary');
		const saved = await readFile(path, 'utf8');
		expect(saved).toContain('echo ready');
		expect(saved).toContain('```sh');
		expect(saved).toContain('---:');
		expect(saved).toContain('https://example.com/map');
		expect(saved).not.toContain('First block only');
		await expect(header.getByRole('heading')).toHaveText('Travel draft.md');
		await expect(page.locator('.ash-window-mode-control').getByRole('button', { name: '聊天 / Agents', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await header.getByRole('button', { name: '返回 Artifacts' }).press('Enter');
		await expect(docs).toHaveCount(0);
		await page.locator('.ash-artifacts-card.docs:not([data-artifact-example])').getByText('Travel draft', { exact: true }).click();
		await expect(docs.getByRole('heading', { name: 'Edited weekend itinerary', exact: true })).toBeVisible();
		await page.getByRole('button', { name: 'First native history', exact: true }).click();
		await expect(chat).toContainText('Weekend itinerary');
		expect(await electron.evaluate(() => ashNativeFixture.sends)).toBe(0);
	});

	test('splits the Chat titlebar at the resizable Entity details column', { tag: ['@electron-app-server'] }, async ({ application, target, workbench }, testInfo) => {
		const suffix = '\n\n<Entity category="software" value="GPUI" disambig="Zed Rust GPU UI framework"/>';
		await installService(application as ElectronApplication, false, { suffix, sources: [] });
		const page = await workbench.openAgentsWindow(target.kind);
		await page.getByRole('button', { name: 'First native history', exact: true }).click();
		const chat = page.getByRole('region', { name: 'ChatGPT', exact: true });
		const entity = chat.getByRole('link', { name: 'GPUI', exact: true });
		const titlebar = page.locator('.ash-sessions-titlebar');
		const share = titlebar.getByRole('toolbar', { name: '对话操作', exact: true }).getByRole('button', { name: '分享', exact: true });
		await expect(share).toBeVisible();
		const fullTitlebar = (await titlebar.boundingBox())!;
		await entity.press('Enter');
		const closeDetails = page.getByRole('button', { name: '关闭详情', exact: true });
		await expect(closeDetails).toBeVisible();

		const auxiliary = page.locator('.ash-sessions-auxiliarybar-frame');
		const auxiliaryTitle = auxiliary.locator('.ash-pane-composite-title');
		await expect(auxiliaryTitle.getByText('实体详情', { exact: true })).toBeVisible();
		await expect(auxiliaryTitle.getByRole('button', { name: '关闭详情', exact: true })).toBeFocused();
		await expect(auxiliaryTitle).toHaveCSS('border-bottom-width', '1px');
		await expect(auxiliaryTitle.locator('.ash-chat-entity-details-actions')).toHaveCSS('-webkit-app-region', 'no-drag');
		const closeBounds = (await closeDetails.boundingBox())!;
		expect(closeBounds.width).toBe(closeBounds.height);
		const surface = await page.locator('[data-part="sessions"]').evaluate(element => getComputedStyle(element).backgroundColor);
		await expect(auxiliary.locator('.ash-sessions-auxiliarybar')).toHaveCSS('background-color', surface);
		await expect(auxiliaryTitle).toHaveCSS('background-color', surface);
		const splitTitlebar = (await titlebar.boundingBox())!;
		const auxiliaryBounds = (await auxiliary.boundingBox())!;
		const auxiliaryTitleBounds = (await auxiliaryTitle.boundingBox())!;
		const shareBounds = (await share.boundingBox())!;
		expect(auxiliaryBounds.y).toBeCloseTo(splitTitlebar.y, 0);
		expect(auxiliaryTitleBounds.y).toBeCloseTo(splitTitlebar.y, 0);
		expect(auxiliaryTitleBounds.height).toBeCloseTo(splitTitlebar.height, 0);
		expect(auxiliaryBounds.x).toBeCloseTo(splitTitlebar.x + splitTitlebar.width, 0);
		expect(auxiliaryBounds.x + auxiliaryBounds.width).toBeCloseTo(fullTitlebar.x + fullTitlebar.width, 0);
		expect(shareBounds.x + shareBounds.width).toBeLessThanOrEqual(auxiliaryBounds.x);

		const sash = page.locator('.ash-sessions-workbench-layout > .ash-grid > .ash-split-view > .ash-sash-vertical');
		const sashBounds = (await sash.boundingBox())!;
		expect(sashBounds.y).toBeCloseTo(splitTitlebar.y, 0);
		expect(sashBounds.height).toBeCloseTo(auxiliaryBounds.height, 0);
		await expect(sash).toHaveCSS('-webkit-app-region', 'no-drag');
		const sashY = splitTitlebar.y + splitTitlebar.height / 2;
		await page.mouse.move(auxiliaryBounds.x, sashY);
		await page.mouse.down();
		try {
			await page.mouse.move(auxiliaryBounds.x - 24, sashY, { steps: 4 });
			await expect.poll(async () => (await auxiliary.boundingBox())!.x).toBeCloseTo(auxiliaryBounds.x - 24, 0);
		} finally {
			await page.mouse.up();
		}
		const resizedTitlebar = (await titlebar.boundingBox())!;
		expect(resizedTitlebar.x + resizedTitlebar.width).toBeCloseTo(auxiliaryBounds.x - 24, 0);
		const resizedShare = (await share.boundingBox())!;
		expect(resizedShare.x).toBeCloseTo(shareBounds.x - 24, 0);
		await testInfo.attach('chat-entity-titlebar-split', { body: await page.screenshot(), contentType: 'image/png' });

		await closeDetails.click();
		await expect(auxiliary).toBeHidden();
		await expect(entity).toBeFocused();
		await expect.poll(async () => (await titlebar.boundingBox())?.width).toBeCloseTo(fullTitlebar.width, 0);
	});

	test('renders ChatGPT entity labels and previews explicit source links', { tag: ['@electron-app-server'] }, async ({ application, target, workbench }, testInfo) => {
		const reply = '\n\n' + [
			'| 框架 | 核心特点 |',
			'| --- | --- |',
			'| <Entity category="software" value="GPUI" disambig="Zed Rust GPU UI framework"/> | Zed 使用的 GPU UI 框架 |',
			'| <Entity data={{"category":"software","value":"Floem","disambig":"Lapce"}}/> | Lapce 使用的响应式 UI |',
			'',
			'参见 urlFloem 文档turn2search1。',
			'',
			'<Link url="https://github.com/lapce/floem" title="Floem 源码"/>',
			'',
			'![正文图片](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==)',
			'',
			'```diff:rust',
			'-let value = 1;',
			'+let value = 2;',
			'```',
		].join('\n');
		const source = { ref_id: 'turn2search1', url: 'https://example.com/floem', title: 'Floem 文档', snippet: '介绍响应式组件与布局。' };
		await installService(application as ElectronApplication, false, { suffix: reply, sources: [source] });
		const page = await workbench.openAgentsWindow(target.kind);
		await page.getByRole('button', { name: 'First native history', exact: true }).click();
		const chat = page.getByRole('region', { name: 'ChatGPT', exact: true });
		const table = chat.getByRole('table');
		await expect(table).toBeVisible();
		const inlineImage = chat.getByRole('button', { name: '预览 正文图片', exact: true });
		await inlineImage.press('Enter');
		const inlinePreview = page.getByRole('dialog', { name: '预览 正文图片', exact: true });
		await expect(inlinePreview).toBeVisible();
		await expect(inlinePreview.getByRole('toolbar', { name: '图片导航', exact: true })).toHaveCount(0);
		await expect(inlinePreview.getByRole('group', { name: '选择图片', exact: true })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(inlinePreview).toBeHidden();
		await expect(inlineImage).toBeFocused();
		await expect(table.getByRole('cell')).toHaveText(['GPUI', 'Zed 使用的 GPU UI 框架', 'Floem', 'Lapce 使用的响应式 UI']);
		const entity = table.getByRole('link', { name: 'GPUI', exact: true });
		await entity.press('Enter');
		const details = page.getByRole('heading', { name: 'GPUI', exact: true });
		await expect(details).toBeVisible();
		const sourceLink = page.getByRole('link', { name: 'Zed 文档', exact: true });
		await expect(sourceLink).toBeInViewport({ ratio: 1 });
		await expect(sourceLink).toHaveAttribute('href', 'https://example.com/zed');
		const detailPane = page.locator('.ash-chat-entity-details');
		await expect(detailPane.locator('strong')).toHaveText('GPU');
		const gallery = detailPane.getByRole('group', { name: '图集', exact: true });
		const image = gallery.getByRole('button', { name: '预览 Zed 截图', exact: true });
		await expect(image).toBeVisible();
		await expect(gallery.getByRole('link', { name: 'Zed 截图 的图片来源', exact: true })).toHaveAttribute('href', 'https://example.com/zed');
		const next = gallery.getByRole('button', { name: '下一张图片', exact: true });
		const secondImage = gallery.getByRole('button', { name: '预览 Zed 第二张截图', exact: true });
		await expect(gallery.getByRole('status')).toHaveText('1 / 2');
		await next.click();
		await expect(secondImage).toBeVisible();
		await expect(image).toBeHidden();
		await expect(gallery.getByRole('status')).toHaveText('2 / 2');
		await expect(gallery.getByRole('link', { name: 'Zed 第二张截图 的图片来源', exact: true })).toHaveAttribute('href', 'https://example.com/zed-alt');
		expect(await gallery.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
		await secondImage.press('ArrowLeft');
		await expect(image).toBeVisible();
		await image.press('Enter');
		const imagePreview = page.getByRole('dialog', { name: '预览 Zed 截图', exact: true });
		await expect(imagePreview).toBeVisible();
		const popup = page.locator('.ash-image-preview-popup');
		const pagination = popup.getByRole('group', { name: '选择图片', exact: true });
		const firstDot = pagination.getByRole('button', { name: '显示第 1 张图片：Zed 截图', exact: true });
		const secondDot = pagination.getByRole('button', { name: '显示第 2 张图片：Zed 第二张截图', exact: true });
		const popupNext = popup.getByRole('button', { name: '下一张图片', exact: true });
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await expect(firstDot).toHaveAttribute('aria-current', 'true');
		await expect(popup.getByRole('img', { name: 'Zed 截图', exact: true })).toHaveJSProperty('naturalWidth', 1);
		const appIcon = '.ash-image-preview-app-icon-slot > *';
		if (process.platform === 'darwin' || process.platform === 'win32') await expect(popup.locator(appIcon)).toBeVisible();
		const retained = await popup.evaluateHandle((frame, appIcon) => {
			const viewport = frame.querySelector('.ash-image-viewer')!;
			const icon = frame.querySelector(appIcon);
			const animationStarted = new Promise<boolean>(resolve => {
				const observer = new MutationObserver(() => {
					observer.disconnect();
					resolve(viewport.getAnimations({ subtree: true }).some(animation => {
						const effect = animation.effect;
						if (animation.playState !== 'running' || !(effect instanceof KeyframeEffect)) return false;
						const offset = effect.getKeyframes()[0]?.transform;
						return typeof offset === 'string' && new DOMMatrixReadOnly(offset).m41 > 0;
					}));
				});
				observer.observe(frame, { attributeFilter: ['aria-label'] });
			});
			return { viewport, icon, animationStarted };
		}, appIcon);
		const decodeGate = await page.evaluateHandle(() => {
			const prototype = HTMLImageElement.prototype;
			const decode = prototype.decode;
			let release!: () => void;
			const gate = new Promise<void>(resolve => { release = resolve; });
			prototype.decode = function () {
				if (!this.src.startsWith('blob:')) return decode.call(this);
				prototype.decode = decode;
				return gate.then(() => decode.call(this));
			};
			return { release: () => { prototype.decode = decode; release(); } };
		});
		try {
			await popupNext.click();
			await expect(popup.locator('.ash-image-preview-gallery-message')).toBeVisible();
			await expect(imagePreview.getByRole('img', { name: 'Zed 截图', exact: true })).toBeVisible();
			expect(await retained.evaluate(({ viewport, icon }) => viewport.isConnected && (!icon || icon.isConnected))).toBe(true);
		} finally {
			await decodeGate.evaluate(gate => gate.release());
			await decodeGate.dispose();
		}
		await expect(popup).toHaveAccessibleName('预览 Zed 第二张截图');
		await expect(popup.getByRole('img', { name: 'Zed 第二张截图', exact: true })).toHaveJSProperty('naturalWidth', 2);
		expect(await retained.evaluate(async ({ viewport, icon, animationStarted }) => viewport.isConnected && (!icon || icon.isConnected) && await animationStarted)).toBe(true);
		await retained.dispose();
		await expect(secondDot).toHaveAttribute('aria-current', 'true');
		await firstDot.click();
		await expect(popup.getByRole('img', { name: 'Zed 截图', exact: true })).toHaveJSProperty('naturalWidth', 1);
		await expect(firstDot).toHaveAttribute('aria-current', 'true');
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect.poll(() => secondDot.evaluate(dot => getComputedStyle(dot, '::before').transitionDuration)).toBe('0s');
		await secondDot.press('Enter');
		await expect(secondDot).toHaveAttribute('aria-current', 'true');
		await secondDot.press('ArrowLeft');
		await expect(firstDot).toBeFocused();
		await expect(firstDot).toHaveAttribute('aria-current', 'true');
		await expect(popup.getByRole('img', { name: 'Zed 截图', exact: true })).toHaveJSProperty('naturalWidth', 1);
		const popupViewport = popup.locator('.ash-image-viewer');
		await popupViewport.press('ArrowLeft');
		await expect(popup.getByRole('img', { name: 'Zed 第二张截图', exact: true })).toHaveJSProperty('naturalWidth', 2);
		await expect(popupViewport).toBeFocused();
		expect(await popupViewport.evaluate(viewport => viewport.getAnimations({ subtree: true }).length)).toBe(0);
		await expect(secondDot).toHaveAttribute('aria-current', 'true');
		await expect(pagination.locator('[aria-current]')).toHaveCount(1);
		const markerWidths = await pagination.getByRole('button').evaluateAll(dots => dots.map(dot => parseFloat(getComputedStyle(dot, '::before').inlineSize)));
		expect(markerWidths[1]!).toBeGreaterThan(markerWidths[0]!);
		await page.mouse.move(0, 0);
		await testInfo.attach('chatgpt-gallery-preview', { body: await page.screenshot(), contentType: 'image/png' });
		await page.keyboard.press('Escape');
		await expect(popup).toBeHidden();
		await expect(secondImage).toBeFocused();
		await expect(gallery.getByRole('status')).toHaveText('2 / 2');
		await secondImage.press('ArrowLeft');
		await expect(image).toBeVisible();
		await image.focus();
		await expect(image).toBeFocused();
		await expect(table).toBeVisible();
		const [chatBounds, detailBounds] = await Promise.all([chat.boundingBox(), detailPane.boundingBox()]);
		expect(detailBounds!.x).toBeGreaterThanOrEqual(chatBounds!.x + chatBounds!.width - 1);
		const closeDetails = page.getByRole('button', { name: '关闭详情', exact: true });
		await closeDetails.press('Alt+F1');
		await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/实体详情在对话旁打开/u);
		await page.keyboard.press('Escape');
		await expect(closeDetails).toBeFocused();
		await expect(sourceLink).toBeInViewport({ ratio: 1 });
		await testInfo.attach('chatgpt-entity-details', { body: await page.screenshot(), contentType: 'image/png' });
		await closeDetails.press('Escape');
		await expect(details).toBeHidden();
		await expect(entity).toBeFocused();
		const link = chat.getByRole('link', { name: 'Floem 文档', exact: true });
		await expect(link).toHaveAttribute('href', source.url);
		await link.focus();
		const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
		await page.keyboard.press(`${modifier}+k`);
		await page.keyboard.press(`${modifier}+i`);
		const preview = page.getByRole('tooltip').filter({ hasText: source.snippet });
		await expect(preview).toBeVisible();
		await testInfo.attach('chatgpt-source-preview', { body: await preview.screenshot(), contentType: 'image/png' });
		await page.keyboard.press('Escape');
		await expect(preview).toBeHidden();
		await expect(link).toBeFocused();
		const replySources = chat.locator('.ash-chat-message-actions').getByRole('button', { name: '来源（1）', exact: true });
		await replySources.press('Enter');
		const replySourceCard = page.getByRole('dialog', { name: '来源（1）', exact: true });
		await expect(replySourceCard.getByRole('link', { name: /Floem 文档/u })).toHaveAttribute('href', source.url);
		await page.keyboard.press('Escape');
		await expect(replySourceCard).toBeHidden();
		await expect(replySources).toBeFocused();
		const external = chat.getByRole('link', { name: 'Floem 源码', exact: true });
		await external.focus();
		await page.keyboard.press(`${modifier}+k`);
		await page.keyboard.press(`${modifier}+i`);
		const linkCard = page.getByRole('dialog', { name: '链接预览', exact: true });
		await expect(linkCard.getByRole('link', { name: 'github.com Floem 源码', exact: true })).toHaveAttribute('href', 'https://github.com/lapce/floem');
		await page.keyboard.press('Escape');
		await expect(linkCard).toBeHidden();
		await expect(external).toBeFocused();
		const comparison = chat.getByRole('region', { name: '差异编辑器：原始文件 与 修改后的文件' });
		await expect(comparison.locator('.modified .view-lines')).toContainText('let value = 2;');
		await comparison.scrollIntoViewIfNeeded();
		await expect(comparison).toBeInViewport();
		await testInfo.attach('chatgpt-markdown-diff', { body: await comparison.screenshot(), contentType: 'image/png' });
		await link.press('Alt+F1');
		await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/如果回复中的链接附有来源摘要/u);
		await page.keyboard.press('Escape');
		await expect(link).toBeFocused();
		await table.getByRole('link', { name: 'Floem', exact: true }).click();
		await expect(detailPane).toContainText('Floem 详情首段');
		await page.getByRole('button', { name: 'Second native history', exact: true }).click();
		await expect(detailPane).toBeHidden();
		await expect(chat).toContainText('History two answer');
		await expect.poll(() => (application as ElectronApplication).evaluate(() => globalThis.ashNativeFixture.cancelledEntityDetails)).toBe(1);
		expect(await (application as ElectronApplication).evaluate(() => globalThis.ashNativeFixture.sends)).toBe(0);

		const electron = application as ElectronApplication;
		await page.getByRole('button', { name: 'First native history', exact: true }).click();
		await expect(entity).toBeVisible();
		await electron.evaluate(() => ashNativeFixture.setOffline(true));
		const reopened = await workbench.reopenAgentsWindow(electron, page);
		await expect(reopened.locator('.ash-chat-message-actions').getByRole('button', { name: '来源（1）', exact: true })).toBeVisible();
		await reopened.getByRole('region', { name: 'ChatGPT', exact: true }).getByRole('link', { name: 'GPUI', exact: true }).press('Enter');
		const cachedDetail = reopened.locator('.ash-chat-entity-details');
		await expect(cachedDetail.getByRole('link', { name: 'Zed 文档', exact: true })).toBeVisible();
		await expect(cachedDetail.getByRole('button', { name: '预览 Zed 截图', exact: true })).toBeVisible();
		await cachedDetail.getByRole('button', { name: '下一张图片', exact: true }).click();
		await expect(cachedDetail.getByRole('button', { name: '预览 Zed 第二张截图', exact: true })).toBeVisible();
	});

	test('zooms and pans a sent SVG thumbnail inside Chat without opening Code', { tag: ['@electron-app-server'] }, async ({ application, target, workbench }, testInfo) => {
		await installService(application as ElectronApplication, false, '\n\nScrollable fixture paragraph.'.repeat(40), true);
		const page = await workbench.openAgentsWindow(target.kind);
		await page.locator('[data-item="chatgpt:history-one"] .ash-sessions-list-item').click();
		const chat = page.getByRole('region', { name: 'ChatGPT', exact: true });
		const message = chat.locator('.ash-chat-item-userMessage');
		const thumbnail = message.getByRole('button', { name: '预览 diagram.svg', exact: true });
		await expect(thumbnail).toBeEnabled();
		await expect(message.locator('img')).toHaveCount(1);
		await expect(message.locator('pre')).toHaveText('History question');
		await expect(chat.locator('.ash-chat-media')).toHaveCount(0);
		await thumbnail.scrollIntoViewIfNeeded();
		await thumbnail.press('Enter');
		const preview = page.getByRole('dialog', { name: '预览 diagram.svg' });
		await expect(preview).toHaveClass('ash-image-preview-popup');
		const image = preview.locator('.ash-image-viewer-image');
		await expect(image).toBeVisible();
		await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(80);
		await expect(page.locator('.ash-image-preview')).toHaveCount(0);
		await expect(page.locator('.ash-window-mode-control').getByRole('button', { name: '聊天 / Agents', exact: true })).toHaveAttribute('aria-pressed', 'true');

		const viewport = preview.getByLabel('图片查看区域', { exact: true });
		const zoomMenu = preview.getByRole('button', { name: /^缩放：[\d,]+%$/u });
		const bounds = (await viewport.boundingBox())!;
		const anchor = { x: Math.round(bounds.x + bounds.width * 0.62), y: Math.round(bounds.y + bounds.height / 2) };
		const imageAtAnchor = () => image.evaluate((element: HTMLImageElement, point) => {
			const bounds = element.getBoundingClientRect();
			return { x: (point.x - bounds.left) / bounds.width, y: (point.y - bounds.top) / bounds.height, width: element.offsetWidth };
		}, anchor);
		const fitted = await imageAtAnchor();
		await page.mouse.move(anchor.x, anchor.y);
		await page.mouse.wheel(0, -60);
		await expect.poll(async () => (await imageAtAnchor()).width).toBeGreaterThan(fitted.width);
		const wheeled = await imageAtAnchor();
		expect(wheeled.x).toBeCloseTo(fitted.x, 2);
		expect(wheeled.y).toBeCloseTo(fitted.y, 2);

		// Chromium delivers trackpad pinches as wheel events with ctrlKey set.
		await viewport.dispatchEvent('wheel', { ctrlKey: true, deltaY: -12, clientX: anchor.x, clientY: anchor.y, bubbles: true, cancelable: true });
		await expect.poll(async () => (await imageAtAnchor()).width).toBeGreaterThan(wheeled.width);
		const pinched = await imageAtAnchor();
		expect(pinched.x).toBeCloseTo(wheeled.x, 2);
		expect(pinched.y).toBeCloseTo(wheeled.y, 2);

		const scroll = () => viewport.evaluate(element => ({ x: element.scrollLeft, y: element.scrollTop }));
		const beforeDrag = await scroll();
		await page.mouse.down();
		await page.mouse.move(anchor.x - 45, anchor.y - 35);
		await page.mouse.up();
		await expect.poll(scroll).toEqual({ x: beforeDrag.x + 45, y: beforeDrag.y + 35 });
		expect((await imageAtAnchor()).width).toBe(pinched.width);
		await viewport.press('Shift+ArrowRight');
		await expect.poll(async () => (await scroll()).x).toBeGreaterThan(beforeDrag.x + 45);
		await viewport.press('Alt+F1');
		await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/双指捏合来缩放.*按住 Shift 并按方向键/u);
		await page.keyboard.press('Escape');
		await expect(viewport).toBeFocused();
		await zoomMenu.click();
		await page.getByRole('menuitemradio', { name: '适应窗口', exact: true }).click();
		await expect.poll(async () => (await imageAtAnchor()).width).toBe(fitted.width);

		await testInfo.attach('sent-svg-preview', { body: await preview.screenshot(), contentType: 'image/png' });
		await page.keyboard.press('Escape');
		await expect(preview).toHaveCount(0);
		await expect(thumbnail).toBeFocused();

		await thumbnail.press('Enter');
		await expect(preview).toBeVisible();
		const transcript = chat.locator('.ash-chat-transcript-viewport > .ash-scrollbar-viewport');
		const outside = (await transcript.boundingBox())!;
		const scrollTop = () => transcript.evaluate(element => element.scrollTop);
		const beforeWheel = await scrollTop();
		await page.mouse.move(outside.x + 8, outside.y + 8);
		await page.mouse.wheel(0, 150);
		await expect.poll(scrollTop).toBeGreaterThan(beforeWheel);
	});

	test('renders file links and keeps Sources beside the reply actions', { tag: ['@electron-app-server'] }, async ({ application, workbench }, testInfo) => {
		const electron = application as ElectronApplication;
		const workbook = { name: '二维磁性材料_合成气氛与温度.xlsx', bytes: [0x50, 0x4b, 0x03, 0x04, 0x00, 0xff] };
		const source = { ref_id: 'turn2search1', url: 'https://example.com/workbook?view=full&utm_source=chatgpt.com#data', title: 'Workbook source', snippet: '' };
		const sourceUrl = 'https://example.com/workbook?view=full#data';
		const libraryUrl = 'https://chatgpt.com/library?file_id=libfile_example&account_id=personal';
		const externalUrl = 'https://example.com/report?view=compact#table';
		const citation = '\uE200genui\uE202{"citation":{"ref":"turn2search1"}}\uE201';
		await installService(electron, false, {
			suffix: `\n\n**完整可筛选表格：**[实验结果.xlsx](sandbox:/mnt/data/report.xlsx) · [在线查看](${libraryUrl}) ${citation}\n\n[报告](https://example.com/report?view=compact&utm_source=chatgpt.com#table)`,
			workbook,
			sources: [source],
			timestamp: 1_793_003_940,
		});
		const page = await workbench.openAgentsWindow('electron');
		await page.locator('[data-item="chatgpt:history-one"] .ash-sessions-list-item').click();
		const fileLink = page.getByRole('link', { name: '实验结果.xlsx', exact: true });
		const webLink = page.getByRole('link', { name: '在线查看', exact: true });
		await expect(webLink).toHaveAttribute('href', libraryUrl);
		const paragraph = fileLink.locator('..');
		await expect(paragraph.locator('strong')).toHaveText('完整可筛选表格：');
		await expect(fileLink.locator('[data-ash-icon-id="xls-green"][aria-hidden="true"]')).toBeVisible();
		for (const link of [fileLink, webLink]) {
			await expect(link).toHaveCSS('text-decoration-line', 'underline');
			await expect(link).toHaveCSS('text-decoration-style', 'dotted');
			await expect(link).toHaveCSS('color', await paragraph.evaluate(element => getComputedStyle(element).color));
		}
		await paragraph.screenshot({ path: testInfo.outputPath('conversation-file-link.png') });
		await fileLink.hover();
		await expect(fileLink).toHaveCSS('text-decoration-style', 'solid');
		await fileLink.focus();
		await page.keyboard.press('Tab');
		await expect(webLink).toBeFocused();
		await expect(webLink).toHaveCSS('outline-style', 'solid');
		await electron.evaluate(({ shell }) => {
			const original = shell.openExternal;
			globalThis.ashLibraryLinkFixture = { opened: [], restore: () => { shell.openExternal = original; } };
			shell.openExternal = async url => { globalThis.ashLibraryLinkFixture.opened.push(url); };
		});
		try {
			const opened = () => electron.evaluate(() => globalThis.ashLibraryLinkFixture.opened);
			const confirmation = page.getByRole('dialog', { name: '打开外部链接', exact: true });
			await webLink.press('Enter');
			await expect.poll(opened).toEqual([libraryUrl]);
			await expect(confirmation).toHaveCount(0);
			const reportLink = page.getByRole('link', { name: '报告', exact: true });
			await expect(reportLink).toHaveAttribute('href', externalUrl);
			await reportLink.click();
			await expect(confirmation).toContainText(externalUrl);
			await page.keyboard.press('Escape');
			await expect(confirmation).toHaveCount(0);
			expect(await opened()).toEqual([libraryUrl]);
		} finally {
			await electron.evaluate(() => globalThis.ashLibraryLinkFixture.restore());
		}
		const attachment = page.getByRole('link', { name: `下载 ${workbook.name}`, exact: true });
		await expect(attachment.locator('[data-ash-icon-id="xls-green"][aria-hidden="true"]')).toBeVisible();
		await expect(page.getByRole('button', { name: '会话产物', exact: true })).toHaveCount(0);
		await expect(attachment).toHaveCSS('text-decoration-line', 'underline');
		await expect(attachment).toHaveCSS('text-decoration-style', 'dotted');
		const workbookRequests = () => electron.evaluate(() => globalThis.ashNativeFixture.workbookRequests);
		expect(await workbookRequests()).toBe(0);
		await expect(page.locator('.ash-chat-item-agentMessage .ash-chat-media')).toHaveCount(1);
		await attachment.screenshot({ path: testInfo.outputPath('conversation-workbook-attachment.png') });
		const attachmentHeight = (await attachment.boundingBox())!.height;
		await attachment.focus();
		await expect(attachment).toHaveCSS('outline-style', 'solid');
		const downloadPath = testInfo.outputPath(workbook.name);
		await electron.evaluate(({ BrowserWindow }, { url, path, name }) => {
			const owner = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === url);
			if (!owner) throw new Error('Download window is missing');
			owner.webContents.session.once('will-download', (_event, item) => {
				if (item.getFilename() === name) item.setSavePath(path);
				else item.cancel();
			});
		}, { url: page.url(), path: downloadPath, name: workbook.name });
		await page.keyboard.press('Enter');
		await expect.poll(() => readFile(downloadPath).catch(() => undefined)).toEqual(Buffer.from(workbook.bytes));
		expect(await workbookRequests()).toBe(1);
		await expect(attachment).toBeFocused();
		expect((await attachment.boundingBox())!.height).toBe(attachmentHeight);

		const actions = page.locator('.ash-chat-item-agentMessage > .ash-chat-message-actions');
		const sources = actions.getByRole('button', { name: '来源（1）', exact: true });
		const toolbar = actions.getByRole('toolbar');
		const time = actions.locator('time');
		await expect(sources).toBeVisible();
		await expect(time).toBeVisible();
		const [sourceBounds, toolbarBounds, timeBounds] = await Promise.all([sources.boundingBox(), toolbar.boundingBox(), time.boundingBox()]);
		expect(sourceBounds!.x).toBeGreaterThanOrEqual(toolbarBounds!.x + toolbarBounds!.width);
		expect(timeBounds!.x).toBeGreaterThanOrEqual(sourceBounds!.x + sourceBounds!.width);
		expect(Math.abs(sourceBounds!.y + sourceBounds!.height / 2 - toolbarBounds!.y - toolbarBounds!.height / 2)).toBeLessThanOrEqual(1);
		await testInfo.attach('response-actions-with-sources', { body: await actions.screenshot(), contentType: 'image/png' });
		await sources.press('Enter');
		const sourceCard = page.getByRole('dialog', { name: '来源（1）', exact: true });
		await expect(sourceCard.getByRole('link', { name: /Workbook source/u })).toHaveAttribute('href', sourceUrl);
		await page.keyboard.press('Escape');
		await expect(sourceCard).toBeHidden();
		await expect(sources).toBeFocused();
		const inlineSources = paragraph.getByRole('button', { name: '1 个来源', exact: true });
		await inlineSources.press('Enter');
		const inlineCard = page.getByRole('dialog', { name: '1 个来源', exact: true });
		await expect(inlineCard.getByRole('link', { name: /Workbook source/u })).toHaveAttribute('href', sourceUrl);
		await page.keyboard.press('Escape');
		await expect(inlineSources).toBeFocused();
		await expect(paragraph.locator('.ash-chat-markdown-media')).toHaveCount(0);
	});

	test('renders downloadable reply file icons with keyboard access', { tag: ['@electron-app-server'] }, async ({ application, workbench }, testInfo) => {
		const electron = application as ElectronApplication;
		const files = [
			{ name: 'report.docx', icon: 'docx-blue', bytes: [60] },
			{ name: 'table.xlsx', icon: 'xls-green', bytes: [61] },
			{ name: 'table.csv', icon: 'csv-green', bytes: [62] },
			{ name: 'report.pdf', icon: 'pdf-red', bytes: [63] },
			{ name: 'notes.TXT', icon: 'file-text', bytes: [65] },
			{ name: 'sources.tar.gz', icon: 'archive', bytes: [66] },
			{ name: 'analysis.py', icon: 'file-code', bytes: [67] },
			{ name: 'data.unknown', icon: 'file', bytes: [68] },
		];
		const fileLinks = files.map(({ name }) => `[${name}](sandbox:/mnt/data/${name})`).join(' · ');
		await installService(electron, false, { suffix: `\n\n${fileLinks}`, files });
		const page = await workbench.openAgentsWindow('electron');
		await page.locator('[data-item="chatgpt:history-one"] .ash-sessions-list-item').click();
		const downloads = files.map(({ name }) => [name, testInfo.outputPath(name)] as const);
		await electron.evaluate(({ BrowserWindow }, { url, downloads }) => {
			const owner = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === url);
			if (!owner) throw new Error('Download window is missing');
			const paths = new Map(downloads);
			owner.webContents.session.on('will-download', (_event, item) => {
				const path = paths.get(item.getFilename());
				if (path) item.setSavePath(path);
				else item.cancel();
			});
		}, { url: page.url(), downloads });
		for (const file of files) {
			const link = page.getByRole('link', { name: file.name, exact: true });
			await expect(link.locator(`[data-ash-icon-id="${file.icon}"][aria-hidden="true"]`)).toBeVisible();
			await link.focus();
			await expect(link).toBeFocused();
			await page.keyboard.press('Enter');
			await expect.poll(() => readFile(testInfo.outputPath(file.name)).catch(() => undefined)).toEqual(Buffer.from(file.bytes));
		}
	});

	test('renders the shared code card for Ash and ChatGPT replies', { tag: ['@electron-app-server'] }, async ({ application: browser, target, workbench, testWorkspace }, testInfo) => {
		const application = browser as ElectronApplication;
		const lines = ['const label: string = "Ash code card";', 'const count = 42;'];
		const fence = '\n\n```ts\n' + lines.join('\n') + '\n```';
		const codeMatch = { url: 'https://github.com/example/repo/blob/main/example.ts', license: 'MIT', snippet: lines.join('\n') };
		await installService(application, false, fence);
		await application.evaluate(({ clipboard }) => { clipboard.writeText = async () => { }; });
		await using catalog = createAshModelServer([], 'Here is a TypeScript example.' + fence, codeMatch);
		await configureAshModel(catalog, application, workbench, testWorkspace.directory);
		const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
		try {
			const { client } = connection;
			const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'shared-code-card', title: 'Ash code card', kind: 'chat',
				executionTarget: null, agent: { type: 'default' },
			});
			const { sessionId } = session;
			const { threadId } = session.threads[0]!;
			const readThread = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId })).thread;
			await client.request(APP_SERVER_METHODS['session/request'], {
				commandId: 'shared-code-card-turn', sessionId, request: {
					type: 'startTurn', threadId, expectedSequence: (await readThread()).sequence,
					model: ashFixtureModel, approvalMode: 'manual',
					input: [{ type: 'text', text: 'Show a TypeScript example' }],
				},
			});
			await expect.poll(async () => (await readThread()).turns[0]?.status).toBe('completed');
			const answer = (await readThread()).turns[0]?.items.find(item => item.type === 'agentMessage');
			expect(answer?.citations).toEqual([{ type: 'code', ...codeMatch }]);
			const page = await workbench.openAgentsWindow(target.kind);
			for (const [source, selector] of [
				['ChatGPT', 'chatgpt:history-one'],
				['Ash', `ash:${sessionId}`],
			] as const) {
				await page.locator(`[data-item="${selector}"] .ash-sessions-list-item`).click();
				const card = page.locator('.ash-chat-code-block-card:visible');
				await expect(card.locator('.ash-chat-code-block-language')).toHaveText('TypeScript');
				const reply = page.locator('.ash-chat-item-agentMessage:visible').filter({ has: card });
				const toolbars = [
					page.locator('.ash-chat-item-userMessage:visible').getByRole('toolbar', { name: '消息操作', exact: true }),
					reply.getByRole('toolbar', { name: '回复操作', exact: true }),
					card.locator('.ash-chat-code-block-toolbar').getByRole('toolbar'),
				];
				for (const toolbar of toolbars) {
					const buttons = toolbar.getByRole('button');
					await expect(buttons.first()).toBeVisible();
					for (const button of await buttons.all()) {
						await expect(button).toHaveCSS('width', '24px');
						await expect(button).toHaveCSS('height', '24px');
						await expect(button).toHaveCSS('border-radius', '6px');
						await expect(button.locator('.ash-icon').first()).toHaveCSS('font-size', '18px');
					}
				}
				const editorLines = card.locator('.stanza-editor-line-text');
				await expect(editorLines).toHaveText(lines);
				await expect.poll(() => editorLines.first().locator('.stanza-editor-token').evaluateAll(tokens => {
					const keyword = tokens.find(token => token.textContent === 'const');
					const string = tokens.find(token => token.textContent?.includes('Ash code card'));
					return !!keyword && !!string && getComputedStyle(keyword).color !== getComputedStyle(string).color;
				})).toBe(true);
				await testInfo.attach(`${source}-code-card`, { body: await card.screenshot(), contentType: 'image/png' });
				const copyCode = card.getByRole('button', { name: '复制', exact: true });
				const copyMessage = reply.getByRole('button', { name: '复制消息', exact: true });
				await expect(async () => {
					await card.hover();
					await copyMessage.hover();
					await expect(page.getByRole('tooltip')).toHaveText('复制', { timeout: 1500 });
				}).toPass({ timeout: 8000 });
				for (const copy of [copyMessage, copyCode]) {
					await copy.press('Enter');
					const check = copy.locator('[data-ash-icon-id="check"]');
					await expect(check).toBeVisible();
					expect(await check.evaluate(icon => {
						const styles = getComputedStyle(icon);
						const expected = icon.ownerDocument.createElement('span');
						expected.style.color = styles.getPropertyValue('--ash-success-foreground');
						return styles.color === expected.style.color;
					})).toBe(true);
					await expect(copy).toBeFocused();
				}
				await testInfo.attach(`${source}-copied-code`, { body: await card.screenshot(), contentType: 'image/png' });
				await expect(toolbars[2].getByRole('button')).toHaveCount(1);
				const paragraph = reply.locator('.ash-chat-markdown-part p').first();
				const position = await paragraph.evaluate(element => {
					const range = element.ownerDocument.createRange();
					range.selectNodeContents(element);
					const selection = element.ownerDocument.getSelection()!;
					selection.removeAllRanges();
					selection.addRange(range);
					const text = range.getClientRects()[0];
					const box = element.getBoundingClientRect();
					return { x: text.left - box.left + text.width / 2, y: text.top - box.top + text.height / 2 };
				});
				const menu = await new Menus(page).inspect(application, () => paragraph.click({ button: 'right', position }));
				expect(menu.map(item => item.label)).toEqual(['复制', '添加到对话']);
				await paragraph.evaluate(element => element.ownerDocument.getSelection()?.removeAllRanges());
				const codeMatches = reply.locator('.ash-chat-code-citations');
				if (source === 'Ash') {
					const summary = codeMatches.locator('summary');
					await expect(summary).toHaveText('匹配代码（1）');
					await summary.press('Enter');
					await expect(codeMatches.getByText('许可证：MIT', { exact: true })).toBeVisible();
					await expect(codeMatches.getByRole('link')).toHaveAttribute('href', codeMatch.url);
					await expect(codeMatches.locator('pre code')).toHaveText(codeMatch.snippet);
				} else {
					await expect(codeMatches).toHaveCount(0);
				}
			}
		} finally { await connection.close(); }
	});

	test('edits a native Ash Chat message in a new Thread and reopens the original draft', { tag: ['@electron-app-server'] }, async ({ application: browser, target, workbench, testWorkspace }) => {
		const application = browser as ElectronApplication;
		await installService(application);
		const modelRequests: string[] = [];
		await using catalog = createAshModelServer(modelRequests);
		await configureAshModel(catalog, application, workbench, testWorkspace.directory);
		const { client, close } = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
		try {
			const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'native-edit-session', title: 'Native message editing', kind: 'chat',
				executionTarget: null, agent: { type: 'default' },
			});
			const { sessionId } = session;
			const { threadId } = session.threads[0];
			const read = async (id = threadId) => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId: id })).thread;
			for (const [index, text] of ['Original prompt', 'Original follow-up'].entries()) {
				await client.request(APP_SERVER_METHODS['session/request'], {
					commandId: `native-edit-seed-${index}`, sessionId, request: {
						type: 'startTurn', threadId, expectedSequence: (await read()).sequence,
						model: ashFixtureModel, approvalMode: 'manual',
						input: [{ type: 'text', text }],
					},
				});
				await expect.poll(async () => (await read()).turns.at(-1)?.status).toBe('completed');
			}
			const page = await workbench.openAgentsWindow(target.kind);
			const row = page.locator(`[data-item="ash:${sessionId}"] .ash-sessions-list-item`);
			await row.press('Enter');
			const chat = page.locator('.ash-native-chat-widget .ash-chat');
			await expect(chat).toHaveAttribute('data-thread-id', threadId);
			await expect(chat).toContainText('Original follow-up');
			const composer = new Editor(chat);
			await composer.waitForEditorFocus();
			await composer.waitForTypeInEditor('Keep the original draft');
			const prompt = chat.locator('.ash-chat-item-userMessage').filter({ hasText: 'Original prompt' });
			await prompt.getByRole('button', { name: '编辑消息', exact: true }).press('Enter');
			const edit = chat.getByRole('textbox', { name: '编辑请求', exact: true });
			await edit.fill('/init revised as literal Chat text');
			await edit.press('Control+Enter');
			await expect(chat).not.toHaveAttribute('data-thread-id', threadId);
			await expect(chat).toContainText('/init revised as literal Chat text');
			await expect(chat).not.toContainText('Original follow-up');
			const rewrittenId = (await chat.getAttribute('data-thread-id'))!;
			await expect.poll(async () => (await read(rewrittenId)).turns.map(turn => turn.status)).toEqual(['completed']);
			expect((await read(rewrittenId)).turns[0].instructions?.id).not.toBe('instructions/init');
			expect((await read()).turns).toHaveLength(2);
			expect(modelRequests).toEqual([ashFixtureModel.model, ashFixtureModel.model, ashFixtureModel.model]);
			expect(await application.evaluate(() => globalThis.ashNativeFixture.sends)).toBe(0);
			await row.press('Enter');
			await expect(chat).toHaveAttribute('data-thread-id', threadId);
			await expect(chat).toContainText('Original follow-up');
			await composer.waitForEditorContents(text => text === 'Keep the original draft');
			await row.press('Shift+F10');
			await page.getByRole('menuitem', { name: '对话版本', exact: true }).press('ArrowRight');
			await page.getByText('版本 1', { exact: true }).click();
			await expect(chat).toHaveAttribute('data-thread-id', rewrittenId);
			await expect(chat).toContainText('/init revised as literal Chat text');
		} finally { await close(); }
	});

	test('queues an Ash Chat follow-up with Enter and edits it without Code send options', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }) => {
		const electron = application as ElectronApplication;
		await installService(electron);
		const { promise: firstReply, resolve: finishFirstReply } = Promise.withResolvers<void>();
		const modelRequests: string[] = [];
		await using catalog = createAshModelServer(modelRequests, '', undefined, firstReply);
		await configureAshModel(catalog, electron, workbench, testWorkspace.directory);
		const { client, close } = await connectProfile(electron, undefined, testWorkspace.directory, workbench.page);
		try {
			const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'native-reply-queue', title: 'Native reply queue', kind: 'chat', executionTarget: null, agent: { type: 'default' },
			});
			const { sessionId } = session;
			const { threadId } = session.threads[0];
			const read = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId })).thread;
			const queued = async () => (await client.request(APP_SERVER_METHODS['queue/list'], { sessionId, threadId })).messages[0];
			const page = await workbench.openAgentsWindow(target.kind);
			await page.locator(`[data-item="ash:${sessionId}"] .ash-sessions-list-item`).press('Enter');
			const chat = page.locator('.ash-native-chat-widget .ash-chat');
			await expect(chat).toHaveAttribute('data-thread-id', threadId);
			await client.request(APP_SERVER_METHODS['session/request'], {
				commandId: 'native-reply-queue-active', sessionId, request: {
					type: 'startTurn', threadId, expectedSequence: (await read()).sequence, model: ashFixtureModel,
					approvalMode: 'manual', input: [{ type: 'text', text: 'First Chat message' }],
				},
			});
			await expect.poll(() => modelRequests.length).toBe(1);
			const composer = new Editor(chat);
			await composer.waitForTypeInEditor('Queued Chat follow-up');
			const sendOptions = page.getByRole('button', { name: '更多发送选项', exact: true });
			await expect(sendOptions).toHaveCount(0);
			await composer.input.press('Enter');
			await expect.poll(async () => (await queued())?.status).toBe('pending');
			expect((await read()).turns.map(turn => turn.status)).toEqual(['running']);
			const row = chat.locator('.ash-chat-item-queuedMessage').filter({ hasText: 'Queued Chat follow-up' });
			await expect(row.getByRole('button', { name: '立即发送排队消息', exact: true })).toHaveCount(0);
			await expect(row.getByRole('button', { name: '移除排队消息', exact: true })).toBeVisible();
			await row.getByRole('button', { name: '编辑排队消息', exact: true }).press('Enter');
			const edit = page.getByRole('textbox', { name: '编辑队列消息', exact: true });
			await expect(edit).toHaveAccessibleDescription(/按 Ctrl 或 Command\+Enter 保存，按 Escape 取消/);
			await expect(sendOptions).toHaveCount(0);
			await edit.fill('Edited Chat follow-up');
			await edit.press('Control+Enter');
			await expect(chat.locator('.ash-chat-item-queuedMessage')).toContainText('Edited Chat follow-up');
			finishFirstReply();
			await expect.poll(async () => (await read()).turns.map(turn => turn.status)).toEqual(['completed', 'completed']);
			await expect(chat).toContainText('Edited Chat follow-up');
		} finally {
			finishFirstReply();
			await close();
		}
	});

	test('continues the selected version of a workspace-bound native Chat in Code', { tag: ['@electron-app-server'] }, async ({ application: browser, target, workbench, testWorkspace }) => {
		const application = browser as ElectronApplication;
		await installService(application);
		const modelRequests: string[] = [];
		await using catalog = createAshModelServer(modelRequests);
		await configureAshModel(catalog, application, workbench, testWorkspace.directory);
		const { client, close } = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
		try {
			const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'continue-native-chat-in-code', title: 'Native Chat handoff', kind: 'chat',
				executionTarget: null, agent: { type: 'default' },
			});
			const { sessionId } = session;
			const { threadId } = session.threads[0];
			const readConversation = () => client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId });
			const readThread = async () => (await readConversation()).thread;
			await client.request(APP_SERVER_METHODS['session/request'], {
				commandId: 'first-native-chat-turn', sessionId, request: {
					type: 'startTurn', threadId, expectedSequence: (await readThread()).sequence, model: ashFixtureModel,
					approvalMode: 'manual', input: [
						{ type: 'text', text: 'Original Chat message' },
						{ type: 'context', name: 'ash.creation.docs', content: 'Write Markdown.' },
					],
				},
			});
			await expect.poll(async () => (await readThread()).turns[0]?.status).toBe('completed');
			const page = await workbench.openAgentsWindow(target.kind);
			const row = page.locator(`[data-item="ash:${sessionId}"] .ash-sessions-list-item`);
			await row.press('Enter');
			const chat = page.locator('.ash-native-chat-widget .ash-chat');
			await expect(chat).toHaveAttribute('data-thread-id', threadId);
			const titlebar = page.locator('.ash-sessions-titlebar-widget');
			const share = titlebar.getByRole('toolbar', { name: '对话操作', exact: true }).getByRole('button', { name: '分享', exact: true });
			const openInNewWindow = page.getByRole('menuitem', { name: '在新窗口中打开', exact: true });
			const recap = page.getByRole('menuitem', { name: '显示对话回顾', exact: true });
			await expect(share).toBeVisible();
			await titlebar.getByRole('button', { name: /^聊天操作/u }).press('Enter');
			await expect(page.getByRole('menuitem', { name: '重命名', exact: true })).toBeVisible();
			await expect(openInNewWindow).toHaveCount(0);
			await page.keyboard.press('Escape');
			await expect(chat.locator('.ash-chat-file-buttons').getByRole('button', { name: 'Answer from Ash', exact: true })).toBeVisible();
			await expect(chat.getByRole('button', { name: '会话产物', exact: true })).toHaveCount(0);
			await chat.getByRole('button', { name: '添加上下文', exact: true }).press('Enter');
			await page.getByRole('menuitem', { name: '搜索附件', exact: true }).press('Enter');
			const attachments = page.getByRole('dialog', { name: '搜索附件', exact: true });
			await expect(attachments.getByRole('option', { name: '添加附件', exact: true })).toBeVisible();
			for (const source of ['工具…', '指令…', '拉取请求…', '终端…']) {
				await expect(attachments.getByRole('option', { name: source, exact: true })).toHaveCount(0);
			}
			await page.keyboard.press('Escape');
			const workspace = chat.locator('.ash-session-workspace-status');
			await expect(workspace).toBeHidden();
			await expect(chat.getByRole('button', { name: '使用工作区', exact: true })).toHaveCount(0);
			const continueInCode = page.getByRole('menuitem', { name: '在 Code 中继续', exact: true });
			const workspaceActions = page.getByRole('menuitem', { name: /^(设置工作区…|更换工作区…|解除工作区)$/ });
			const folder = join(testWorkspace.directory, 'initial-workspace');
			await mkdir(folder);
			await writeFile(join(folder, 'baseline.txt'), 'workspace baseline');
			const canonicalFolder = await realpath(folder);
			const originalDialog = await application.evaluateHandle(({ dialog }) => dialog.showOpenDialog);
			try {
				await application.evaluate(({ dialog }, directory) => {
					dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
				}, folder);
				await row.press('Shift+F10');
				await expect(continueInCode).toHaveCount(0);
				await page.getByRole('menuitem', { name: '设置工作区…', exact: true }).click();
				await page.getByRole('button', { name: '信任并打开', exact: true }).click();
				await expect(workspace).toBeVisible();
				await expect(workspace).toHaveAttribute('title', canonicalFolder);
			} finally {
				await application.evaluate(({ dialog }, original) => { dialog.showOpenDialog = original; }, originalDialog);
				await originalDialog.dispose();
			}
			await row.press('Shift+F10');
			await expect(continueInCode).toBeEnabled();
			await expect(workspaceActions).toHaveCount(0);
			await expect(openInNewWindow).toHaveCount(0);
			await expect(recap).toHaveCount(0);
			await continueInCode.press('Enter');
			const code = page.locator('.ash-sessions-chat-slot.active:visible .ash-chat');
			await expect(code).toHaveAttribute('data-session-id', sessionId);
			await expect(code).toHaveAttribute('data-thread-id', threadId);
			await expect(share).toBeVisible();
			await expect(code).toContainText('Original Chat message');
			await expect(code).toContainText('Answer from Ash');
			await expect(code.locator('.ash-chat-file-buttons').getByRole('button', { name: 'Answer from Ash', exact: true })).toBeVisible();
			await expect(code.getByRole('button', { name: '会话产物', exact: true })).toHaveCount(0);
			await expect(code.locator('.ash-session-workspace-status')).toHaveCount(0);
			const originalDirectory = (await readConversation()).directory!.root;
			const originalFile = join(originalDirectory, 'baseline.txt');
			await writeFile(originalFile, 'at submission');
			const composer = new Editor(code);
			await composer.input.focus();
			await composer.waitForEditorFocus();
			await composer.waitForTypeInEditor('Follow up from Code');
			await composer.input.press('Enter');
			await expect.poll(async () => (await readThread()).turns.map(turn => turn.status)).toEqual(['completed', 'completed']);
			await expect(code).toContainText('Follow up from Code');
			await writeFile(originalFile, 'after submission');
			const saved = (await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId })).session;
			expect(saved?.kind).toBe('chat');
			expect(saved?.executionTarget).toEqual({ type: 'local', root: canonicalFolder });
			expect(saved?.threads.map(thread => thread.threadId)).toEqual([threadId]);
			expect(modelRequests).toEqual([ashFixtureModel.model, ashFixtureModel.model]);
			const titleMenu = page.locator('.ash-sessions-titlebar-menu');
			await titleMenu.press('Enter');
			await expect(page.getByRole('menuitem', { name: '重命名', exact: true })).toBeVisible();
			await expect(openInNewWindow).toBeVisible();
			await expect(continueInCode).toHaveCount(0);
			await expect(workspaceActions).toHaveCount(0);
			await page.keyboard.press('Escape');
			await expect(titleMenu).toBeFocused();
			const editInCode = async (text: string, editedText: string, turnCount: number, expectedFile: string) => {
				const prompt = code.locator('.ash-chat-item-userMessage').filter({ hasText: text });
				await prompt.getByRole('button', { name: '编辑消息', exact: true }).press('Enter');
				const edit = code.getByRole('textbox', { name: '编辑请求', exact: true });
				await edit.fill(editedText);
				await edit.press('Control+Enter');
				await expect(code).not.toHaveAttribute('data-thread-id', threadId);
				await expect(code).toContainText(editedText);
				await expect(code).not.toContainText(text);
				const editedThreadId = (await code.getAttribute('data-thread-id'))!;
				const read = () => client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId: editedThreadId });
				await expect.poll(async () => (await read()).thread.turns.map(turn => turn.status)).toEqual(Array(turnCount).fill('completed'));
				const { directory } = await read();
				expect(directory!.root).not.toBe(originalDirectory);
				expect(await readFile(join(directory!.root, 'baseline.txt'), 'utf8')).toBe(expectedFile);
				expect(await readFile(originalFile, 'utf8')).toBe('after submission');
				return editedThreadId;
			};
			const editedThreadId = await editInCode('Follow up from Code', 'Edited Code follow-up', 2, 'at submission');
			const mode = page.locator('.ash-window-mode-control');
			await mode.getByRole('button', { name: '聊天 / Agents', exact: true }).click();
			await row.press('Enter');
			await expect(chat).toHaveAttribute('data-thread-id', threadId);
			await expect(chat).toContainText('Follow up from Code');
			await expect(workspace).toHaveText(basename(folder));
			await row.press('Shift+F10');
			await page.getByRole('menuitem', { name: '对话版本', exact: true }).press('ArrowRight');
			await page.getByText('版本 1', { exact: true }).click();
			await expect(chat).toHaveAttribute('data-thread-id', editedThreadId);
			await expect(chat).toContainText('Edited Code follow-up');
			await row.press('Shift+F10');
			await continueInCode.press('Enter');
			await expect(code).toHaveAttribute('data-session-id', sessionId);
			await expect(code).toHaveAttribute('data-thread-id', editedThreadId);
			await expect(code).toContainText('Edited Code follow-up');
			await mode.getByRole('button', { name: '聊天 / Agents', exact: true }).click();
			await row.press('Enter');
			await expect(chat).toHaveAttribute('data-thread-id', threadId);
			await row.press('Shift+F10');
			await continueInCode.press('Enter');
			await expect(code).toHaveAttribute('data-thread-id', threadId);
			await editInCode('Original Chat message', 'Edited pre-workspace message', 1, 'workspace baseline');
			await page.locator('[data-action-id="sessions.newSession"] button').click();
			const draft = page.locator('.ash-sessions-chat-slot.active:visible .ash-chat[data-untitled-session-id]');
			await expect(draft.locator('.ash-sessions-workspace-picker')).toBeVisible();
			await expect(draft.locator('.ash-session-workspace-status')).toHaveCount(0);
		} finally { await close(); }
	});

	test('opens and restores an existing native Ash conversation without sending a message', { tag: ['@electron-app-server'] }, async ({ application: browser, target, workbench, testWorkspace }) => {
		const application = browser as ElectronApplication;
		await installService(application);
		await application.evaluate(({ clipboard }) => {
			clipboard.writeText = async text => { Reflect.set(globalThis, 'ashCodeLinkClipboard', text); };
		});
		const copied = () => application.evaluate(() => Reflect.get(globalThis, 'ashCodeLinkClipboard') as string | undefined);
		const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
		try {
			const { client } = connection;
			const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'desktop-session-pre-upgrade-chat', title: 'Existing Ash Chat', kind: 'chat',
				executionTarget: null, agent: { type: 'default' },
			});
			await client.request(APP_SERVER_METHODS['thread/goal/set'], {
				threadId: session.threads[0]!.threadId, objective: 'Saved native Chat goal', status: 'paused',
			});
			const { session: code } = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'existing-code', title: 'Existing Code Session', kind: 'code',
				executionTarget: { type: 'local', root: testWorkspace.directory }, agent: { type: 'default' },
			});
			const page = await workbench.openAgentsWindow(target.kind);
			const row = page.locator(`[data-item="ash:${session.sessionId}"] .ash-sessions-list-item`);
			await expect(row).toHaveText(/Existing Ash Chat/u);
			await client.request(APP_SERVER_METHODS['session/request'], {
				sessionId: session.sessionId, commandId: 'rename-existing-native-chat',
				request: { type: 'renameSession', title: 'Renamed Ash Chat' },
			});
			await expect(row).toHaveText(/Renamed Ash Chat/u);
			await row.press('Enter');
			await expect(row).toHaveAttribute('aria-current', 'page');
			const chat = page.locator('.ash-native-chat-widget .ash-chat');
			await expect(chat).toHaveAttribute('data-session-id', session.sessionId);
			await expect(chat.locator('.ash-chat-goal-banner')).toContainText('Saved native Chat goal');
			const mode = page.locator('.ash-window-mode-control');
			await mode.getByRole('button', { name: '代码', exact: true }).click();
			await expect(chat).toBeHidden();
			const codeRow = page.locator(`[data-item="session:${code.sessionId}"] .ash-sessions-list-item`);
			await expect(codeRow).toBeVisible();
			await codeRow.press('Enter');
			await expect(codeRow).toHaveAttribute('aria-current', 'page');
			const share = page.getByRole('toolbar', { name: '对话操作', exact: true }).getByRole('button', { name: '分享', exact: true });
			await expect(share).toBeVisible();
			await codeRow.press('Shift+F10');
			await page.getByRole('menuitem', { name: '复制', exact: true }).press('ArrowRight');
			await page.getByRole('menuitem', { name: '复制深度链接', exact: true }).press('Enter');
			await expect.poll(copied).toMatch(/^agent-host-session:/u);
			const address = parseOpenSessionLinkUri(URI.parse((await copied())!));
			expect(address).toMatchObject({ sessionId: code.sessionId, threadId: code.threads[0]!.threadId });
			await codeRow.press('Shift+F10');
			await page.getByRole('menuitem', { name: '复制', exact: true }).press('ArrowRight');
			await page.getByRole('menuitem', { name: '复制工作目录', exact: true }).press('Enter');
			const codeHistory = await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: code.sessionId, threadId: code.threads[0]!.threadId });
			await expect.poll(copied).toBe(codeHistory.directory!.root);
			await codeRow.press('Shift+F10');
			await page.getByRole('menuitem', { name: '复制', exact: true }).press('ArrowRight');
			await page.getByRole('menuitem', { name: '复制深度链接', exact: true }).press('Enter');
			await expect.poll(() => copied().then(value => value && parseOpenSessionLinkUri(URI.parse(value)))).toEqual(address);
			await mode.getByRole('button', { name: '聊天 / Agents', exact: true }).click();
			await expect(chat).toHaveAttribute('data-session-id', session.sessionId);
			const restored = await workbench.reopenAgentsWindow(application, page);
			const restoredChat = restored.locator('.ash-native-chat-widget .ash-chat');
			await expect(restoredChat).toHaveAttribute('data-session-id', session.sessionId);
			await expect(restoredChat.locator('.ash-chat-goal-banner')).toContainText('Saved native Chat goal');
			await expect(restored.locator(`[data-item="ash:${session.sessionId}"] .ash-sessions-list-item`)).toHaveAttribute('aria-current', 'page');
		} finally {
			await connection.close();
		}
	});

	test('a restored Ash draft can find and send with a ChatGPT model when its Ash model is hidden', { tag: ['@electron-app-server'] }, async ({ application: browser, target, workbench, testWorkspace }) => {
		const application = browser as ElectronApplication;
		await installService(application);
		const ashRequests: string[] = [];
		await using catalog = createAshModelServer(ashRequests);
		await configureAshModel(catalog, application, workbench, testWorkspace.directory);
		const page = await workbench.openAgentsWindow(target.kind);
		const picker = page.getByRole('dialog', { name: '选择聊天模型', exact: true });
		const webModelButton = page.locator('.ash-chatgpt-widget .ash-chat-input-model-action');
		await expect(webModelButton).toHaveText('Fixture model');
		await webModelButton.press('ArrowDown');
		await picker.getByRole('menuitemradio', { name: ashFixtureModel.model, exact: true }).click();
		const ash = page.locator('.ash-native-chat-widget .ash-chat');
		const ashComposer = new Editor(ash);
		const text = 'Continue this draft with ChatGPT';
		await ashComposer.waitForEditorFocus();
		await ashComposer.waitForTypeInEditor(text);
		const id = await ash.getAttribute('data-untitled-session-id');
		expect(id).toBeTruthy();
		const settings = await readUserSettings(workbench.page);
		await writeUserSettings(workbench.page, JSON.stringify({ ...JSON.parse(settings.content), 'models.hidden': [] }), settings.revision);

		const restored = await workbench.reopenAgentsWindow(application, page);
		const restoredAsh = restored.locator('.ash-native-chat-widget .ash-chat');
		await expect(restoredAsh).toHaveAttribute('data-untitled-session-id', id!);
		await new Editor(restoredAsh).waitForEditorContents(value => value === text);
		await restoredAsh.locator('.ash-chat-input-model-action').press('ArrowDown');
		const restoredPicker = restored.getByRole('dialog', { name: '选择聊天模型', exact: true });
		const webChoice = restoredPicker.getByRole('menuitemradio', { name: 'Fixture model', exact: true });
		await expect(webChoice).toHaveAttribute('aria-checked', 'false');
		await expect(restoredPicker.getByRole('menuitemradio', { name: ashFixtureModel.model, exact: true })).toHaveCount(0);
		await webChoice.press('Enter');
		const web = restored.locator('.ash-chatgpt-widget');
		await expect(web).toBeVisible();
		const webComposer = new Editor(web);
		await webComposer.waitForEditorFocus();
		await webComposer.waitForEditorContents(value => value === text);
		await web.getByRole('button', { name: '发送', exact: true }).click();
		await expect.poll(() => application.evaluate(() => globalThis.ashNativeFixture.sends)).toBe(1);
		await application.evaluate(() => globalThis.ashNativeFixture.advance());
		await application.evaluate(() => globalThis.ashNativeFixture.advance());
		await expect(web).toContainText('First chunk, second chunk, complete');
		expect(ashRequests).toEqual([]);
	});

	test('a retained Chat picker follows Ash model settings', { tag: ['@electron-app-server'] }, async ({ application: browser, target, workbench, testWorkspace }, testInfo) => {
		const application = browser as ElectronApplication;
		await installService(application);
		await using catalog = createAshModelServer([]);
		await configureAshModel(catalog, application, workbench, testWorkspace.directory);
		const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
		try {
			await connection.client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: 'openai', apiKey: 'isolated-effort-fixture-key' });
			await connection.client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: 'anthropic', apiKey: 'isolated-speed-fixture-key' });
		} finally { await connection.close(); }
		const page = await workbench.openAgentsWindow(target.kind);
		const modelButton = page.locator('.ash-chatgpt-widget .ash-chat-input-model-action');
		const picker = page.getByRole('dialog', { name: '选择聊天模型', exact: true });
		const ashChoice = picker.getByRole('menuitemradio', { name: ashFixtureModel.model, exact: true });
		const webChoice = picker.getByRole('menuitemradio', { name: 'Fixture model', exact: true });
		await expect(modelButton).toHaveText('Fixture model');
		await modelButton.press('ArrowDown');
		await expect(ashChoice).toBeVisible();
		const settings = await readUserSettings(workbench.page);
		await writeUserSettings(workbench.page, JSON.stringify({ ...JSON.parse(settings.content), 'models.hidden': [] }), settings.revision);
		await expect(ashChoice).toHaveCount(0);
		await expect(webChoice).toHaveAttribute('aria-checked', 'true');
		await expect(picker.getByRole('combobox')).toHaveCount(0);
		await expect(webChoice).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(modelButton).toBeFocused();

		await new QuickAccess(page).runCommand('workbench.action.chat.manage');
		const modelList = page.locator('.ash-chat-models-catalog');
		await modelList.getByRole('combobox').fill(ashFixtureModel.model);
		const toggle = modelList.getByRole('switch', { name: new RegExp(ashFixtureModel.model, 'u') });
		await expect(toggle).not.toBeChecked();
		await toggle.press('Space');
		await expect(toggle).toBeChecked();
		await expect(toggle).toBeEnabled();
		await page.keyboard.press('Escape');
		await modelButton.press('ArrowDown');
		await expect(ashChoice).toBeVisible();
		await expect(webChoice).toHaveAttribute('aria-checked', 'true');
		await ashChoice.click();
		const ashDraft = page.locator('.ash-native-chat-widget .ash-chat[data-untitled-session-id]');
		const nativeModelButton = ashDraft.locator('.ash-chat-input-model-action');
		await expect(nativeModelButton).toHaveText(ashFixtureModel.model);
		await nativeModelButton.press('ArrowDown');
		await picker.getByRole('menuitemradio', { name: 'Sol 6.1', exact: true }).click();
		await expect(picker.getByRole('slider')).toHaveAttribute('aria-valuetext', '中');
		const fast = picker.getByRole('button', { name: '快速模式', exact: true });
		await expect(fast).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(nativeModelButton).toHaveAccessibleName('Sol 6.1 中');
		await expect(nativeModelButton).toBeFocused();
		await expect(ashDraft.locator('.ash-chat-input-configuration-action')).toBeHidden();
		await ashDraft.locator('.ash-chat-input-part').screenshot({ path: testInfo.outputPath('ash-chat-combined-model-picker.png') });
		await nativeModelButton.press('ArrowDown');
		await picker.getByRole('button', { name: 'Sol 6.1', exact: true }).click();
		await picker.getByRole('menuitemradio', { name: 'Opus 5.5', exact: true }).click();
		await expect(fast).toBeVisible();
		await picker.getByRole('button', { name: 'Opus 5.5', exact: true }).click();
		await picker.getByRole('menuitemradio', { name: 'Sonnet 5.5', exact: true }).click();
		await expect(picker.getByRole('button', { name: 'Sonnet 5.5', exact: true })).toBeVisible();
		await expect(fast).toHaveCount(0);
	});

	test('opens and continues ChatGPT and Ash conversations from the same list', { tag: ['@electron-app-server'] }, async ({ application: browser, target, workbench, testWorkspace }) => {
		const application = browser as ElectronApplication;
		await installService(application);
		await application.evaluate(({ clipboard }) => {
			clipboard.writeText = async text => { Reflect.set(globalThis, 'ashTitleShareClipboard', text); };
		});
		const copied = () => application.evaluate(() => Reflect.get(globalThis, 'ashTitleShareClipboard') as string | undefined);
		const ashRequests: string[] = [];
		await using catalog = createAshModelServer(ashRequests);
		await configureAshModel(catalog, application, workbench, testWorkspace.directory);
		const page = await workbench.openAgentsWindow(target.kind);
		const titlebar = page.locator('.ash-sessions-titlebar-widget');
		const conversationActions = titlebar.getByRole('toolbar', { name: '对话操作', exact: true });
		const share = conversationActions.getByRole('button', { name: '分享', exact: true });
		const titleMenu = titlebar.getByRole('button', { name: /^聊天操作/u });
		const rename = async (title: string): Promise<void> => {
			await titleMenu.press('ArrowDown');
			await page.getByRole('menuitem', { name: '重命名', exact: true }).press('Enter');
			const input = titlebar.getByRole('textbox', { name: '会话名称', exact: true });
			await expect(input).toBeFocused();
			await input.fill(title);
			await input.press('Enter');
			await expect(titleMenu).toHaveAccessibleName(`聊天操作（${title}）`);
			await expect(titleMenu).toBeFocused();
		};
		const sidebar = page.locator('[data-part="sidebar"] .ash-chat-navigation');
		const grid = page.locator('[data-part="sessions"] .ash-sessions-chat-grid');
		const retainedGrid = await grid.elementHandle();
		const editor = grid.locator('.ash-sessions-chat-slot .ash-chatgpt-widget');
		const chatGPTComposer = new Editor(editor);
		const modeControl = page.locator('.ash-window-mode-control');
		const chatMode = modeControl.getByRole('button', { name: '聊天 / Agents', exact: true });
		const codeMode = modeControl.getByRole('button', { name: '代码', exact: true });
		await codeMode.click();
		await expect(codeMode).toHaveAttribute('aria-pressed', 'true');
		await new QuickAccess(page).runCommand('workbench.action.files.newUntitledFile');
		const codeEditor = page.getByRole('textbox', { name: 'Untitled-1', exact: true });
		await expect(codeEditor).toBeVisible();
		const code = page.locator('.ash-sessions-chat-slot.active:visible .ash-chat');
		const codeComposer = new Editor(code);
		await codeComposer.waitForEditorFocus();
		await codeComposer.waitForTypeInEditor('Keep this Code draft');
		await code.locator('.ash-chat-input-model-action').press('ArrowDown');
		const codeAuto = page.getByRole('switch', { name: '自动', exact: true });
		await expect(codeAuto).toBeVisible();
		if (!await codeAuto.isChecked()) await codeAuto.press('Space');
		await expect(codeAuto).toBeChecked();
		await page.keyboard.press('Escape');
		await chatMode.click();
		await expect(chatMode).toHaveAttribute('aria-pressed', 'true');
		const modelButton = editor.locator('.ash-chat-input-model-action');
		const webWelcome = editor.getByRole('heading', { level: 2 });
		await expect(webWelcome).toBeVisible();
		await expect(titlebar).toBeHidden();
		const welcome = await webWelcome.innerText();
		await expect(modelButton).toHaveText('Fixture model');
		await expect(modelButton).toBeEnabled();
		await chatGPTComposer.waitForTypeInEditor('First Ash message');
		await modelButton.press('ArrowDown');
		const picker = page.getByRole('dialog', { name: '选择聊天模型', exact: true });
		await expect(picker.getByRole('menuitemradio', { name: 'Fixture model', exact: true })).toBeVisible();
		await expect(picker.getByText('选择模型新建 Ash 对话…', { exact: true })).toHaveCount(0);
		await picker.getByRole('menuitemradio', { name: ashFixtureModel.model, exact: true }).click();

		const ash = grid.locator('.ash-sessions-chat-slot .ash-native-chat-widget .ash-chat');
		const ashComposer = new Editor(ash);
		await ashComposer.waitForEditorFocus();
		await ashComposer.waitForEditorContents(text => text === 'First Ash message');
		await expect(chatMode).toHaveAttribute('aria-pressed', 'true');
		await expect(sidebar).toBeVisible();
		await expect(ash.locator('.ash-chat-input-model-action')).toHaveText(ashFixtureModel.model);
		await expect(codeEditor).toBeHidden();
		await expect(ash.getByRole('heading', { level: 2 })).toHaveText(welcome);
		const codeTools = ash.locator(':is(.ash-sessions-environment, .ash-chat-input-agent-selector, .ash-chat-input-permission-picker, .ash-chat-input-context-toolbar):visible');
		await expect(codeTools).toHaveCount(0);
		await ash.locator('.ash-chat-input-model-action').press('ArrowDown');
		await expect(picker.locator('.ash-chat-model-slider-widget')).toBeVisible();
		await expect(picker.getByRole('combobox')).toHaveCount(0);
		await expect(picker.getByRole('toolbar')).toHaveCount(0);
		await expect(picker.getByRole('menuitemradio', { name: ashFixtureModel.model, exact: true })).toHaveAttribute('aria-checked', 'true');
		await expect(picker.getByRole('menuitemradio', { name: '自动', exact: true })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await codeMode.click();
		await expect(ash).toBeHidden();
		await expect(code.locator('.ash-chat-input-model-action')).toHaveText('自动');
		await codeComposer.waitForEditorContents(text => text === 'Keep this Code draft');
		await chatMode.click();
		await expect(codeTools).toHaveCount(0);
		await ashComposer.waitForEditorContents(text => text === 'First Ash message');
		await ashComposer.waitForEditorFocus();
		const sentAfter = Date.now();
		await page.keyboard.press('Enter');
		await expect(ash).toContainText('Answer from Ash');
		expect(await grid.evaluate((element, original) => element === original, retainedGrid)).toBe(true);
		await retainedGrid?.dispose();
		const ashRequestTime = ash.locator('.ash-chat-item-userMessage time');
		const ashReplyTime = ash.locator('.ash-chat-item-agentMessage time').first();
		await expect(ashRequestTime).toHaveCount(0);
		await expect(ashReplyTime).toBeVisible();
		const replyDateTime = (await ashReplyTime.getAttribute('datetime'))!;
		expect(Date.parse(replyDateTime)).toBeGreaterThanOrEqual(sentAfter);
		expect(Date.parse(replyDateTime)).toBeLessThanOrEqual(Date.now());
		const setReplyTimestamps = async (window: Page, enabled: boolean): Promise<void> => {
			await window.getByRole('button', { name: '账户', exact: true }).click();
			await window.getByRole('menuitem', { name: '设置', exact: true }).click();
			const appearance = window.getByRole('dialog', { name: '设置', exact: true });
			await appearance.getByRole('button', { name: '外观', exact: true }).click();
			const timestamps = appearance.getByRole('switch', { name: '显示 Agent 回复时间', exact: true });
			await expect(timestamps).toHaveAttribute('aria-checked', String(!enabled));
			await timestamps.press('Space');
			await expect(timestamps).toHaveAttribute('aria-checked', String(enabled));
			await timestamps.press('Escape');
			await expect(appearance).toBeHidden();
		};
		await setReplyTimestamps(page, false);
		await expect(ashReplyTime).toBeHidden();
		await expect(ashRequestTime).toHaveCount(0);
		const ashSessionId = await ash.getAttribute('data-session-id');
		expect(ashSessionId).toBeTruthy();
		const ashRow = sidebar.locator(`[data-item="ash:${ashSessionId}"]`);
		const ashTitle = ashRow.locator('.ash-sessions-list-item');
		await expect(ashTitle).toHaveAttribute('aria-current', 'page');
		await expect(ashRow).toHaveAttribute('data-parent-section', 'recent');
		await rename('Ash title from the title bar');
		await expect(ashTitle).toContainText('Ash title from the title bar');
		await expect(share).toBeVisible();

		let expectedSends = 0;
		const sendChatGPT = async (text: string, whileStreaming?: () => Promise<void>): Promise<void> => {
			await chatGPTComposer.waitForEditorFocus();
			await chatGPTComposer.waitForTypeInEditor(text);
			await editor.getByRole('button', { name: '发送', exact: true }).click();
			await expect.poll(() => application.evaluate(() => globalThis.ashNativeFixture.sends)).toBe(++expectedSends);
			const answer = editor.locator('.ash-chat-item-agentMessage').last();
			await expect(answer).toContainText('First chunk');
			await whileStreaming?.();
			await application.evaluate(() => globalThis.ashNativeFixture.advance());
			await application.evaluate(() => globalThis.ashNativeFixture.advance());
			await expect(answer).toContainText('First chunk, second chunk, complete');
			await expect(editor.getByRole('button', { name: '停止', exact: true })).toBeHidden();
		};

		await page.locator('[data-action-id="sessions.newSession"]').getByRole('button', { name: '新建聊天', exact: true }).click();
		await sendChatGPT('First ChatGPT message');
		const chatGPTRow = sidebar.locator('[data-item="chatgpt:fixture-live"] .ash-sessions-list-item');
		await expect(chatGPTRow).toHaveAttribute('aria-current', 'page');
		await expect(ashTitle).not.toHaveAttribute('aria-current', 'page');
		await rename('ChatGPT title from the title bar');
		await expect(chatGPTRow).toContainText('ChatGPT title from the title bar');
		await titleMenu.press('Enter');
		await page.getByRole('menuitem', { name: '置顶', exact: true }).press('Enter');
		await expect(sidebar.locator('[data-item="chatgpt:fixture-live"]')).toHaveAttribute('data-parent-section', 'pinned');
		await titleMenu.press('Enter');
		await expect(page.getByRole('menuitem', { name: '取消置顶', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await share.press('Enter');
		const shareConfirmation = page.getByRole('dialog');
		await expect(shareConfirmation).toContainText('分享「ChatGPT title from the title bar」？');
		await page.keyboard.press('Escape');
		await expect(shareConfirmation).toBeHidden();
		await expect(share).toBeFocused();
		expect(await application.evaluate(() => ashNativeFixture.shares)).toEqual([]);
		await share.press('Enter');
		await shareConfirmation.getByRole('button', { name: '创建链接', exact: true }).click();
		await expect.poll(copied).toBe('https://chatgpt.com/share/fixture-leaf-1');
		const shareResult = page.getByRole('dialog', { name: '分享链接已创建', exact: true });
		await expect(shareResult.getByText('https://chatgpt.com/share/fixture-leaf-1', { exact: true })).toBeVisible();
		await shareResult.getByRole('button', { name: '关闭', exact: true }).press('Enter');
		expect(await application.evaluate(() => ashNativeFixture.shares)).toEqual([
			{ conversation_id: 'fixture-live', current_node_id: 'leaf-1', is_anonymous: true },
		]);
		await titleMenu.press('Enter');
		await page.getByRole('menuitem', { name: '复制', exact: true }).press('ArrowRight');
		await page.getByRole('menuitem', { name: '复制深度链接', exact: true }).press('Enter');
		await expect.poll(copied).toBe('https://chatgpt.com/c/fixture-live');
		await titleMenu.press('Enter');
		await page.getByRole('menuitem', { name: '复制', exact: true }).press('ArrowRight');
		await page.getByRole('menuitem', { name: '复制为 Markdown', exact: true }).press('Enter');
		await expect.poll(copied).toMatch(/First ChatGPT message[\s\S]*First chunk, second chunk, complete/u);
		await share.focus();
		await expect(share).toBeFocused();
		const titleBounds = (await titlebar.locator('.ash-sessions-titlebar-title').boundingBox())!;
		const shareBounds = (await share.boundingBox())!;
		const bar = page.locator('.ash-sessions-titlebar');
		const toggleBounds = (await bar.getByRole('button', { name: '切换侧面板', exact: true }).boundingBox())!;
		expect(titleBounds.x + titleBounds.width).toBeLessThan(shareBounds.x);
		expect(shareBounds.x + shareBounds.width).toBeLessThanOrEqual(toggleBounds.x);
		await test.info().attach('chat-conversation-title-bar', { body: await bar.screenshot(), contentType: 'image/png' });

		await ashTitle.press('Enter');
		await expect(chatMode).toHaveAttribute('aria-pressed', 'true');
		await expect(ashTitle).toHaveAttribute('aria-current', 'page');
		await expect(chatGPTRow).not.toHaveAttribute('aria-current', 'page');
		await expect(ash).toHaveAttribute('data-session-id', ashSessionId!);
		await expect(ash).toContainText('First Ash message');
		await expect(titleMenu).toHaveAccessibleName('聊天操作（Ash title from the title bar）');
		await ash.locator('.ash-chat-input-model-action').press('ArrowDown');
		await expect(picker.getByRole('menuitemradio', { name: ashFixtureModel.model, exact: true })).toBeVisible();
		await expect(picker.getByRole('menuitemradio', { name: 'Fixture model', exact: true })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await ashComposer.input.focus();
		await ashComposer.waitForEditorFocus();
		await ashComposer.waitForTypeInEditor('/compact Follow up with Ash');
		await page.keyboard.press('Enter');
		await expect(ash).toContainText('/compact Follow up with Ash');
		await expect(ash.locator('.ash-chat-item-agentMessage')).toHaveCount(2);
		await expect.poll(() => ashRequests).toEqual([ashFixtureModel.model, ashFixtureModel.model]);
		expect(await application.evaluate(() => globalThis.ashNativeFixture.sends)).toBe(1);

		await titleMenu.press('Enter');
		await page.getByRole('menuitem', { name: '复制', exact: true }).press('ArrowRight');
		await page.getByRole('menuitem', { name: '复制深度链接', exact: true }).press('Enter');
		await expect.poll(copied).toMatch(/^agent-host-session:/u);
		const link = (await copied())!;
		const originalThreadId = (await ash.getAttribute('data-thread-id'))!;
		expect(parseOpenSessionLinkUri(URI.parse(link))).toMatchObject({ sessionId: ashSessionId, threadId: originalThreadId });
		await titleMenu.press('Enter');
		await page.getByRole('menuitem', { name: '复制', exact: true }).press('ArrowRight');
		await page.getByRole('menuitem', { name: '复制为 Markdown', exact: true }).press('Enter');
		await expect.poll(copied).toMatch(/First Ash message[\s\S]*Answer from Ash[\s\S]*Follow up with Ash/u);

		const ashResponseActions = ash.getByRole('toolbar', { name: '回复操作', exact: true }).first();
		await ashResponseActions.getByRole('button', { name: '复制对话链接', exact: true }).press('Enter');
		await expect.poll(copied).toBe(link);
		await ashResponseActions.getByRole('button', { name: '分叉', exact: true }).press('Enter');
		await expect(ash).not.toHaveAttribute('data-thread-id', originalThreadId);
		await expect(ash).toContainText('First Ash message');
		await expect(ash).not.toContainText('Follow up with Ash');
		await ashTitle.press('Enter');
		await expect(ash).toHaveAttribute('data-thread-id', originalThreadId);
		await expect(ash).toContainText('Follow up with Ash');

		await ashTitle.focus();
		await ashRow.getByRole('button', { name: '置顶聊天', exact: true }).press('Enter');
		await expect(ashRow).toHaveAttribute('data-parent-section', 'pinned');
		await expect(ashTitle).toBeFocused();
		await page.keyboard.press('Alt+F1');
		const help = page.locator('.ash-accessible-view-content');
		await expect(help).toHaveValue(/ChatGPT 和 Ash 对话共用窗口侧栏/u);
		await expect(help).toHaveValue(/Ash 对话的菜单也可以置顶或取消置顶/u);
		await page.keyboard.press('Escape');
		await expect(ashTitle).toBeFocused();
		await titleMenu.press('Enter');
		await page.getByRole('menuitem', { name: '取消置顶', exact: true }).press('Enter');
		await expect(ashRow).toHaveAttribute('data-parent-section', 'recent');
		await titleMenu.press('Enter');
		await page.getByRole('menuitem', { name: '置顶', exact: true }).press('Enter');
		await expect(ashRow).toHaveAttribute('data-parent-section', 'pinned');
		await chatGPTRow.click();
		await expect(chatGPTRow).toHaveAttribute('aria-current', 'page');
		await expect(ashTitle).not.toHaveAttribute('aria-current', 'page');
		await expect(editor).toContainText('First ChatGPT message');
		const chatGPTReplyTime = editor.locator('.ash-chat-item-agentMessage time').first();
		await expect(chatGPTReplyTime).toBeHidden();
		await expect(editor.locator('.ash-chat-item-userMessage time')).toHaveCount(0);
		const chatGPTInput = editor.getByRole('textbox', { name: '询问 ChatGPT', exact: true });
		await chatGPTInput.press('Alt+F2');
		await expect(help).toHaveValue(/First ChatGPT message[\s\S]*First chunk, second chunk, complete/u);
		await page.keyboard.press('Escape');
		await expect(chatGPTInput).toBeFocused();
		await sendChatGPT('Follow up with ChatGPT', async () => {
			await ashTitle.click();
			await expect(ash).toContainText('Follow up with Ash');
			await chatGPTRow.click();
			await expect(editor.getByRole('button', { name: '停止', exact: true })).toBeVisible();
		});
		expect(await application.evaluate(() => globalThis.ashNativeFixture.sends)).toBe(2);
		expect(ashRequests).toEqual([ashFixtureModel.model, ashFixtureModel.model]);
		const responseActions = editor.getByRole('toolbar', { name: '回复操作', exact: true }).first();
		await responseActions.getByRole('button', { name: '更多操作', exact: true }).press('Enter');
		await expect(page.getByRole('menuitem', { name: '在 ChatGPT 中打开对话', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await responseActions.getByRole('button', { name: '分叉', exact: true }).press('Enter');
		await expect(editor).toContainText('Fork history from ChatGPT');
		await expect(editor).not.toContainText('Follow up with ChatGPT');
		expect(await application.evaluate(() => globalThis.ashNativeFixture.sends)).toBe(2);
		await chatGPTRow.click();
		await expect(editor).toContainText('Follow up with ChatGPT');
		await expect(editor).not.toContainText('Fork history from ChatGPT');
		await titleMenu.press('Enter');
		await page.getByRole('menuitem', { name: '删除', exact: true }).press('Enter');
		const deleteConfirmation = page.getByRole('dialog');
		const deleteButton = deleteConfirmation.getByRole('button', { name: '永久删除', exact: true });
		await expect(deleteConfirmation).toContainText('此对话及其历史记录将被永久删除。');
		await expect(deleteConfirmation).toHaveCSS('border-radius', '12px');
		await expect(deleteButton).toHaveClass(/\bash-button-danger\b/u);
		await test.info().attach('chat-delete-confirmation', { body: await page.screenshot(), contentType: 'image/png' });
		await page.keyboard.press('Escape');
		await expect(deleteConfirmation).toHaveCount(0);
		await expect(chatGPTRow).toBeVisible();
		await titleMenu.press('Enter');
		await page.getByRole('menuitem', { name: '删除', exact: true }).press('Enter');
		await deleteButton.click();
		await expect(chatGPTRow).toHaveCount(0);

		await ashTitle.click();
		await codeMode.click();
		await expect(page.locator('[data-item]').getByText('First Ash message', { exact: true })).toHaveCount(0);
		await codeComposer.waitForEditorContents(text => text === 'Keep this Code draft');
		await chatMode.click();
		await expect(ash).toContainText('Follow up with Ash');
		await test.step('Reopen Agents and restore the native Chat conversation', async () => {
			const restored = await workbench.reopenAgentsWindow(application, page);
			const restoredChat = restored.locator('.ash-native-chat-widget .ash-chat');
			await expect(restoredChat).toHaveAttribute('data-session-id', ashSessionId!);
			await expect(restoredChat).toContainText('Follow up with Ash');
			const restoredReplyTime = restoredChat.locator('.ash-chat-item-agentMessage time').first();
			await expect(restoredReplyTime).toBeHidden();
			await setReplyTimestamps(restored, true);
			await expect(restoredReplyTime).toHaveAttribute('datetime', replyDateTime);
			await expect(restoredChat.locator('.ash-chat-item-userMessage time')).toHaveCount(0);
			await expect(restoredChat.locator('.ash-chat-input-model-action')).toHaveText(ashFixtureModel.model);
			await restored.locator('.ash-sessions-titlebar-widget').getByRole('button', { name: /^聊天操作/u }).press('Enter');
			await restored.getByRole('menuitem', { name: '删除', exact: true }).press('Enter');
			const ashDelete = restored.getByRole('dialog').getByRole('button', { name: '永久删除', exact: true });
			await expect(ashDelete).toHaveClass(/\bash-button-danger\b/u);
			await ashDelete.click();
			await expect(restored.locator(`[data-item="ash:${ashSessionId}"]`)).toHaveCount(0);
			const window = await application.browserWindow(restored);
			const closed = restored.waitForEvent('close');
			await window.evaluate(window => window.close());
			await closed;
		});
	});
});

test.describe('Ash project file copies', () => {
	test.use({ electronUserSettings: { 'window.startupWindow': 'ide', 'workbench.locale': 'zh-CN', 'sessions.chatgpt.defaultBackend': 'chatgptweb' } });

	test('new empty ChatGPT project keeps its icon while project details load', { tag: ['@electron-app-server'] }, async ({ application: browser, workbench }) => {
		const application = browser as ElectronApplication;
		await installService(application, false, '', false, true);
		const page = await workbench.openAgentsWindow('electron');
		await expect(page.locator('.ash-chat-navigation').getByRole('button', { name: 'File project fixture' })).toBeVisible();
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: '项目', exact: true }).click();
		await page.getByRole('button', { name: '创建项目', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: '创建项目' });
		await dialog.getByRole('combobox', { name: '项目来源' }).click();
		await dialog.getByRole('option', { name: 'ChatGPT', exact: true }).click();
		await dialog.getByRole('textbox', { name: '你正在做什么？' }).fill('空项目');
		await application.evaluate(() => ashNativeFixture.holdProjectDetails(true));
		try {
			await dialog.getByRole('button', { name: '创建', exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect.poll(() => application.evaluate(() => ashNativeFixture.projectDetailsReads)).toBe(1);
			const project = page.locator('.ash-projects-view').getByRole('button', { name: '空项目', exact: true });
			await project.hover();
			expect(await project.evaluate(button => ({
				expanded: button.getAttribute('aria-expanded'),
				icon: getComputedStyle(button.querySelector('[data-ash-icon-id="projects"]')!).visibility,
			}))).toEqual({ expanded: null, icon: 'visible' });
			await expect(page.getByRole('button', { name: '添加项目资料' })).toHaveCount(0);
		} finally {
			await application.evaluate(() => ashNativeFixture.holdProjectDetails(false));
		}
		await expect(page.getByRole('button', { name: '添加项目资料' })).toBeEnabled();
		await page.clock.setFixedTime(Date.now() + 61_000);
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: '新建聊天', exact: true }).click();
		const chatProject = page.locator('.ash-chat-navigation').getByRole('button', { name: '空项目', exact: true });
		await chatProject.hover();
		await expect(chatProject.locator('[data-ash-icon-id="projects"]')).toHaveCSS('visibility', 'visible');
		await expect(chatProject).not.toHaveAttribute('aria-expanded');
	});

	test('checks ChatGPT project summaries once after restart and skips unchanged details', { tag: ['@electron-app-server'] }, async ({ application: browser, workbench, reloadWorkbench }, testInfo) => {
		const filename = 'project-fixture.pdf';
		const remoteFile = { name: filename, body: '%PDF-1.4' };
		const sidebar = (page: Page) => page.locator('.ash-chat-navigation');
		const project = (page: Page) => sidebar(page).getByRole('button', { name: 'File project fixture', exact: true });
		const file = (page: Page) => sidebar(page).getByRole('button', { name: filename, exact: true });
		await installService(browser as ElectronApplication, false, '', false, true, false, remoteFile);
		const original = await workbench.openAgentsWindow('electron');
		await project(original).press('ArrowRight');
		await expect(file(original)).toBeVisible();
		await expect(project(original)).toHaveAttribute('aria-busy', 'false');

		const restarted = await reloadWorkbench('quit');
		const application = restarted.application as ElectronApplication;
		await installService(application, true, '', false, true, false, remoteFile);
		await application.evaluate(() => ashNativeFixture.holdProjectDetails(true));
		const detailReads = () => application.evaluate(() => ashNativeFixture.projectDetailsReads);
		const page = await restarted.workbench.openAgentsWindow('electron');
		const recent = sidebar(page).getByRole('button', { name: 'First native history', exact: true });
		const more = recent.locator('..').locator('[data-action-id="sessions.list.more"] button');
		try {
			await expect.poll(() => application.evaluate(() => ashNativeFixture.pendingInitializations)).toBe(1);
			await expect(project(page)).toHaveAttribute('aria-expanded', 'true');
			await expect(project(page)).toHaveAttribute('aria-busy', 'false');
			await expect(file(page)).toBeVisible();
			await expect(recent).toBeVisible();
			await expect.poll(() => application.evaluate(() => ashNativeFixture.projectSummaryReads)).toBe(1);
			await expect(sidebar(page).getByRole('tree')).toHaveAttribute('aria-busy', 'false');
			await testInfo.attach('project-restored-from-cache', { body: await sidebar(page).screenshot(), contentType: 'image/png' });
			await file(page).focus();
			const cachedRow = (await file(page).elementHandle())!;
			try {
				await application.evaluate(() => ashNativeFixture.releaseInitialization());
				await expect(more).toBeEnabled();
				await expect(file(page)).toBeFocused();
				expect(await file(page).evaluate((element, cached) => element === cached, cachedRow)).toBe(true);
			} finally {
				await cachedRow.dispose();
			}
			expect(await detailReads()).toBe(0);
			await file(page).press('Shift+F10');
			await expect.poll(detailReads).toBe(1);
		} finally {
			await application.evaluate(() => ashNativeFixture.releaseInitialization());
			await application.evaluate(() => ashNativeFixture.holdProjectDetails(false));
		}
		await expect(page.getByRole('menuitem', { name: '删除', exact: true })).toBeVisible();
		expect(await application.evaluate(() => ashNativeFixture.projectSummaryReads)).toBe(1);
	});

	test('shows project material skeletons and an in-place Add spinner until each file is confirmed', { tag: ['@electron-app-server'] }, async ({ application: browser, workbench }, testInfo) => {
		const application = browser as ElectronApplication;
		await installService(application, false, '', false, true);
		const page = await workbench.openAgentsWindow('electron');
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: '项目', exact: true }).click();
		await page.locator('.ash-projects-view').getByRole('button', { name: 'File project fixture', exact: true }).click();
		const materials = page.getByRole('region', { name: '上下文', exact: true });
		const add = materials.getByRole('button', { name: '添加项目资料', exact: true });
		const placeholders = materials.locator('.ash-projects-material-placeholder');
		const spinner = add.locator('.ash-loading-spinner');
		await expect(materials.getByRole('button', { name: 'project-fixture.txt', exact: true })).toBeVisible();
		const initialAdd = (await add.boundingBox())!;
		await application.evaluate(() => ashNativeFixture.holdUploads(true));
		const select = async (names: readonly string[]) => {
			await add.click();
			const chooser = page.waitForEvent('filechooser');
			await page.getByRole('menuitem', { name: '上传或添加文件', exact: true }).click();
			await expect(spinner).toBeHidden();
			await (await chooser).setFiles(names.map(name => ({ name, mimeType: 'text/plain', buffer: Buffer.from(name) })));
		};
		try {
			await select(['first-upload.txt', 'second-upload.txt']);
			await expect.poll(() => application.evaluate(() => ashNativeFixture.heldUploads)).toBe(1);
			await expect(placeholders).toHaveCount(2);
			await expect(placeholders.first()).toHaveAttribute('aria-hidden', 'true');
			await expect(placeholders.first()).toHaveText('');
			await expect(spinner).toHaveCSS('animation-name', 'ash-loading-spinner-spin');
			await expect(add).toBeDisabled();
			const pendingAdd = (await add.boundingBox())!;
			expect(pendingAdd.width).toBeCloseTo(initialAdd.width);
			expect(pendingAdd.height).toBeCloseTo(initialAdd.height);
			expect(pendingAdd.x).toBeCloseTo(initialAdd.x);
			expect(pendingAdd.y).toBeCloseTo(initialAdd.y);
			const pendingCard = (await placeholders.first().boundingBox())!;
			await testInfo.attach('project-material-upload', { body: await materials.screenshot(), contentType: 'image/png' });
			await page.emulateMedia({ reducedMotion: 'reduce' });
			await expect(spinner).toHaveCSS('animation-name', 'none');
			await expect(spinner).toBeVisible();
			await application.evaluate(() => ashNativeFixture.releaseNextUpload());
			await expect.poll(() => application.evaluate(() => ashNativeFixture.heldUploads)).toBe(2);
			await expect(placeholders).toHaveCount(1);
			const firstCard = materials.locator('.ash-projects-material-card').filter({ hasText: 'first-upload.txt' });
			await expect(firstCard.getByRole('button', { name: 'first-upload.txt', exact: true })).toBeVisible();
			const confirmed = (await firstCard.boundingBox())!;
			expect(confirmed.width).toBeCloseTo(pendingCard.width);
			expect(confirmed.height).toBeCloseTo(pendingCard.height);
			await application.evaluate(() => ashNativeFixture.releaseNextUpload());
			await expect(materials.getByRole('button', { name: 'second-upload.txt', exact: true })).toBeVisible();
			await expect(placeholders).toHaveCount(0);
			await expect(spinner).toBeHidden();
			await expect(add).toBeEnabled();
			await select(['failed-upload.txt']);
			await expect.poll(() => application.evaluate(() => ashNativeFixture.heldUploads)).toBe(3);
			await expect(placeholders).toHaveCount(1);
			await application.evaluate(() => {
				ashNativeFixture.setOffline(true);
				ashNativeFixture.releaseNextUpload();
			});
			await expect(placeholders).toHaveCount(0);
			await expect(spinner).toBeHidden();
			await expect(add).toBeEnabled();
			await expect(materials.getByRole('button', { name: 'failed-upload.txt', exact: true })).toHaveCount(0);
			await expect(page.locator('.ash-projects-feedback > p')).toContainText('503');
		} finally {
			await application.evaluate(() => { ashNativeFixture.setOffline(false); ashNativeFixture.holdUploads(false); });
		}
	});

	test('Projects switches between sidebar files, conversations and details in the same content area', { tag: ['@electron-app-server'] }, async ({ application: browser, workbench, testWorkspace }, testInfo) => {
		const application = browser as ElectronApplication;
		await installService(application, false, '', false, true, false, { name: 'project-fixture.pdf', body: await readFile(testWorkspace.pdfFile, 'utf8') });
		const page = await workbench.openAgentsWindow('electron');
		const projects = page.locator('.ash-sessions-activity-content').getByRole('button', { name: '项目', exact: true });
		const sidebar = page.locator('.ash-projects-view');
		const project = sidebar.getByRole('button', { name: 'File project fixture', exact: true });
		const group = page.locator('.ash-code-page-group');
		const details = group.locator('.ash-projects');
		const pdf = group.locator('.ash-sessions-pdf-preview');
		const titlebar = page.locator('[data-part="titlebar"]');
		const tabs = titlebar.locator('.ash-sessions-titlebar-editor-region');
		const pdfTab = tabs.getByRole('tab', { name: 'project-fixture.pdf', exact: true });
		const file = sidebar.getByRole('button', { name: 'project-fixture.pdf', exact: true });
		const conversation = sidebar.getByRole('button', { name: 'First native history', exact: true });
		const conversationPart = page.locator('[data-part="sessions"]');

		await projects.click();
		await project.click();
		await expect(details).toBeVisible();
		await project.press('Alt+F1');
		await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/在文件或对话上按 Enter 可在项目树右侧打开/u);
		await page.keyboard.press('Escape');
		await expect(project).toBeFocused();
		const { x, width } = (await group.boundingBox())!;
		await file.click();
		await expect(pdfTab).toHaveAttribute('aria-selected', 'true');
		await expect(tabs.getByRole('tab')).toHaveCount(1);
		await expect(group.getByRole('tab', { name: 'project-fixture.pdf', exact: true })).toHaveCount(0);
		await expect(pdf).toBeVisible();
		const controls = group.getByRole('group', { name: 'PDF 操作', exact: true });
		await expect(controls).toBeVisible();
		const titlebarBounds = (await titlebar.boundingBox())!;
		expect((await controls.boundingBox())!.y).toBeCloseTo(titlebarBounds.y + titlebarBounds.height, 0);
		await page.screenshot({ path: testInfo.outputPath('projects-file-titlebar.png') });
		await expect(details).toBeHidden();
		await expect(sidebar).toBeVisible();
		await expect(conversationPart).toBeHidden();
		const opened = (await group.boundingBox())!;
		expect(opened.x).toBeCloseTo(x, 0);
		expect(opened.width).toBeCloseTo(width, 0);

		const textFile = sidebar.getByRole('button', { name: 'other-fixture.txt', exact: true });
		await textFile.press('Enter');
		await expect(tabs.getByRole('tab', { name: 'other-fixture.txt', exact: true })).toHaveAttribute('aria-selected', 'true');
		await expect(tabs.getByRole('tab')).toHaveCount(2);
		await expect(pdf).toBeHidden();
		await pdfTab.click();
		await expect(pdf).toBeVisible();
		await conversation.press('Enter');
		await expect(conversationPart).toContainText('History one answer');
		await expect(projects).toHaveAttribute('aria-current', 'page');
		await expect(sidebar).toBeVisible();
		await expect(project).toHaveAttribute('aria-expanded', 'true');
		await expect(group).toBeHidden();
		await expect(pdfTab).toBeHidden();
		const conversationBounds = (await conversationPart.boundingBox())!;
		expect(conversationBounds.x).toBeCloseTo(x, 0);
		expect(conversationBounds.width).toBeCloseTo(width, 0);
		await file.click();
		await expect(pdf).toBeVisible();
		await expect(conversationPart).toBeHidden();
		await project.press('Enter');
		await expect(details).toBeVisible();
		await project.press('ArrowRight');
		await file.press('Enter');
		await expect(pdf).toBeVisible();
		await pdfTab.locator('..').locator('.ash-tab-close-action button').click();
		await expect(details).toBeVisible();
		await expect(sidebar).toBeVisible();
		await expect(conversationPart).toBeHidden();
		expect(await application.evaluate(() => ashNativeFixture.sends)).toBe(0);
	});

	test('sidebar PDF shows a closeable tab while its project download is pending', { tag: ['@electron-app-server'] }, async ({ application: browser, workbench, testWorkspace }) => {
		const application = browser as ElectronApplication;
		const name = 'project-fixture.pdf';
		await installService(application, false, '', false, true, false, { name, body: await readFile(testWorkspace.pdfFile, 'utf8') });
		const page = await workbench.openAgentsWindow('electron');
		const sidebar = page.locator('.ash-chat-navigation-list');
		await sidebar.getByRole('button', { name: 'File project fixture', exact: true }).press('ArrowRight');
		const row = sidebar.getByRole('button', { name, exact: true });
		const tab = page.getByRole('tab', { name, exact: true });
		const viewer = page.locator('.ash-sessions-pdf-preview:visible');
		await application.evaluate(() => ashNativeFixture.holdProjectFileDownload(true));
		try {
			await row.click();
			await expect.poll(() => application.evaluate(() => ashNativeFixture.projectFileDownloads)).toBe(1);
			await expect(tab).toHaveAttribute('aria-selected', 'true');
			await expect(viewer.getByRole('status')).toHaveText('正在加载 PDF…');
			await expect(viewer.getByRole('status')).toHaveCSS('clip-path', 'none');
			await expect(viewer.locator('.ash-sessions-pdf-stage img')).toHaveCount(0);
			await tab.locator('..').locator('.ash-tab-close-action button').click();
			await expect(tab).toHaveCount(0);
		} finally {
			await application.evaluate(() => ashNativeFixture.holdProjectFileDownload(false));
		}
		await row.press('Enter');
		await expect(tab).toHaveAttribute('aria-selected', 'true');
		await expect(viewer.locator('.ash-sessions-pdf-stage img:visible').first()).toBeVisible();
	});

	test('project PDF opens alone and restores its own conversation when Chat is shown beside it', { tag: ['@electron-app-server'] }, async ({ application: browser, workbench, testWorkspace }, testInfo) => {
		const application = browser as ElectronApplication;
		await installService(application, false, '', false, true, false, { name: 'project-fixture.pdf', body: await readFile(testWorkspace.pdfFile, 'utf8') });
		let page = await workbench.openAgentsWindow('electron');
		let sidebar = page.locator('.ash-chat-navigation-list');
		await sidebar.getByRole('button', { name: 'File project fixture', exact: true }).press('ArrowRight');
		await sidebar.getByRole('button', { name: 'First native history', exact: true }).press('Enter');
		const native = page.locator('.ash-chatgpt-widget:visible');
		const editor = new Editor(native);
		await editor.waitForEditorFocus();
		await editor.waitForTypeInEditor('Keep unrelated unsent text');
		const pdfRow = sidebar.getByRole('button', { name: 'project-fixture.pdf', exact: true });
		await expect(pdfRow.locator('.ash-sessions-list-label')).toHaveText('project-fixture');
		await expect(pdfRow).toHaveAttribute('title', 'project-fixture.pdf');
		const textRow = sidebar.getByRole('button', { name: 'other-fixture.txt', exact: true });
		await expect(textRow.locator('.ash-sessions-list-label')).toHaveText('other-fixture');
		const showChat = async () => {
			await expect(page.locator('[data-part="sessions"]')).toBeHidden();
			await page.getByRole('toolbar', { name: '侧面板', exact: true }).getByRole('button', { name: '还原侧面板大小', exact: true }).click();
		};
		await pdfRow.press('Enter');
		const pdfTab = page.getByRole('tab', { name: 'project-fixture.pdf', exact: true });
		await expect(pdfTab).toBeVisible();
		const reader = page.locator('.ash-sessions-pdf-page:visible');
		await expect(reader).toBeFocused();
		await expect(reader).toHaveCSS('outline-style', 'none');
		await page.screenshot({ path: testInfo.outputPath('pdf-keyboard-focus.png') });
		const rowIcon = pdfRow.locator('..').locator('.ash-icon-pdf-red');
		const tabIcon = pdfTab.locator('.ash-icon-pdf-red');
		await expect(rowIcon).toBeVisible();
		await expect(tabIcon).toBeVisible();
		await expect(rowIcon).toHaveAttribute('aria-hidden', 'true');
		await expect(tabIcon).toHaveAttribute('aria-hidden', 'true');
		await expect(rowIcon).toHaveAttribute('data-ash-icon-character', /./u);
		await expect(tabIcon).toHaveAttribute('data-ash-icon-character', await rowIcon.getAttribute('data-ash-icon-character') ?? '');
		const projectsAction = page.locator('.ash-sessions-activity-content').getByRole('button', { name: '项目', exact: true });
		await projectsAction.press('Alt+F1');
		await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/选择 Chat 侧栏中的项目文件会打开编辑器/u);
		await page.keyboard.press('Escape');
		await expect(projectsAction).toBeFocused();
		await showChat();
		await expect(native).not.toContainText('History one answer');
		await editor.waitForEditorContents(text => text === '');
		await expect.poll(() => application.evaluate(() => ashNativeFixture.sends)).toBe(0);
		await editor.waitForEditorFocus();
		await editor.waitForTypeInEditor('PDF association question');
		await sidebar.getByRole('button', { name: 'First native history', exact: true }).press('Enter');
		await editor.waitForEditorContents(text => text === 'Keep unrelated unsent text');
		await expect(pdfTab).toBeHidden();
		await sidebar.getByRole('button', { name: 'project-fixture.pdf', exact: true }).press('Enter');
		await showChat();
		await editor.waitForEditorContents(text => text === 'PDF association question');
		await native.getByRole('button', { name: '发送', exact: true }).click();
		await expect(native).toContainText('First chunk');
		await application.evaluate(() => { ashNativeFixture.advance(); ashNativeFixture.advance(); });
		await expect(native).toContainText('First chunk, second chunk, complete');
		await sidebar.getByRole('button', { name: 'Second native history', exact: true }).press('Enter');
		await expect(native).toContainText('History two answer');
		await expect(pdfTab).toBeHidden();
		await sidebar.getByRole('button', { name: 'project-fixture.pdf', exact: true }).press('Enter');
		await showChat();
		await expect(native).toContainText('PDF association question');
		await expect(native).not.toContainText('History two answer');
		await page.screenshot({ path: testInfo.outputPath('pdf-associated-conversation.png') });
		page = await workbench.reopenAgentsWindow(application, page);
		sidebar = page.locator('.ash-chat-navigation-list');
		await sidebar.getByRole('button', { name: 'Second native history', exact: true }).press('Enter');
		await sidebar.getByRole('button', { name: 'project-fixture.pdf', exact: true }).press('Enter');
		await showChat();
		await expect(page.locator('.ash-chatgpt-widget:visible')).toContainText('PDF association question');
		await sidebar.getByRole('button', { name: 'other-fixture.txt', exact: true }).press('Enter');
		const textEditor = page.getByRole('tabpanel', { name: 'other-fixture.txt', exact: true });
		await new Editor(textEditor).waitForEditorContents(text => text === 'Second project file');
		await expect(page.locator('[data-part="sessions"]')).toBeHidden();
	});

	test('Chat shares the container toggle and can hide one of multiple tools', { tag: ['@electron-app-server'] }, async ({ application: browser, workbench, testWorkspace }, testInfo) => {
		const application = browser as ElectronApplication;
		await installService(application, false, { suffix: '', streamSuffix: '\n\n[Browser reference](https://example.com/reference)' }, false, true, false, { name: 'project-fixture.pdf', body: await readFile(testWorkspace.pdfFile, 'utf8') });
		const page = await workbench.openAgentsWindow('electron');
		const sidebar = page.locator('.ash-chat-navigation-list');
		await sidebar.getByRole('button', { name: 'File project fixture', exact: true }).press('ArrowRight');
		await sidebar.getByRole('button', { name: 'First native history', exact: true }).press('Enter');
		await sidebar.getByRole('button', { name: 'project-fixture.pdf', exact: true }).press('Enter');
		const conversation = page.locator('[data-part="sessions"]');
		const sidePane = page.getByRole('toolbar', { name: '侧面板', exact: true });
		await expect(conversation).toBeHidden();
		await sidePane.getByRole('button', { name: '还原侧面板大小', exact: true }).click();
		const native = page.locator('.ash-chatgpt-widget:visible');
		const editor = new Editor(native);
		await editor.waitForEditorFocus();
		await editor.waitForTypeInEditor('PDF browser fixture');
		await native.getByRole('button', { name: '发送', exact: true }).click();
		await expect(native).toContainText('First chunk');
		await application.evaluate(() => { ashNativeFixture.advance(); ashNativeFixture.advance(); });
		await expect(native.getByRole('link', { name: 'Browser reference', exact: true })).toBeVisible();
		const openBrowser = () => native.getByRole('link', { name: 'Browser reference', exact: true }).click();
		const fileTab = page.getByRole('tab', { name: 'project-fixture.pdf', exact: true });
		await expect(fileTab).toBeVisible();
		const closePage = page.locator('[data-action-id="sessions.closeEditorPart"] button:visible');
		const hideTool = page.getByRole('button', { name: '隐藏工具区域', exact: true });
		const toggle = page.locator('[data-action-id="workbench.action.agentToggleSidePanel"] button');
		await expect(closePage).toHaveCount(0);
		await expect(hideTool).toHaveCount(0);
		await expect(toggle).toHaveAccessibleName('切换侧面板');
		await expect(page.locator('.ash-window-mode-control').getByRole('button', { name: '聊天 / Agents', exact: true })).toHaveAttribute('aria-pressed', 'true');
		const titlebar = page.locator('[data-part="titlebar"]');
		const pdf = page.locator('.ash-sessions-pdf-preview:visible');
		const pdfGroup = page.locator('.ash-editor-group').filter({ has: pdf });
		const pdfHeader = pdfGroup.locator('.ash-editor-group-header');
		const pdfControls = pdfHeader.locator(':scope > .ash-editor-pane-toolbar-host > .ash-sessions-pdf-controls');
		await sidePane.getByRole('button', { name: '最大化侧面板', exact: true }).click();
		await expect(page.locator('[data-part="sessions"]')).toBeHidden();
		await expect(pdfControls).toHaveAccessibleName('PDF 操作');
		const title = (await titlebar.boundingBox())!;
		const header = (await pdfHeader.boundingBox())!;
		const tools = (await pdfControls.boundingBox())!;
		expect(tools.y).toBeCloseTo(title.y + title.height, 0);
		expect(tools.height).toBeCloseTo(header.height, 0);
		await page.screenshot({ path: testInfo.outputPath('pdf-toolbar-chat-maximized.png') });
		await sidePane.getByRole('button', { name: '还原侧面板大小', exact: true }).click();
		await expect(page.locator('[data-part="sessions"]')).toBeVisible();
		await openBrowser();
		const browserPane = page.locator('.ash-tool-editor-workspace[data-editor-tool="browser"]');
		await expect(browserPane).toBeVisible();
		await page.locator('[role="tab"]:visible').filter({ hasNotText: 'project-fixture.pdf' }).locator('..').locator('.ash-tab-close-action button').click();
		await expect(browserPane).toBeHidden();
		await expect(fileTab).toBeVisible();
		await openBrowser();
		await expect(browserPane).toBeVisible();
		const browserControls = page.locator('[data-editor-tool="browser"] .ash-editor-header-layout:visible');
		await expect(closePage).toHaveCount(0);
		await expect(hideTool).toHaveCount(2);
		const controlsBounds = (await browserControls.boundingBox())!;
		const paneBounds = (await browserPane.boundingBox())!;
		expect(controlsBounds.y).toBeGreaterThanOrEqual(paneBounds.y);
		expect(controlsBounds.y + controlsBounds.height).toBeLessThanOrEqual(paneBounds.y + paneBounds.height);
		await page.screenshot({ path: testInfo.outputPath('chat-tool-controls.png') });
		const titlebarTab = titlebar.getByRole('tab', { name: 'project-fixture.pdf', exact: true });
		await expect(titlebarTab).toBeVisible();
		const tab = await titlebarTab.elementHandle();
		const tabTop = (await titlebarTab.boundingBox())!.y;
		await expect(browserControls.locator('[data-action-id="sessions.toggleSessionPart"]')).toHaveCount(0);
		await sidePane.getByRole('button', { name: '最大化侧面板', exact: true }).click();
		await expect(page.locator('[data-part="sessions"]')).toBeHidden();
		await expect(titlebarTab).toHaveAttribute('aria-selected', 'true');
		expect((await titlebarTab.boundingBox())!.y).toBe(tabTop);
		expect(await titlebarTab.evaluate((element, previous) => element === previous, tab)).toBe(true);
		await page.screenshot({ path: testInfo.outputPath('pdf-maximized-titlebar.png') });
		await sidePane.getByRole('button', { name: '还原侧面板大小', exact: true }).click();
		await expect(page.locator('[data-part="sessions"]')).toBeVisible();
		await expect(titlebarTab).toHaveAttribute('aria-selected', 'true');
		expect((await titlebarTab.boundingBox())!.y).toBe(tabTop);
		expect(await titlebarTab.evaluate((element, previous) => element === previous, tab)).toBe(true);
		await toggle.press('Enter');
		await expect(browserPane).toBeHidden();
		await expect(fileTab).toBeHidden();
		await toggle.press('Enter');
		await expect(browserPane).toBeVisible();
		await expect(fileTab).toBeVisible();
		await browserControls.getByRole('button', { name: '隐藏工具区域', exact: true }).click();
		await expect(browserPane).toBeHidden();
		await expect(fileTab).toBeVisible();
		await expect(hideTool).toHaveCount(0);
		await page.screenshot({ path: testInfo.outputPath('pdf-after-browser-hidden.png') });
		await toggle.click();
		await expect(fileTab).toBeHidden();
		await expect(page.locator('[data-part="sessions"]')).toBeVisible();
		await sidebar.getByRole('button', { name: 'project-fixture.pdf', exact: true }).press('Enter');
		await expect(fileTab).toBeVisible();
		await expect(browserPane).toBeHidden();
	});

	test('saves project files locally and changes their Ash folder while ChatGPT is unavailable', { tag: ['@electron-app-server'] }, async ({ application: browser, workbench }, testInfo) => {
		const application = browser as ElectronApplication;
		await installService(application, false, '', false, true);
		const page = await workbench.openAgentsWindow('electron');
		const profile = await application.evaluate(() => process.env.ASH_HOME!);
		const originalRoot = join(profile, 'Project Files');
		const chosenFolder = testInfo.outputPath('chosen-project-files');
		await mkdir(chosenFolder, { recursive: true });
		const destination = await realpath(chosenFolder);
		const configuredDestination = URI.file(destination).fsPath;
		const saved = async (root: string, name: string): Promise<string | undefined> => {
			const paths = await readdir(root, { recursive: true }).catch(() => []);
			const path = paths.find(path => basename(path) === name);
			return path ? readFile(join(root, path), 'utf8') : undefined;
		};

		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: '项目', exact: true }).click();
		const project = page.locator('.ash-projects-view').getByRole('button', { name: 'File project fixture', exact: true });
		await expect(project).toBeVisible();
		expect(await saved(originalRoot, 'project-fixture.txt')).toBeUndefined();
		await project.click();
		const materials = page.getByRole('region', { name: '上下文', exact: true });
		const file = materials.getByRole('button', { name: 'project-fixture.txt', exact: true });
		await expect(file).toBeVisible();
		await expect.poll(() => saved(originalRoot, 'project-fixture.txt')).toBe('Saved project material fixture');
		await expect.poll(() => saved(originalRoot, 'other-fixture.txt')).toBe('Second project file');

		await page.locator('.ash-projects-breadcrumb').getByRole('button', { name: '项目', exact: true }).click();
		await application.evaluate(() => ashNativeFixture.setOffline(true));
		await new QuickAccess(page).runCommand('workbench.action.openSettings');
		const settings = page.locator('.ash-sessions-settings-dialog');
		const folderSetting = settings.locator('[data-settings-item-id="sessions.projects.localFilesLocation"]');
		await settings.getByRole('navigation').getByRole('button', { name: '桌面应用', exact: true }).click();
		await expect(folderSetting).toContainText(URI.file(originalRoot).fsPath);
		const change = folderSetting.getByRole('button', { name: '更改', exact: true });
		await settings.screenshot({ path: testInfo.outputPath('project-files-settings-zh-CN.png') });
		await expect(change).toHaveClass(/\bash-button-secondary\b/u);
		const originalDialog = await application.evaluateHandle(({ dialog }) => dialog.showOpenDialog);
		try {
			await application.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, destination);
			await change.press('Enter');
			await expect(folderSetting).toContainText(configuredDestination);
		} finally {
			await application.evaluate(({ dialog }, original) => { dialog.showOpenDialog = original; }, originalDialog);
		}
		await expect.poll(async () => JSON.parse((await readUserSettings(page)).content)['sessions.projects.localFilesLocation']).toBe(configuredDestination);
		await page.keyboard.press('Escape');
		await expect(settings).toBeHidden();
		await application.evaluate(() => ashNativeFixture.setOffline(false));
		await project.click();
		await expect.poll(() => saved(destination, 'project-fixture.txt')).toBe('Saved project material fixture');
		await expect.poll(() => saved(destination, 'other-fixture.txt')).toBe('Second project file');

		await application.evaluate(() => ashNativeFixture.setOffline(true));
		await file.press('Enter');
		const editor = page.getByRole('tabpanel', { name: 'project-fixture.txt', exact: true });
		await new Editor(editor).waitForEditorContents(text => text === 'Saved project material fixture');

		const restored = await workbench.reopenAgentsWindow(application, page);
		await restored.locator('.ash-window-mode-control').getByRole('button', { name: '聊天 / Agents', exact: true }).click();
		const showSidebar = restored.getByRole('button', { name: '显示侧边栏', exact: true });
		if (await showSidebar.isVisible()) await showSidebar.click();
		await restored.locator('.ash-sessions-activity-content').getByRole('button', { name: '项目', exact: true }).click({ timeout: 5000 });
		await restored.locator('.ash-projects-view').getByRole('button', { name: 'File project fixture', exact: true }).click();
		await restored.getByRole('region', { name: '上下文', exact: true }).getByRole('button', { name: 'project-fixture.txt', exact: true }).press('Enter');
		const restoredEditor = restored.getByRole('tabpanel', { name: 'project-fixture.txt', exact: true });
		await new Editor(restoredEditor).waitForEditorContents(text => text === 'Saved project material fixture');
	});
});

test.describe('ChatGPT project memory', () => {
	test.use({ electronUserSettings: { 'window.startupWindow': 'ide', 'workbench.locale': 'zh-CN', 'sessions.chatgpt.defaultBackend': 'chatgptweb' } });

	test('keeps the draft and offers every saved version after a project memory conflict', { tag: ['@electron-app-server'] }, async ({ application: browser, workbench }) => {
		const application = browser as ElectronApplication;
		await installService(application, false, '', false, true);
		const page = await workbench.openAgentsWindow('electron');
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: '项目', exact: true }).click();
		const projects = page.locator('.ash-projects');
		await page.locator('.ash-projects-view').getByRole('button', { name: 'File project fixture', exact: true }).click();
		const view = projects.getByRole('button', { name: '查看记忆', exact: true });
		const dialog = page.getByRole('dialog', { name: '项目记忆', exact: true });
		const editor = new Editor(dialog);
		const save = dialog.getByRole('button', { name: '保存', exact: true });
		await view.press('Enter');
		await expect(editor.input).toBeEditable();
		await editor.waitForEditorFocus();
		await editor.waitForTypeInEditor('当前草稿');
		await application.evaluate(() => ashNativeFixture.seedProjectMemory(['较早版本', '另一个窗口保存的版本']));
		await save.press('Enter');
		await expect(dialog.getByRole('alert')).toHaveText('编辑期间，项目记忆已更改。你的草稿仍保留在编辑器中。');
		await editor.waitForEditorContents(text => text === '当前草稿');
		const latest = dialog.getByText('已保存的版本 1 另一个窗口保存的版本', { exact: true });
		const older = dialog.getByText('已保存的版本 2 较早版本', { exact: true });
		await expect(latest).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(older).toBeFocused();
		expect(await application.evaluate(() => ashNativeFixture.projectMemoryBodies)).toHaveLength(2);

		const merged = '当前草稿\n另一个窗口保存的版本\n较早版本';
		await editor.waitForEditorFocus();
		await editor.input.press('ControlOrMeta+a');
		await page.keyboard.insertText(merged);
		await editor.waitForEditorContents(text => text === merged);
		await save.press('Enter');
		await expect(dialog).toBeHidden();
		expect(await application.evaluate(() => ashNativeFixture.projectMemoryBodies)).toEqual([`<!-- ash-project-memory:g-p-files-fixture -->\n${merged}`]);
		await view.press('Enter');
		await editor.waitForEditorContents(text => text === merged);
		await expect(older).toBeHidden();
	});
});

test.describe('ChatGPT project conversation title', () => {
	test.use({ electronUserSettings: { 'window.startupWindow': 'ide', 'workbench.locale': 'zh-CN', 'sessions.chatgpt.defaultBackend': 'chatgptweb' } });

	test('uses the shared session title for a ChatGPT project conversation', { tag: ['@electron-app-server'] }, async ({ application: browser, workbench }, testInfo) => {
		const application = browser as ElectronApplication;
		await installService(application, false, '', false, true);
		await application.evaluate(({ clipboard }) => {
			clipboard.writeText = async text => { Reflect.set(globalThis, 'ashProjectShareClipboard', text); };
		});
		const page = await workbench.openAgentsWindow('electron');
		const sidebar = page.locator('.ash-chat-navigation-list');
		const titleBar = page.locator('.ash-sessions-titlebar');
		const conversation = titleBar.getByRole('button', { name: '聊天操作（First native history）', exact: true });
		const pageTitle = titleBar.locator('.ash-sessions-titlebar-page-content');
		const sessionTitle = titleBar.locator('.ash-sessions-titlebar-widget');
		await sidebar.getByRole('button', { name: 'File project fixture', exact: true }).press('ArrowRight');
		await sidebar.getByRole('button', { name: 'First native history', exact: true }).press('Enter');
		await expect(page.locator('.ash-chatgpt-widget')).toContainText('History one answer');
		await expect(pageTitle).toBeHidden();
		await expect(conversation).toBeVisible();
		await expect(sessionTitle.getByRole('button', { name: '更多会话操作', exact: true })).toHaveCount(0);
		await conversation.getByText('First native history', { exact: true }).click();
		await expect(page.getByRole('menuitem', { name: '重命名', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(conversation).toBeFocused();
		await conversation.getByText('First native history', { exact: true }).dblclick();
		const rename = sessionTitle.getByRole('textbox', { name: '会话名称', exact: true });
		await expect(rename).toBeFocused();
		await rename.press('Escape');
		await expect(conversation).toBeFocused();
		await page.screenshot({ path: testInfo.outputPath('project-conversation-title.png') });
		const browserWindow = await application.browserWindow(page);
		const [width, height] = await browserWindow.evaluate(value => value.getSize());
		await browserWindow.evaluate(value => value.setSize(720, 780));
		await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(720);
		await expect(conversation).toBeInViewport({ ratio: 1 });
		await expect(pageTitle).toBeHidden();
		await page.screenshot({ path: testInfo.outputPath('project-conversation-title-narrow.png') });

		await page.getByRole('textbox', { name: '询问 ChatGPT', exact: true }).press('Alt+F1');
		const help = page.locator('.ash-accessible-view-content');
		await expect(help).toHaveValue(/聚焦回复中的文件链接并按 Enter 可下载文件/u);
		await expect(help).toHaveValue(/选择「重命名」或双击标题可原地编辑/u);
		await expect(help).not.toHaveValue(/会话产物/u);
		await expect(help).not.toHaveValue(/激活窗口标题栏中的项目名称/u);
		await page.keyboard.press('Escape');
		await browserWindow.evaluate((value, size) => value.setSize(...size), [width, height] as const);
		await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeGreaterThan(720);
		const showSidebar = titleBar.getByRole('button', { name: '显示侧边栏', exact: true });
		if (await showSidebar.isVisible()) await showSidebar.click();
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: '项目', exact: true }).click();
		await page.locator('.ash-projects-view').getByRole('button', { name: 'File project fixture', exact: true }).click();
		await expect(pageTitle.getByRole('navigation', { name: '项目导航', exact: true })).toBeVisible();
		await expect(conversation).toBeHidden();
		if (await showSidebar.isVisible()) await showSidebar.click();
		const projectsSidebar = page.locator('.ash-projects-view');
		await projectsSidebar.getByRole('button', { name: 'File project fixture', exact: true }).press('ArrowRight');
		await projectsSidebar.getByRole('button', { name: 'First native history', exact: true }).press('Enter');
		await expect(conversation).toBeVisible();
		await expect(projectsSidebar).toBeVisible();
		await expect(pageTitle).toBeHidden();
		const share = sessionTitle.getByRole('button', { name: '分享', exact: true });
		await share.press('Enter');
		const confirm = page.getByRole('dialog');
		await expect(confirm).toContainText('分享「First native history」？');
		await expect(confirm).toHaveClass(/\bash-dialog-form-confirmation\b/u);
		await expect(confirm).toHaveCSS('width', '440px');
		await expect(confirm).toHaveCSS('border-radius', '12px');
		await expect(confirm).toHaveCSS('padding', '12px');
		await expect(confirm.getByRole('button', { name: '取消', exact: true })).toBeFocused();
		await expect(confirm.locator('.ash-dialog-body > .ash-dialog-actions').getByRole('button', { name: '取消', exact: true })).toHaveCSS('min-inline-size', '0px');
		await testInfo.attach('project-conversation-share', { body: await confirm.screenshot({ path: testInfo.outputPath('project-conversation-share.png') }), contentType: 'image/png' });
		await confirm.getByRole('button', { name: '创建链接', exact: true }).click();
		await expect.poll(() => application.evaluate(() => Reflect.get(globalThis, 'ashProjectShareClipboard'))).toBe('https://chatgpt.com/share/fixture-answer');
		const shareResult = page.getByRole('dialog', { name: '分享链接已创建', exact: true });
		await expect(shareResult.getByText('https://chatgpt.com/share/fixture-answer', { exact: true })).toBeVisible();
		await expect(shareResult).toHaveCSS('width', '440px');
		await expect(shareResult).toHaveCSS('border-radius', '12px');
		await expect(shareResult).toHaveCSS('padding', '12px');
		await testInfo.attach('project-conversation-share-link', { body: await shareResult.screenshot(), contentType: 'image/png' });
		await shareResult.getByRole('button', { name: '关闭', exact: true }).press('Enter');
		expect(await application.evaluate(() => ashNativeFixture.shares)).toEqual([
			{ conversation_id: 'history-one', current_node_id: 'answer', is_anonymous: true },
		]);
	});
});

for (const locale of ['en', 'zh-CN'] as const) {
	test.describe(`ChatGPT initialization lifecycle in ${locale}`, () => {
		test.use({ openWorkspace: false, useDefaultLanguageServer: false, electronUserSettings: { 'window.startupWindow': 'ide', 'workbench.locale': locale, 'sessions.chatgpt.defaultBackend': 'chatgptweb' } });
		test('shows the Chat conversation separator once a conversation exists', { tag: ['@electron-app-server'] }, async ({ application: browser, target, workbench }, testInfo) => {
			const application = browser as ElectronApplication;
			await installService(application);
			const page = await workbench.openAgentsWindow(target.kind);
			const titlebar = page.locator('[data-part="titlebar"]');
			const conversation = page.locator('[data-part="sessions"] .ash-sessions-chat-slot:visible');
			const separatorWidth = () => conversation.evaluate(element => getComputedStyle(element, '::before').borderTopWidth);
			const chat = page.locator('.ash-chatgpt-widget');
			const composer = new Editor(chat);
			const history = page.getByRole('button', { name: 'First native history', exact: true });
			await expect(history).toBeVisible();
			await composer.waitForEditorFocus();
			await expect.poll(separatorWidth).toBe('0px');
			if (locale === 'zh-CN') await page.screenshot({ path: testInfo.outputPath('empty-chat.png') });
			await composer.waitForTypeInEditor('Test the conversation title');
			await expect.poll(separatorWidth).toBe('0px');
			await chat.getByRole('button', { name: locale === 'en' ? 'Send' : '发送', exact: true }).click();
			await expect(chat.locator('.ash-chat-item-agentMessage').last()).toContainText('First chunk');
			await expect.poll(separatorWidth).toBe('1px');
			await application.evaluate(() => globalThis.ashNativeFixture.advance());
			await expect(chat.locator('.ash-chat-item-agentMessage').last()).toContainText('second chunk');
			await application.evaluate(() => globalThis.ashNativeFixture.advance());
			await expect(chat.locator('.ash-chat-item-agentMessage').last()).toContainText('complete');
			await page.locator('[data-action-id="sessions.newSession"] button').click();
			await expect(chat.locator('.ash-chat-item')).toHaveCount(0);
			await expect.poll(separatorWidth).toBe('0px');
			await history.click();
			await expect(chat).toContainText('History one answer');
			await expect.poll(separatorWidth).toBe('1px');
			await expect.poll(() => titlebar.evaluate(element => getComputedStyle(element, '::before').borderBottomWidth)).toBe('0px');
			if (locale === 'zh-CN') await page.screenshot({ path: testInfo.outputPath('existing-chat.png') });
		});

		test('pasted images stay inside the ChatGPT composer and can be previewed and removed', { tag: ['@electron-app-server'] }, async ({ application: browser, target, workbench }, testInfo) => {
			const application = browser as ElectronApplication;
			await installService(application);
			const page = await workbench.openAgentsWindow(target.kind);
			const history = page.getByRole('button', { name: 'First native history', exact: true });
			await page.emulateMedia({ reducedMotion: 'no-preference' });
			await expect(history).toBeVisible();
			const editor = page.locator('.ash-chatgpt-widget');
			const composer = new Editor(editor);
			await composer.waitForEditorFocus();
			await composer.waitForTypeInEditor('Keep this draft');
			const name = 'clipboard.png';
			const form = editor.locator('.ash-chat-input-container');
			await application.evaluate(() => globalThis.ashNativeFixture.holdUploads(true));
			await composer.input.evaluate((element, name) => {
				const canvas = document.createElement('canvas');
				canvas.width = 96;
				canvas.height = 64;
				canvas.getContext('2d')!.fillRect(0, 0, 96, 64);
				const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), character => character.charCodeAt(0));
				const clipboard = new DataTransfer();
				clipboard.items.add(new File([bytes], name, { type: 'image/png' }));
				element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }));
			}, name);
			const previewLabel = locale === 'en' ? `Preview ${name}` : `预览 ${name}`;
			const thumbnail = form.getByRole('button', { name: previewLabel, exact: true });
			const remove = form.getByRole('button', { name: locale === 'en' ? `Remove ${name}` : `移除 ${name}`, exact: true });
			await expect(thumbnail.locator('img')).toBeVisible();
			const pending = form.locator('.ash-chat-staged-file.image.pending');
			await expect(pending).toHaveCount(1);
			await expect(thumbnail.locator('img')).toHaveCSS('opacity', '1');
			await expect(pending.getByText(locale === 'en' ? 'Added to draft. Uploading in background.' : '已添加到草稿，正在后台上传。', { exact: true })).toHaveCSS('clip-path', 'inset(50%)');
			expect(await thumbnail.evaluate(element => getComputedStyle(element, '::after').animationName)).toBe('none');
			const send = form.getByRole('button', { name: locale === 'en' ? 'Send' : '发送', exact: true });
			await expect(send).toBeDisabled();
			await history.hover();
			await expect(remove).toHaveCSS('opacity', '0');
			await expect(remove).toHaveCSS('pointer-events', 'none');
			await testInfo.attach(`chatgpt-pending-image-${locale}`, { body: await form.screenshot(), contentType: 'image/png' });
			await thumbnail.hover();
			await expect(remove).toHaveCSS('opacity', '1');
			await expect(remove.locator('.ash-icon')).toHaveCSS('font-size', '12px');
			const formBounds = (await form.boundingBox())!;
			const thumbnailBounds = (await thumbnail.boundingBox())!;
			const removeBounds = (await remove.boundingBox())!;
			expect(thumbnailBounds.y).toBeGreaterThan(formBounds.y);
			expect(thumbnailBounds.y + thumbnailBounds.height).toBeLessThan(formBounds.y + formBounds.height);
			expect(removeBounds.x).toBeGreaterThan(thumbnailBounds.x + thumbnailBounds.width / 2);
			expect(removeBounds.y).toBeLessThan(thumbnailBounds.y + thumbnailBounds.height / 2);
			expect(removeBounds.width).toBeCloseTo(removeBounds.height);
			await application.evaluate(() => globalThis.ashNativeFixture.holdUploads(false));
			await expect.poll(() => application.evaluate(() => Object.keys(globalThis.ashNativeFixture.uploadedFiles))).toContain(name);
			await expect(pending).toHaveCount(0);
			await expect(send).toBeEnabled();
			await expect(thumbnail.locator('img')).toHaveCSS('opacity', '1');
			expect(await thumbnail.evaluate(element => getComputedStyle(element, '::after').animationName)).toBe('none');
			await thumbnail.click();
			const preview = page.getByRole('dialog', { name: previewLabel, exact: true });
			await expect(preview.getByRole('img', { name, exact: true })).toBeVisible();
			await expect(preview.getByRole('button', { name: locale === 'en' ? /^Zoom: \d+%$/u : /^缩放：\d+%$/u })).toBeEnabled();
			await expect(preview.getByRole('button', { name: locale === 'en' ? 'Save image' : '保存图片', exact: true })).toBeEnabled();
			const annotateLabel = locale === 'en' ? 'Annotate image' : '标注图片';
			await expect(preview.getByRole('button', { name: annotateLabel, exact: true })).toBeEnabled();
			await page.keyboard.press('Escape');
			await expect(preview).toBeHidden();
			await expect(thumbnail).toBeFocused();
			await history.hover();
			await expect(remove).toHaveCSS('opacity', '1');
			await page.keyboard.press('Tab');
			await expect(remove).toBeFocused();
			await expect(remove).toHaveCSS('opacity', '1');
			await composer.waitForEditorFocus();
			await expect(remove).toHaveCSS('opacity', '0');
			await testInfo.attach(`chatgpt-pasted-image-${locale}`, { body: await form.screenshot(), contentType: 'image/png' });
			const reopened = await workbench.reopenAgentsWindow(application, page);
			const restoredForm = reopened.locator('.ash-chatgpt-widget .ash-chat-input-container');
			const restored = new Editor(restoredForm);
			const restoredThumbnail = restoredForm.getByRole('button', { name: previewLabel, exact: true });
			await expect(restoredThumbnail.locator('img')).toBeVisible();
			const heldBefore = await application.evaluate(() => globalThis.ashNativeFixture.heldUploads);
			await application.evaluate(() => globalThis.ashNativeFixture.holdUploads(true));
			await restoredThumbnail.click();
			const restoredPreview = reopened.getByRole('dialog', { name: previewLabel, exact: true });
			await restoredPreview.getByRole('button', { name: annotateLabel, exact: true }).click();
			await drawImageAnnotation(restoredPreview);
			await restoredPreview.getByRole('button', { name: locale === 'en' ? 'Done annotating' : '完成标注', exact: true }).click();
			await expect(restoredPreview).toBeHidden();
			await expect(restored.input).toBeFocused();
			const copy = 'clipboard-annotated.png';
			const annotated = restoredForm.getByRole('button', { name: locale === 'en' ? `Preview ${copy}` : `预览 ${copy}`, exact: true });
			await expect(annotated.locator('img')).toBeVisible();
			await expect(restoredThumbnail).toBeVisible();
			await expect.poll(() => application.evaluate(() => globalThis.ashNativeFixture.heldUploads)).toBe(heldBefore + 1);
			await application.evaluate(() => globalThis.ashNativeFixture.holdUploads(false));
			await expect.poll(() => application.evaluate(() => Object.keys(globalThis.ashNativeFixture.uploadedFiles))).toContain(copy);
			await restoredForm.getByRole('button', { name: locale === 'en' ? `Remove ${name}` : `移除 ${name}`, exact: true }).press('Enter');
			await expect(restoredThumbnail).toHaveCount(0);
			await restoredForm.getByRole('button', { name: locale === 'en' ? `Remove ${copy}` : `移除 ${copy}`, exact: true }).press('Enter');
			await expect(annotated).toHaveCount(0);
			await expect(restored.input).toBeFocused();
			await restored.waitForEditorContents(text => text === 'Keep this draft');
		});

		test('closing and reopening during pending initialization cancels the old window and restores a usable chat', { tag: ['@electron-app-server'] }, async ({ application: browser, target, workbench, driver }, testInfo) => {
			const application = browser as ElectronApplication;
			await installService(application, true);
			let page = await workbench.openAgentsWindow(target.kind);
			for (let reopen = 0; reopen < 3; reopen++) {
				await expect.poll(() => application.evaluate(() => globalThis.ashNativeFixture.pendingInitializations)).toBe(1);
				await expect(page.locator('.ash-chat-navigation-list')).toHaveAttribute('aria-busy', 'true');
				page = await workbench.reopenAgentsWindow(application, page);
				await expect.poll(() => application.evaluate(() => globalThis.ashNativeFixture.cancelledInitializations)).toBe(reopen + 1);
				expect(driver.diagnostics.errors).toEqual([]);
			}
			await expect.poll(() => application.evaluate(() => globalThis.ashNativeFixture.pendingInitializations)).toBe(1);
			await application.evaluate(() => globalThis.ashNativeFixture.releaseInitialization());
			await expect(page.locator('.ash-chat-navigation-list')).toHaveAttribute('aria-busy', 'false');
			await expect(page.getByRole('button', { name: 'First native history', exact: true })).toBeVisible();
			await page.getByRole('button', { name: 'First native history', exact: true }).click();
			const editor = page.locator('.ash-chatgpt-widget');
			await expect(editor).toContainText('History one answer');
			const newButton = page.locator('[data-action-id="sessions.newSession"] button');
			const help = page.locator('.ash-accessible-view-content');
			await newButton.press('Alt+F1');
			await expect(help).toHaveValue(locale === 'en'
				? /New Chat in Chat and New Session in Code open a draft and focus the message input/u
				: /Chat 中的“新建聊天”和 Code 中的“新建会话”会打开草稿，并聚焦消息输入框/u);
			await expect(help).not.toHaveValue(/ChatGPT|Codex/u);
			await page.keyboard.press('Escape');
			await expect(newButton).toBeFocused();
			const input = editor.getByRole('textbox', { name: locale === 'en' ? 'Ask ChatGPT' : '询问 ChatGPT', exact: true });
			await input.press('Alt+F1');
			await expect(help).toHaveValue(locale === 'en' ? /Independent Ash sign-in renews automatically/u : /Ash 独立登录会自动续期/u);
			await expect(help).toHaveValue(locale === 'en' ? /under All and Sessions and match by title or project name/u : /“全部”和“会话”分类中，可按标题或项目名称查找/u);
			await page.keyboard.press('Escape');
			await expect(input).toBeFocused();
			expect(await application.evaluate(() => globalThis.ashNativeFixture.pendingInitializations)).toBe(0);
			expect(driver.diagnostics.errors).toEqual([]);
			await testInfo.attach('chatgpt-after-initialization-close', { body: await page.screenshot(), contentType: 'image/png' });
		});

		test('restores an offline ChatGPT conversation and draft on window reopen, then opens blank New on ordinary startup', { tag: ['@electron-app-server'] }, async ({ application: browser, target, workbench, reloadWorkbench }) => {
			const application = browser as ElectronApplication;
			await installService(application);
			const page = await workbench.openAgentsWindow(target.kind);
			await page.getByRole('button', { name: 'First native history', exact: true }).click();
			await expect(page.locator('.ash-chatgpt-widget')).toContainText('History one answer');
			const composer = new Editor(page.locator('.ash-chatgpt-widget'));
			await composer.waitForEditorFocus();
			await composer.waitForTypeInEditor('Unsent native follow-up');
			const ready = 'draft-ready.txt';
			const pending = 'draft-pending.txt';
			const staged = (page: Page, name: string) => page.locator('.ash-chat-staged-file').filter({ hasText: name });
			const picker = page.locator('.ash-chatgpt-widget input[type=file]');
			await picker.setInputFiles({ name: ready, mimeType: 'text/plain', buffer: Buffer.from('Ready draft bytes') });
			await expect(staged(page, ready)).toContainText(locale === 'en' ? 'Ready' : '就绪');
			await application.evaluate(() => globalThis.ashNativeFixture.holdUploads(true));
			await picker.setInputFiles({ name: pending, mimeType: 'text/plain', buffer: Buffer.from('Pending draft bytes') });
			await expect.poll(() => application.evaluate(() => globalThis.ashNativeFixture.heldUploads)).toBe(1);
			await application.evaluate(() => globalThis.ashNativeFixture.setOffline(true));

			const reopened = await workbench.reopenAgentsWindow(application, page);
			const history = reopened.locator('.ash-chat-navigation');
			const editor = reopened.locator('.ash-chatgpt-widget');
			const notices = reopened.locator('.ash-notification-host .ash-notification-message');
			const historyFailure = notices.filter({ hasText: locale === 'en' ? 'Could not sync ChatGPT history' : '无法同步 ChatGPT 历史' });
			await expect(historyFailure).toHaveCount(1);
			await expect(editor.locator('.ash-chat-input-notification-message')).toBeHidden();
			await expect(history.getByRole('button', { name: 'First native history', exact: true })).toHaveAttribute('aria-current', 'page');
			await expect(history.getByRole('button', { name: 'Second native history', exact: true })).toBeVisible();
			await expect(history.getByRole('button', { name: 'Pinned native history', exact: true })).toBeVisible();
			await expect(editor).toContainText('History one answer');
			const responseActions = editor.getByRole('toolbar', { name: locale === 'en' ? 'Response actions' : '回复操作', exact: true }).first();
			await responseActions.getByRole('button', { name: locale === 'en' ? 'More Actions' : '更多操作', exact: true }).press('Enter');
			const openOriginal = reopened.getByRole('menuitem', { name: locale === 'en' ? 'Open conversation in ChatGPT' : '在 ChatGPT 中打开对话', exact: true });
			await expect(openOriginal).toBeVisible();
			await reopened.keyboard.press('Escape');
			const readAloud = editor.getByRole('button', { name: locale === 'en' ? 'Read aloud' : '朗读', exact: true });
			await expect(readAloud).toHaveCount(0);
			await new Editor(editor).waitForEditorContents(text => text === 'Unsent native follow-up');
			await expect(staged(reopened, ready)).toContainText(locale === 'en' ? 'Ready' : '就绪');
			const retry = staged(reopened, pending).getByRole('button', { name: locale === 'en' ? 'Retry ' + pending : '重试 ' + pending, exact: true });
			await expect(retry).toBeVisible();
			await reopened.evaluate(() => window.dispatchEvent(new Event('offline')));
			const offlineNotice = notices.filter({ hasText: locale === 'en' ? 'ChatGPT is offline' : 'ChatGPT 当前离线' });
			await expect(offlineNotice).toHaveCount(1);
			await expect(historyFailure).toHaveCount(0);
			await application.evaluate(() => {
				globalThis.ashNativeFixture.setOffline(false);
				globalThis.ashNativeFixture.setRecentHistoryRateLimited(true);
				globalThis.ashNativeFixture.holdUploads(false);
			});
			const historyStatus = notices.filter({ hasText: locale === 'en' ? 'ChatGPT is temporarily limiting history requests' : 'ChatGPT 暂时限制了历史请求' });
			const recentRequests = () => application.evaluate(() => globalThis.ashNativeFixture.recentHistoryRequests);
			const beforeReconnect = await recentRequests();
			await reopened.evaluate(() => window.dispatchEvent(new Event('online')));
			await expect(readAloud).toBeVisible();
			await expect(historyStatus).toHaveCount(1);
			await expect(offlineNotice).toHaveCount(0);
			await expect(historyFailure).toHaveCount(0);
			await expect(editor.locator('.ash-chat-input-notification-message')).toBeHidden();
			expect(await recentRequests()).toBe(beforeReconnect + 1);
			await new QuickAccess(reopened).runCommand('sessions.chatgpt.reload');
			await expect(historyStatus).toHaveCount(1);
			expect(await recentRequests()).toBe(beforeReconnect + 1);
			await retry.click();
			await expect(staged(reopened, pending)).toContainText(locale === 'en' ? 'Ready' : '就绪');
			expect(await application.evaluate(() => globalThis.ashNativeFixture.uploadedFiles)).toEqual({ [ready]: 'Ready draft bytes', [pending]: 'Pending draft bytes' });
			await application.evaluate(() => globalThis.ashNativeFixture.setRecentHistoryRateLimited(false));
			// Both the renderer and the main-process history gate enforce the cooldown.
			const cooldownOffset = 65_000;
			await application.evaluate((_electron, offset) => globalThis.ashNativeFixture.setClockOffset(offset), cooldownOffset);
			try {
				await reopened.clock.setFixedTime(new Date(Date.now() + cooldownOffset));
				await reopened.evaluate(() => window.dispatchEvent(new Event('online')));
				await expect(historyStatus).toHaveCount(0);
				await expect.poll(recentRequests).toBe(beforeReconnect + 2);
			} finally {
				await application.evaluate(() => globalThis.ashNativeFixture.setClockOffset(0));
			}

			const restarted = await reloadWorkbench('quit');
			await installService(restarted.application as ElectronApplication);
			const fresh = await restarted.workbench.openAgentsWindow(target.kind);
			const freshEditor = fresh.locator('.ash-chatgpt-widget');
			const freshComposer = new Editor(freshEditor);
			await expect(freshComposer.input).toBeFocused();
			await freshComposer.waitForEditorContents(text => text === '');
			await expect(freshEditor.locator('.ash-chat-item')).toHaveCount(0);
			await expect(freshEditor.locator('.ash-chat-staged-file')).toHaveCount(0);
			await fresh.getByRole('button', { name: 'First native history', exact: true }).click();
			await expect(freshEditor).toContainText('History one answer');
			await freshComposer.waitForEditorContents(text => text === 'Unsent native follow-up');
			await expect(staged(fresh, ready)).toContainText(locale === 'en' ? 'Ready' : '就绪');
			await expect(staged(fresh, pending)).toContainText(locale === 'en' ? 'Ready' : '就绪');
		});
	});

	test.describe(`ChatGPT entry in ${locale}`, () => {
		test.use({ electronWindowMode: 'active', electronUserSettings: { 'sessions.chatgpt.defaultBackend': 'chatgptweb' } });
		test('opens by default, retains the existing login, streams followups and restores history and drafts', { tag: ['@electron-app-server'] }, async ({ application: initialApplication, workbench: initialWorkbench, target, restartWorkbench, testWorkspace }, testInfo) => {
			let application = initialApplication as ElectronApplication; let workbench = initialWorkbench;
			if (locale === 'zh-CN') {
				await workbench.quickaccess.runCommand('workbench.action.configureLocale');
				const picker = workbench.page.getByRole('dialog', { name: 'Select Display Language' });
				await picker.getByRole('combobox').fill('简体中文'); await picker.getByRole('combobox').press('Enter');
				const restarted = await restartWorkbench(); application = restarted.application as ElectronApplication; workbench = restarted.workbench;
			}
			await installService(application);
			const model = ashFixtureModel;
			const ashRequests: string[] = [];
			await using catalog = createAshModelServer(ashRequests);
			await configureAshModel(catalog, application, workbench, testWorkspace.directory);
			const page = await workbench.openAgentsWindow(target.kind); const commands = new QuickAccess(page);
			const newLabel = locale === 'en' ? 'New Chat' : '新建聊天';
			const newChat = page.locator('[data-action-id="sessions.newSession"]').getByRole('button', { name: newLabel, exact: true });
			await expect(page.locator('[data-action-id="sessions.open.chatgpt"]')).toHaveCount(0);
			await expect(newChat).toBeVisible();
			await expect(newChat).toHaveAttribute('aria-current', 'page');
			const editor = page.locator('.ash-chatgpt-widget'); await expect(editor).toBeVisible();
			await expect(page.locator('.ash-chat2-editor, .ash-web-bridge')).toHaveCount(0);
			const input = editor.getByRole('textbox', { name: locale === 'en' ? 'Ask ChatGPT' : '询问 ChatGPT', exact: true });
			const composer = new Editor(editor);
			await expect(input).toBeEditable();
			await composer.waitForEditorContents(text => text.trim() === '');
			await composer.waitForEditorFocus();
			await composer.waitForTypeInEditor('Hello from native UI');
			const cardStyle = (element: HTMLElement) => {
				const style = getComputedStyle(element);
				return { padding: style.padding, radius: style.borderRadius, background: style.backgroundColor, grid: style.gridTemplateAreas, height: style.height };
			};
			const chatGPTCard = editor.locator('.ash-chat-input-container.ash-chat-input-adaptive');
			const chatGPTCardStyle = await chatGPTCard.evaluate(cardStyle);
			const chatGPTCardBounds = await chatGPTCard.boundingBox();
			await editor.locator('.ash-chat-input-model-action').press('ArrowDown');
			const modelMenu = page.getByRole('dialog', { name: locale === 'en' ? 'Choose a chat model' : '选择聊天模型', exact: true });
			await expect(modelMenu.getByRole('menuitemradio', { name: 'Fixture model', exact: true })).toBeVisible();
			await expect(modelMenu.getByText(locale === 'en' ? 'New Ash Chat with Model…' : '选择模型新建 Ash 对话…', { exact: true })).toHaveCount(0);
			await modelMenu.getByRole('menuitemradio', { name: model.model, exact: true }).click();
			const mode = page.locator('.ash-window-mode-control');
			const chatMode = mode.getByRole('button', { name: locale === 'en' ? 'Chat / Agents' : '聊天 / Agents', exact: true });
			const ash = page.locator('.ash-native-chat-widget .ash-chat');
			const ashComposer = new Editor(ash);
			await ashComposer.waitForEditorContents(text => text === 'Hello from native UI');
			const ashCard = ash.locator('.ash-chat-input-container.ash-chat-input-adaptive');
			await expect.poll(() => ashCard.evaluate(cardStyle)).toEqual(chatGPTCardStyle);
			const ashCardBounds = await ashCard.boundingBox();
			for (const dimension of ['width', 'x', 'y'] as const) {
				expect(Math.abs(ashCardBounds![dimension] - chatGPTCardBounds![dimension]), dimension).toBeLessThanOrEqual(2);
			}
			await expect(chatMode).toHaveAttribute('aria-pressed', 'true');
			await expect(ash.locator('.ash-chat-input-model-action')).toHaveText(model.model);
			const ashDraftId = await ash.getAttribute('data-untitled-session-id');
			expect(ashDraftId).toBeTruthy();
			const sidebar = page.locator('.ash-chat-navigation');
			await expect(sidebar.getByRole('button', { name: 'Ash', exact: true })).toHaveCount(0);
			await expect(sidebar.locator('.ash-sessions-list')).toHaveCount(0);
			const codeMode = mode.getByRole('button', { name: locale === 'en' ? 'Code' : '代码', exact: true });
			await codeMode.click();
			await expect(codeMode).toHaveAttribute('aria-pressed', 'true');
			await expect(ash).toBeHidden();
			const codeList = page.locator('.ash-sessions-list[data-mode="code"]');
			await expect(codeList).toBeVisible();
			await expect(codeList.locator(`[data-item="untitled:${ashDraftId}"]`)).toHaveCount(0);
			await chatMode.click();
			await expect(chatMode).toHaveAttribute('aria-pressed', 'true');
			await expect(ash).toHaveAttribute('data-untitled-session-id', ashDraftId!);
			await ashComposer.waitForEditorContents(text => text === 'Hello from native UI');
			await ash.locator('.ash-chat-input-model-action').press('ArrowDown');
			await expect(modelMenu.getByRole('menuitemradio', { name: model.model, exact: true })).toBeVisible();
			await expect(modelMenu.getByRole('menuitemradio', { name: 'Fixture model', exact: true })).toBeVisible();
			await expect(modelMenu.getByText(locale === 'en' ? 'New ChatGPT Chat with Model…' : '选择模型新建 ChatGPT 对话…', { exact: true })).toHaveCount(0);
			await page.keyboard.press('Escape');
			await ashComposer.waitForEditorFocus();
			await page.keyboard.press('Enter');
			await expect(ash).toContainText('Answer from Ash');
			expect(ashRequests).toEqual([model.model]);
			await newChat.click();
			await expect(editor).toBeVisible();
			await composer.waitForEditorContents(text => text === 'Hello from native UI');
			expect(await application.evaluate(() => globalThis.ashNativeFixture.sends)).toBe(0);
			await editor.getByRole('button', { name: locale === 'en' ? 'Send' : '发送', exact: true }).click();
			const answer = editor.locator('.ash-chat-item-agentMessage').last();
			await expect(answer).toContainText('First chunk');
			await expect(editor.getByRole('button', { name: locale === 'en' ? 'Stop' : '停止', exact: true })).toBeVisible();
			await page.locator('[data-action-id="sessions.newSession"]').getByRole('button', { name: locale === 'en' ? 'New Chat' : '新建聊天', exact: true }).click();
			await expect(answer).toContainText('First chunk');
			await expect(editor).toBeVisible();
			expect(await application.evaluate(() => globalThis.ashNativeFixture.sends)).toBe(1);
			await application.evaluate(() => globalThis.ashNativeFixture.advance());
			await expect(answer).toContainText('First chunk, second chunk');
			await application.evaluate(() => globalThis.ashNativeFixture.advance());
			await expect(answer).toContainText('First chunk, second chunk, complete');
			await composer.waitForEditorContents(text => text.trim() === '');
			await expect(editor.getByRole('button', { name: locale === 'en' ? 'Stop' : '停止', exact: true })).toBeHidden();
			await expect(editor.locator('.ash-chat-input-notification-message')).toBeHidden();
			for (const mode of ['complete', 'stop', 'voice-recovery'] as const) {
				if (mode === 'voice-recovery') {
					await page.evaluate(() => {
						// A synthetic microphone keeps this failure-path test independent of hardware.
						const context = new AudioContext();
						const stream = context.createMediaStreamDestination().stream;
						navigator.mediaDevices.getUserMedia = async () => stream.clone();
						window.addEventListener('pagehide', () => { void context.close(); }, { once: true });
					});
					await editor.getByRole('button', { name: locale === 'en' ? 'Voice conversation' : '语音对话', exact: true }).click();
					await expect(page.locator('.ash-notification-message:visible').filter({ hasText: '404' })).toBeVisible();
					await expect(editor.locator('.ash-chat-input-notification-message')).toBeHidden();
					await expect(editor.getByRole('button', { name: locale === 'en' ? 'Stop voice conversation' : '停止语音对话', exact: true })).toHaveCount(0);
				}
				await composer.waitForEditorFocus(); await composer.waitForTypeInEditor(`Follow up after ${mode}`);
				await editor.getByRole('button', { name: locale === 'en' ? 'Send' : '发送', exact: true }).click();
				const count = mode === 'complete' ? 2 : mode === 'stop' ? 3 : 4;
				await expect(editor.locator('.ash-chat-item-agentMessage')).toHaveCount(count);
				await expect(answer).toContainText('First chunk');
				if (mode === 'stop') { await editor.getByRole('button', { name: locale === 'en' ? 'Stop' : '停止', exact: true }).click(); }
				else {
					await application.evaluate(() => globalThis.ashNativeFixture.advance());
					await application.evaluate(() => globalThis.ashNativeFixture.advance());
					await expect(answer).toContainText('First chunk, second chunk, complete');
				}
				await expect(editor.getByRole('button', { name: locale === 'en' ? 'Stop' : '停止', exact: true })).toBeHidden();
				await expect(editor.locator('.ash-chat-input-notification-message')).toBeHidden();
				await composer.waitForEditorContents(text => text.trim() === '');
			}
			const history = page.locator('.ash-chat-navigation');
			await expect(history.getByRole('button', { name: locale === 'en' ? 'New chat' : '新聊天', exact: true })).toHaveCount(0);
			await history.getByRole('button', { name: 'First native history', exact: true }).click();
			await expect(editor).toContainText('History one answer');
			await expect(newChat).toHaveAttribute('aria-current', 'page');
			await composer.waitForEditorFocus(); await composer.waitForTypeInEditor('Draft in first history');
			await history.getByRole('button', { name: 'Second native history', exact: true }).click();
			await expect(editor).toContainText('History two answer');
			await expect(editor).not.toContainText('History one answer');
			await history.getByRole('button', { name: 'First native history', exact: true }).click();
			await expect(editor).toContainText('History one answer');
			await composer.waitForEditorContents(text => text === 'Draft in first history');
			await newChat.click();
			await expect(newChat).toHaveAttribute('aria-current', 'page');
			await expect(editor.locator('.ash-chat-item')).toHaveCount(0);
			await composer.waitForEditorContents(text => text.trim() === '');
			await composer.waitForEditorFocus();
			await expect(editor).toBeVisible();
			await composer.waitForTypeInEditor('Independent new chat draft');
			await history.getByRole('button', { name: 'First native history', exact: true }).click();
			await expect(editor).toContainText('History one answer');
			await composer.waitForEditorContents(text => text === 'Draft in first history');
			await page.locator('[data-action-id="sessions.newSession"]').getByRole('button', { name: locale === 'en' ? 'New Chat' : '新建聊天', exact: true }).click();
			await expect(editor.locator('.ash-chat-item')).toHaveCount(0);
			await composer.waitForEditorContents(text => text === 'Independent new chat draft');
			await history.getByRole('button', { name: 'First native history', exact: true }).click();
			await input.focus(); await page.keyboard.press('Alt+F1');
			await expect(page.locator('.ash-accessible-view-content')).toHaveValue(locale === 'en' ? /Use New at the top of the sidebar to start a chat/u : /使用侧栏顶部的“新建”开始聊天/u);
			await page.keyboard.press('Escape');
			await testInfo.attach(`chatgpt-entry-${locale}`, { body: await page.screenshot(), contentType: 'image/png' });
			const pinned = history.locator('[data-section="pinned"] .ash-sessions-list-section-toggle');
			await pinned.click();
			await expect(pinned).toHaveAttribute('aria-expanded', 'false');
			const retainedHistory = await history.elementHandle();
			const viewport = history.locator('.ash-scrollbar-viewport').first();
			const pages = [
				{ action: 'sessions.open.projects', content: '.ash-projects' },
				{ action: 'sessions.open.artifacts', content: '.ash-artifacts-home' },
				{ action: 'sessions.open.customize', content: '.ash-customize' },
			];
			for (const entry of pages) {
				await viewport.evaluate(element => { element.scrollTop = 96; });
				await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBe(96);
				await page.locator(`[data-action-id="${entry.action}"] .ash-sessions-activity-item`).click();
				await expect(page.locator(entry.content)).toBeVisible();
				await expect(editor).toBeHidden();
				await expect(history).toBeVisible();
				expect(await history.evaluate((element, retained) => element === retained, retainedHistory)).toBe(true);
				await expect(pinned).toHaveAttribute('aria-expanded', 'false');
				await expect(history.getByRole('button', { name: 'First native history', exact: true })).toHaveAttribute('aria-current', 'page');
				await expect(viewport).toHaveJSProperty('scrollTop', 96);
				if (entry.action === 'sessions.open.artifacts') {
					await commands.runCommand('sessions.artifacts.open.design');
					await expect(page.locator('.ash-sessions-design-view')).toBeVisible();
					await expect(history).toBeVisible();
					expect(await history.evaluate((element, retained) => element === retained, retainedHistory)).toBe(true);
				}
				await history.getByRole('button', { name: 'First native history', exact: true }).click();
				await expect(editor).toBeVisible();
				await composer.waitForEditorContents(text => text === 'Draft in first history');
				await composer.waitForEditorFocus();
			}
			await retainedHistory!.dispose();
			await codeMode.click();
			await expect(editor).toBeHidden();
			await commands.open('>sessions.open.chatgpt');
			await expect(commands.items.filter({ has: page.locator('.ash-quick-pick-row-description').getByText('sessions.open.chatgpt', { exact: true }) })).toHaveCount(0);
			await commands.close();
			await chatMode.click();
			await commands.runCommand('sessions.open.chatgpt');
			await expect(editor).toContainText('History one answer');
			await composer.waitForEditorContents(text => text === 'Draft in first history');
			expect(await application.evaluate(() => globalThis.ashNativeFixture.sends)).toBe(4);
			let restored = await workbench.reopenAgentsWindow(application, page);
			await expect(restored.locator('.ash-chatgpt-widget')).toContainText('History one answer');
			await expect(restored.locator('[data-action-id="sessions.open.chatgpt"]')).toHaveCount(0);
			const restoredNewChat = restored.locator('[data-action-id="sessions.newSession"]').getByRole('button', { name: newLabel, exact: true });
			await expect(restoredNewChat).toBeVisible();
			await expect(restoredNewChat).toHaveAttribute('aria-current', 'page');
			for (const entry of pages) {
				await restored.locator(`[data-action-id="${entry.action}"] .ash-sessions-activity-item`).click();
				restored = await workbench.reopenAgentsWindow(application, restored);
				await expect(restored.locator(entry.content)).toBeVisible();
				const restoredHistory = restored.locator('.ash-chat-navigation');
				await expect(restoredHistory).toBeVisible();
				await expect(restoredHistory.locator('[data-section="pinned"] .ash-sessions-list-section-toggle')).toHaveAttribute('aria-expanded', 'false');
				await expect(restoredHistory.getByRole('button', { name: 'First native history', exact: true })).toHaveAttribute('aria-current', 'page');
				await restoredHistory.getByRole('button', { name: 'First native history', exact: true }).click();
				await expect(restored.locator('.ash-chatgpt-widget')).toContainText('History one answer');
				await new Editor(restored.locator('.ash-chatgpt-widget')).waitForEditorFocus();
			}
			expect(await application.evaluate(() => globalThis.ashNativeFixture.sends)).toBe(4);
		});
	});
}
