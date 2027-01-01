import type { ElectronApplication } from '@playwright/test';
import { readCanvasSource, readSavedCanvas } from '../../../automation/canvas.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { byteSource, collectBytes } from '../../../../src/ash/base/common/byteStream.js';
import { AppServerArtifactArchives } from '../../../../src/ash/platform/artifactCatalog/browser/artifactArchiveService.js';
import { artifactBindingKey, artifactSessionBindingKeyPrefix, parseArtifactBindings } from '../../../../src/ash/platform/artifactCatalog/common/artifactBindings.js';
import { StorageScope, StorageTarget } from '../../../../src/ash/platform/storage/common/storage.js';
import { CanvasWorkspaceId } from '../../../../src/ash/sessions/contrib/canvas/common/canvasKinds.js';
import { canvasEdits } from '../../../../src/ash/sessions/contrib/canvas/common/commands/canvasEdits.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasShape } from '../../../../src/ash/sessions/contrib/canvas/common/model/canvasDocument.js';
import { readStorageEntries, seedStorageOnNextLoad } from '../../../automation/storage.js';
import { expect, test } from '../../../automation/test.js';
import { Workbench } from '../../../automation/workbench.js';
import { chooseFixtureModel } from './chatModelPicker.js';
import { Editor } from '../../../automation/editor.js';
import { connectProfile } from './sessionProfileFixture.js';

test.use({ electronUserSettings: { 'window.reuseAgentWindow': false }, electronWindowMode: 'hidden' });

const model = { provider: 'custom-canvas-background', model: 'canvas-background-model' };

const noRenderers = { windows: 0, contents: [], rendererPids: [] };

function rendererState(application: ElectronApplication) {
	return application.evaluate(({ app, BrowserWindow, webContents }) => ({
		windows: BrowserWindow.getAllWindows().length,
		contents: webContents.getAllWebContents().map(w => w.getType()),
		rendererPids: app.getAppMetrics().filter(metric => metric.type === 'Tab').map(metric => metric.pid),
	}));
}

async function closeWindows(application: ElectronApplication): Promise<void> {
	await application.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.close(); });
	await expect.poll(() => rendererState(application), { timeout: 30_000 }).toEqual(noRenderers);
}

async function configure(client: Awaited<ReturnType<typeof connectProfile>>['client'], port: number): Promise<void> {
	const config = await client.request(APP_SERVER_METHODS['config/read'], {});
	await client.request(APP_SERVER_METHODS['provider/configure'], {
		commandId: randomUUID(), expectedRevision: config.revision,
		config: {
			connection: model.provider, provider: model.provider, baseUrl: `http://127.0.0.1:${port}/v1`,
			custom: { name: 'Canvas background fixture', protocol: 'chatCompletions', order: 0, contextWindow: 272_000 },
			modelContext: { [model.model]: { contextWindow: 272_000 } },
		},
	});
	await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: model.provider, apiKey: 'isolated-canvas-test' });
}

interface TestCall {
	readonly id: string;
	readonly name: string;
	readonly args: object;
}

interface ModelRequest {
	stream?: boolean;
	tools?: { function?: { name: string; }; }[];
	messages: Array<{ role: string; tool_call_id?: string; content: string; }>;
}

const revisionOf = (response?: string) => response?.match(/"revision"\s*:\s*"([a-f0-9]{64})"/u)?.[1];

function modelServer(next: (body: ModelRequest) => Promise<TestCall | undefined>) {
	return createServer(async (request, response) => {
		if (request.method === 'GET') {
			response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: model.model }] }));
			return;
		}
		const chunks: Buffer[] = [];
		for await (const part of request) chunks.push(Buffer.from(part));
		const body = JSON.parse(Buffer.concat(chunks).toString()) as ModelRequest;
		const content = 'Move the canvas layer';
		if (!body.stream) {
			response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'canvas', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] }));
			return;
		}
		const call = await next(body);
		const delta = call ? { tool_calls: [{ index: 0, id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { content };
		const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'canvas', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
		response.writeHead(200, { 'content-type': 'text/event-stream' }).end(chunk(delta, null) + chunk({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
	});
}

function nextCall(results: ReadonlyMap<string | undefined, string>, revision: string | undefined, saved: string | undefined,
	drawing: { layer: string; system: string; photo: string; asset: string; }, move?: { id: string; x: number; }): TestCall | undefined {
	if (!results.has('read')) return { id: 'read', name: 'read_bound_artifact', args: {} };
	if (!revision) return undefined;
	if (move) {
		if (results.has('move')) return undefined;
		const edits = [{ type: 'update', id: move.id, fields: { x: move.x } }];
		return { id: 'move', name: 'edit_bound_canvas', args: { revision, edits } };
	}
	if (!results.has('assets')) return { id: 'assets', name: 'search_artifact_assets', args: { offset: 0, query: 'green' } };
	if (!results.has('systems')) return { id: 'systems', name: 'list_design_systems', args: { offset: 0 } };
	if (!results.has('move')) {
		const { layer, system, photo, asset } = drawing;
		const edits = [
			{ type: 'update', id: layer, fields: { x: 104 } },
			{ type: 'bindDesign', id: layer, system, color: 'Accent' },
			{ type: 'add', id: photo, shape: { kind: 'libraryImage', asset, bounds: { x: 104, y: 30, width: 16, height: 16 } } },
		];
		return { id: 'move', name: 'edit_bound_canvas', args: { revision, edits } };
	}
	if (!saved) return undefined;
	if (!results.has('png')) return { id: 'png', name: 'export_bound_canvas', args: { revision: saved, filename: 'saved.png' } };
	if (!results.has('archive')) return { id: 'archive', name: 'export_bound_canvas', args: { revision: saved, filename: 'saved.ash' } };
	return undefined;
}

function beforeCompletion<T>(event: Promise<T>, job: Promise<unknown>): Promise<T> {
	return Promise.race([event, job.then(results => {
		throw new Error('Canvas task ended before the expected model request. ' + JSON.stringify(results));
	})]);
}

test('A new Agent turn reads and moves a saved layer after all desktop renderers and the idle interval', { tag: '@electron-app-server' }, async ({ application, workbench, testWorkspace }, testInfo) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	test.setTimeout(480_000);
	const profile = await application.evaluate(() => process.env.ASH_HOME!);
	const runDirectory = join(profile, 'run');
	const owner = async () => {
		const name = (await readdir(runDirectory)).find(file => file.endsWith('.pid.json'));
		if (!name) throw new Error('Missing application profile server');
		const { pid, instanceId } = JSON.parse(await readFile(join(runDirectory, name), 'utf8'));
		if (!Number.isSafeInteger(pid)) throw new Error('Expected a profile server process');
		return { pid, instanceId };
	};
	const id = randomUUID();
	const layer = randomUUID();
	const bindingId = randomUUID();
	const assetGrant = randomUUID();
	const asset = randomUUID();
	const photo = randomUUID();
	const system = randomUUID(), collection = randomUUID(), light = randomUUID(), token = randomUUID();
	const library = serializeCanvasDocument(documentFromShapes([], {
		documentId: system, artifactId: randomUUID(),
		resources: {
			collections: [{ id: collection, name: 'Theme', modes: [{ id: light, name: 'Light' }], defaultMode: light }],
			variables: [{ id: token, name: 'Accent', type: 'color', collectionId: collection, values: { [light]: '#1664ad' } }],
			styles: [], libraries: [],
		}
	}));
	const approvalRequested = Promise.withResolvers<void>(), approved = Promise.withResolvers<void>();
	const green = await application.evaluate(({ nativeImage }) => nativeImage.createFromBitmap(
		Buffer.from([0, 255, 0, 255]), { width: 1, height: 1 }).toPNG().toString('base64'));
	const digest = createHash('sha256').update(Buffer.from(green, 'base64')).digest('hex');
	const directory = join(profile, 'Artifacts', 'design', id);
	const manifest = join(directory, 'manifest.json');
	const source = documentFromShapes([{ kind: 'rectangle', id: layer, x: 15, y: 30, width: 96, height: 64, rotation: 0, fill: '#45aaff' }], {
		documentId: id, artifactId: randomUUID(), mode: CanvasWorkspaceId.Design, title: 'Background canvas',
	});
	await mkdir(directory, { recursive: true });
	await writeFile(manifest, serializeCanvasDocument(source));
	const resource = 'ash-artifacts:/design/' + id;
	const history = join(profile, 'Artifacts', 'history', createHash('sha256').update(resource).digest('hex'));
	// A real second session per resource prevents history or revision reuse
	// from accidentally hiding a cross-document dispatch.
	const targets = [CanvasWorkspaceId.Slides, CanvasWorkspaceId.Whiteboard, CanvasWorkspaceId.Motion, CanvasWorkspaceId.Design, CanvasWorkspaceId.Whiteboard].map((kind, index) => {
		const documentId = randomUUID();
		const id = randomUUID();
		const path = join(profile, 'Artifacts', kind, documentId, 'manifest.json');
		const resource = 'ash-artifacts:/' + kind + '/' + documentId;
		const x = 201 + index;
		const page = randomUUID(), cover = randomUUID(), pin = randomUUID(), message = randomUUID();
		const node = (x: number, y: number) => ({ x, y, incoming: { x, y }, outgoing: { x, y } });
		const curve: CanvasShape = {
			kind: 'path', id: randomUUID(), x: 190, y: 32, width: 60, height: 32, fill: '#0044ff', rotation: 17,
			nodes: [{ ...node(0, 0), endpoint: 'butt' }, { ...node(.5, .5), incoming: { y: .75, x: .25 } }, node(1, 1)], closed: false, strokeWidth: 2,
		};
		const text: CanvasShape = {
			id: randomUUID(), kind: 'text', x: 20, y: 5, width: 220, height: 32, rotation: 0, fill: '#000000', fontSize: 20,
			text: 'Hello world', textRuns: [{ start: 6, end: 11, style: { fontWeight: 700 } }],
		};
		const frame = (id: string, x: number, children: readonly CanvasShape[]): CanvasShape => ({
			kind: 'frame', id, x, y: 0, width: 640, height: 360, fill: '#ffffff', rotation: 0, clip: true, children,
			...(kind === CanvasWorkspaceId.Slides ? { speakerNotes: 'Keep notes for ' + id } : {}),
			...(kind === CanvasWorkspaceId.Motion ? { scene: { duration: 1500, caption: 'Second shot' } } : {}),
		});
		const content = (x: number) => {
			const layer: CanvasShape = { id, kind: 'rectangle', x, y: 30, width: 96, height: 64, rotation: 0, fill: '#45aaff' };
			const pages = kind === CanvasWorkspaceId.Slides || kind === CanvasWorkspaceId.Motion;
			const shapes = pages ? [frame(page, 0, [layer, curve]), frame(cover, 660, [text])] : [layer, frame(page, 250, [curve, text])];
			return serializeCanvasDocument(documentFromShapes(shapes, {
				mode: kind, documentId, artifactId: documentId, title: 'Batch ' + kind,
				commentPins: [{ id: pin, point: { x: 32, y: 14 }, thread: { messages: [{ id: message, body: 'Keep this pin', createdAt: 123 }] } }],
				...(kind === CanvasWorkspaceId.Slides ? { coverFrameId: cover } : {}),
			}));
		};
		return { kind, bindingId: randomUUID(), prompt: 'Apply batch ' + randomUUID(), path, resource, id, x, content, conflict: kind === CanvasWorkspaceId.Design };
	});
	// Independent threads share one resource so the second turn has to read
	// the exact bytes published by the first, even when the writer changes.
	const handoffs = [
		{ x: 124, step: 'live' }, { x: 172, step: 'repack' }, { x: 15, step: 'close' }, { x: 400, step: 'interrupt' }, { x: 501, step: 'quit' },
	].map(({ x, step }) => ({
		kind: CanvasWorkspaceId.Design, bindingId: randomUUID(), resource, id: layer, x,
		prompt: 'Apply handoff ' + randomUUID(), step,
		read: Promise.withResolvers<string>(), resume: Promise.withResolvers<void>(),
	}));
	const revisions = new Map<string, string>();
	const verifyPublication = async (item: typeof targets[number]) => {
		const saved = await readSavedCanvas(item.path);
		expect(saved.mode).toBe(item.kind);
		const raw = item.content(item.conflict ? 510 : 15);
		const expected = item.conflict ? parseCanvasDocument(raw)
			: canvasEdits(item.kind, raw, [{ type: 'update', id: item.id, fields: { x: item.x } }]);
		const encoded = serializeCanvasDocument(saved);
		expect(encoded).toBe(serializeCanvasDocument(expected));
		if (!item.conflict) {
			const directory = join(profile, 'Artifacts', 'history', createHash('sha256').update(item.resource).digest('hex'));
			const saved = (await readdir(directory)).filter(name => name.includes('-chat-'));
			expect(saved).toHaveLength(1);
			expect(await readFile(join(directory, saved[0]), 'utf8')).toBe(encoded);
			const digest = createHash('sha256').update(JSON.stringify([item.resource, null, encoded])).digest('hex');
			expect(revisions.get(item.bindingId)).toBe(digest);
		}
	};
	const exportCheck = 'Export at the old revision, then try the occupied name.';
	const observations: string[] = [];
	const tools = new Set<string>();
	const server = modelServer(async body => {
		for (const tool of body.tools ?? []) if (tool.function) tools.add(tool.function.name);
		const results = body.messages.filter(message => message.role === 'tool');
		const replies = new Map(results.map(item => [item.tool_call_id, item.content]));
		const read = replies.get('read');
		const revision = revisionOf(read);
		const write = replies.get('move');
		const transcript = JSON.stringify(body.messages);
		if (transcript.includes(exportCheck)) {
			if (!replies.has('fresh')) return { id: 'fresh', name: 'read_bound_artifact', args: {} };
			const current = revisionOf(replies.get('fresh'));
			if (!current) return undefined;
			if (!replies.has('stale')) return { id: 'stale', name: 'export_bound_canvas', args: { revision: revisionOf(observations[0]), filename: 'stale.png' } };
			if (!replies.has('occupied')) return { id: 'occupied', name: 'export_bound_canvas', args: { revision: current, filename: 'occupied.ash' } };
			return undefined;
		}
		const target = [...targets, ...handoffs].find(item => transcript.includes(item.prompt));
		if (target && 'step' in target && target.step !== 'live' && revision && !write) {
			target.read.resolve(revision);
			await target.resume.promise;
		}
		const skipTools = transcript.includes('Acknowledge the selection without editing.');
		if (target && 'conflict' in target && target.conflict && read && !write && revision) {
			// Another authorized writer publishes a new baseline between the two tools.
			await writeFile(target.path, target.content(510));
		}
		if (results.length && !target && !skipTools) {
			const last = results.at(-1)!.content;
			observations.push(typeof last === 'string' ? last : JSON.stringify(last));
		}
		if (!target && !skipTools && replies.has('assets') && !replies.has('systems')) {
			approvalRequested.resolve();
			await approved.promise;
		}
		const saved = revisionOf(write);
		if (target && saved) revisions.set(target.bindingId, saved);
		return !body.tools?.length || skipTools ? undefined
			: nextCall(replies, revision, saved, { layer, system, photo, asset }, target);
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const failures: string[] = [];
	const connectTasks = () => connectProfile(application, undefined, testWorkspace.directory, workbench.page, {
		artifactTasks: (message, error) => failures.push(message + ' ' + String(error)),
	});
	let connection: Awaited<ReturnType<typeof connectProfile>> | undefined;
	try {
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('Missing fixture port');
		connection = await connectTasks();
		await configure(connection.client, address.port);
		const { session } = await connection.client.request(APP_SERVER_METHODS['session/create'], {
			commandId: randomUUID(), access: 'workspace', title: 'Native canvas', agent: { type: 'default' },
			executionTarget: { type: 'local', root: testWorkspace.directory },
		});
		const identity = { sessionId: session.sessionId, threadId: session.threads[0]!.threadId };
		const key = artifactBindingKey(identity.sessionId, identity.threadId);
		const scope = { scope: StorageScope.WORKSPACE, id: 'sessions' };
		const bindings = { [key]: { target: StorageTarget.MACHINE, value: JSON.stringify([{ ...identity, kind: 'design', bindingId, resource }]) } };
		const additional = [];
		for (const item of [...targets, ...handoffs]) {
			if ('path' in item) {
				await mkdir(join(item.path, '..'), { recursive: true });
				await writeFile(item.path, item.content(15));
			}
			const { session } = await connection.client.request(APP_SERVER_METHODS['session/create'], {
				commandId: randomUUID(), access: 'workspace', title: 'Background ' + item.kind, agent: { type: 'default' },
				executionTarget: { type: 'local', root: testWorkspace.directory },
			});
			const { kind, bindingId, prompt, resource } = item;
			const identity = { sessionId: session.sessionId, threadId: session.threads[0]!.threadId };
			bindings[artifactBindingKey(identity.sessionId, identity.threadId)] = {
				target: StorageTarget.MACHINE, value: JSON.stringify([{ ...identity, kind, bindingId, resource }]),
			};
			additional.push({ ...identity, kind, bindingId, prompt, model } as const);
		}
		await seedStorageOnNextLoad(application, workbench.page, scope, bindings);
		const agents = await workbench.openAgentsWindow('electron', 'chat');
		await expect.poll(async () => (await readStorageEntries(application, agents, scope))[key]?.value).toContain(bindingId);
		await agents.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
		await agents.locator(`[data-artifact-workspace="canvas:${id}"]`).click();
		await expect(agents.locator(`rect[data-shape-id="${layer}"]`).first()).toHaveAttribute('x', '15');
		const target = { ...identity, kind: 'design', bindingId, documentId: id } as const;
		const entries = [{ kind: 'image' as const, id: asset, title: 'Green square', collections: ['Selected'], base64: green }];
		await expect(connection.client.request(APP_SERVER_METHODS['artifactCatalog/canvasGrant'], {
			type: 'assets', grantId: randomUUID(), target: { ...target, documentId: randomUUID() }, entries,
		})).rejects.toThrow();
		await connection.client.request(APP_SERVER_METHODS['artifactCatalog/canvasGrant'], {
			type: 'assets', grantId: assetGrant, target, entries,
		});
		const unused = randomUUID();
		await connection.client.request(APP_SERVER_METHODS['artifactCatalog/canvasGrant'], {
			type: 'assets', grantId: unused, target, entries,
		});
		const revoked = randomUUID();
		const folder = randomUUID();
		await connection.client.request(APP_SERVER_METHODS['artifactCatalog/canvasGrant'], {
			type: 'assets', grantId: revoked, target, entries, source: { collections: [folder], pinned: true },
		});
		await connection.client.request(APP_SERVER_METHODS['artifactCatalog/canvasGrant'], {
			type: 'invalidate', change: { type: 'collection', id: folder },
		});
		const previousGrant = randomUUID();
		await connection.client.request(APP_SERVER_METHODS['artifactCatalog/canvasGrant'], {
			type: 'assets', grantId: previousGrant, target, entries,
		});
		const initialOwner = await owner();
		await connection.close();
		connection = undefined;
		await closeWindows(application);
		// No fixture connection, retained window or timer can keep the profile alive.
		const idle = process.env.ASH_TEST_CANVAS_QUICK === '1' ? 1000 : 310_000;
		await delay(idle);
		expect(await rendererState(application)).toEqual(noRenderers);
		expect(await owner()).toEqual(initialOwner);
		connection = await connectTasks();
		let { client } = connection;
		expect(await owner()).toEqual(initialOwner);
		const thread = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], identity)).thread;
		const start = async (bindingId: string) => client.request(APP_SERVER_METHODS['session/request'], {
			sessionId: identity.sessionId, commandId: randomUUID(),
			request: {
				type: 'startTurn', threadId: identity.threadId, expectedSequence: (await thread()).sequence, model, toolMode: 'direct', input: [
					{ type: 'toolSelection', disabled: [], artifact: { type: 'bound', bindingId, kind: 'design', origin: 'chat' } },
					{ type: 'text', text: 'Move my selected rectangle to x=104.' },
				]
			},
		});
		// A missing renderer does not imply that the saved manifest is the
		// user's latest state. Deny even an otherwise valid task until recovery.
		const workspace = { id: 'canvas-recovery', folders: [], configuration: null, remoteAuthority: null };
		const clientId = 'ash-sessions';
		const dirty = await client.request(APP_SERVER_METHODS['backup/write'], {
			clientId, workspace, content: { resource, format: 'application/vnd.ash.design+json', content: JSON.stringify({ manifest: source, media: {} }) },
			expectedRevision: null,
		});
		await expect(start(bindingId)).rejects.toThrow();
		expect((await readSavedCanvas(manifest)).shapes[0].x).toBe(15);
		expect(observations).toHaveLength(0);
		await client.request(APP_SERVER_METHODS['backup/discard'], { clientId, workspaceId: workspace.id, resource, expectedRevision: dirty.revision });
		const task = {
			...identity, model, kind: 'design', bindingId, assetGrant,
			prompt: 'Move my rectangle to x=104, use the approved accent and add the green square.'
		} as const;
		const batch = connection.tasks;
		if (!batch) throw new Error('Missing native task host');
		const jobs = batch.run([
			{ ...task, bindingId: randomUUID() }, { ...task, assetGrant: revoked }, task, task,
		], AbortSignal.timeout(60_000));
		try {
			// Only the trusted task host can authorize a library for this exact
			// admitted turn. Tool arguments never supply the library document.
			await beforeCompletion(approvalRequested.promise, jobs);
			const turnId = (await thread()).turns.at(-1)!.turnId;
			await client.request(APP_SERVER_METHODS['artifactCatalog/canvasGrant'], {
				type: 'design', grantId: randomUUID(), target, turnId,
				library: JSON.stringify({
					id: system, name: 'Brand', enabled: true, uri: 'ash-profile:/private-brand-source',
					version: createHash('sha256').update(library).digest('hex'), document: JSON.parse(library),
				}),
			});
		} finally { approved.resolve(); }
		const [denied, invalidated, finished, reused] = await jobs;
		expect(invalidated.status).toBe('failed');
		expect(reused.status).toBe('failed');
		expect(denied.status).toBe('failed');
		expect(finished.status, JSON.stringify({ finished, observations, tools: [...tools] })).toBe('completed');
		const completed = finished.turn!;
		expect(completed.status).toBe('completed');
		const results = completed.items.filter(item => item.type === 'toolResult');
		expect(results, JSON.stringify({ observations, completed, tools: [...tools] })).toHaveLength(6);
		expect(results.every(item => !item.isError), JSON.stringify(observations)).toBe(true);
		expect(tools.has('shell-command')).toBe(false);
		expect(observations[0]).toContain(layer);
		expect(observations[1]).toContain(asset);
		expect(observations[2]).toContain(system);
		expect(observations[2]).toContain('Accent');
		expect(observations[2]).not.toContain('private-brand-source');
		expect(observations[3]).toMatch(/"saved"\s*:\s*true/u);
		expect((await readSavedCanvas(manifest)).shapes[0].x).toBe(104);
		expect(observations[4], JSON.stringify({ observations, tools: [...tools], results })).toContain('sha256');
		if (completed.directory?.type !== 'local') throw new Error('Expected a local turn worktree');
		const root = completed.directory.root;
		if (root !== testWorkspace.directory) expect(await readdir(testWorkspace.directory)).not.toContain('saved.png');
		const png = await readFile(join(root, 'saved.png'));
		expect(observations[4]).toContain(createHash('sha256').update(png).digest('hex'));
		const pixels = await application.evaluate(({ nativeImage }, source) => {
			const image = nativeImage.createFromBuffer(Buffer.from(source, 'base64'));
			const { width, height } = image.getSize();
			const pixel = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
			const bitmap = image.toBitmap();
			const sample = 4 * (width * 8 + 8);
			return { width, height, bgra: [...bitmap.subarray(pixel, pixel + 4)], image: [...bitmap.subarray(sample, sample + 4)] };
		}, png.toString('base64'));
		expect(pixels).toEqual({ width: 96, height: 64, bgra: [173, 100, 22, 255], image: [0, 255, 0, 255] });
		const archive = join(root, 'saved.ash');
		expect(observations[5]).toContain(createHash('sha256').update(await readFile(archive)).digest('hex'));
		const exported = await readCanvasSource(await readFile(archive));
		expect(exported.document.shapes[0]).toMatchObject({ id: layer, x: 104, fill: '#1664ad' });
		expect(exported.document.resources?.libraries.map(item => item.id)).toEqual([system]);
		expect(exported.document.shapes[1]).toMatchObject({ id: photo, assetId: asset });
		expect(Buffer.from(exported.media.get(digest)!).toString('base64')).toBe(green);
		expect((await readFile(join(directory, 'assets', digest))).toString('base64')).toBe(green);
		// Native archives and the web fallback must accept each other's stored
		// entries, including streamed media with a trailing ZIP descriptor.
		{
			const archives = new AppServerArtifactArchives(client);
			const signal = AbortSignal.timeout(30_000);
			await using decoded = await archives.unpack(await readFile(archive), signal);
			if (!decoded) throw new Error('Desktop archive service unavailable');
			const files = [...decoded.entries].map(([path, contents]) => ({ path, contents }));
			await using packed = await archives.pack(files, signal);
			if (!packed) throw new Error('Desktop archive creation unavailable');
			const roundTrip = await readCanvasSource(await collectBytes(packed));
			expect(roundTrip.document.shapes[0]).toMatchObject({ id: layer, x: 104 });
			expect(Buffer.from(roundTrip.media.get(digest)!).toString('base64')).toBe(green);
			const { createArtifactArchive } = await import('../../../../src/ash/sessions/contrib/artifact/browser/artifactArchive.js');
			const bytes = new Uint8Array(524_300).fill(37);
			const streamed = createArtifactArchive('design', new Map([['assets/raw', byteSource(bytes)]]));
			await using imported = await archives.unpack(await collectBytes(streamed), signal);
			expect(Buffer.compare(Buffer.from(await imported!.entries.get('assets/raw')!.buffer()), Buffer.from(bytes))).toBe(0);
			await expect(archives.pack([{ path: '../bad', contents: bytes }], signal)).rejects.toThrow();
		}
		const noTools = { ...task, assetGrant: unused, prompt: 'Acknowledge the selection without editing.' };
		const [online, repacking, transferring, interrupting, stopping] = additional.splice(targets.length);
		const [, repacked, closing, interrupted, quitting] = handoffs;
		const queued = additional.pop()!;
		const [acknowledged, consumed, ...outcomes] = await batch.run([noTools, noTools, ...additional], AbortSignal.timeout(60_000));
		expect(acknowledged.status, JSON.stringify(acknowledged)).toBe('completed');
		expect(acknowledged.turn?.items.some(item => item.type === 'toolResult')).toBe(false);
		expect(consumed.status).toBe('failed');
		expect(outcomes).toHaveLength(additional.length);
		for (const [index, result] of outcomes.entries()) {
			const item = targets[index];
			expect(result.bindingId).toBe(item.bindingId);
			expect(result.status, JSON.stringify(result)).toBe(item.conflict ? 'failed' : 'completed');
			const calls = result.turn?.items.filter(item => item.type === 'toolResult');
			expect(calls?.map(item => !!item.isError)).toEqual([false, item.conflict]);
			await verifyPublication(item);
		}
		// A new, authorized turn cannot export an obsolete revision or replace
		// an existing project file. Exercise the actual filesystem provider.
		const occupied = join(root, 'occupied.ash');
		await writeFile(occupied, 'existing project file', { flag: 'wx' });
		expect(revisionOf(observations[0])).not.toBe(revisionOf(observations[3]));
		const [refused] = await batch.run([{ ...identity, bindingId, kind: 'design', model, prompt: exportCheck }], AbortSignal.timeout(30_000));
		expect(refused.status, JSON.stringify(refused)).toBe('failed');
		expect(refused.turn?.directory).toEqual(completed.directory);
		expect(refused.turn?.items.filter(item => item.type === 'toolResult').map(item => !!item.isError), JSON.stringify(refused)).toEqual([false, true, true]);
		expect(await readFile(occupied, 'utf8')).toBe('existing project file');
		expect(await readdir(root)).not.toContain('stale.png');
		const versions = await readdir(history);
		for (const [origin, x] of [['before', 15], ['chat', 104]] as const) {
			const paths = versions.filter(name => name.includes('-' + origin + '-'));
			expect(paths).toHaveLength(1);
			const saved = await readFile(join(history, paths[0]), 'utf8');
			expect(saved).toMatch(new RegExp('"x"\\s*:\\s*' + x + '\\b'));
		}
		expect(await rendererState(application)).toEqual(noRenderers);
		const openSavedDesign = async (x: number) => {
			const opened = application.waitForEvent('window');
			await application.evaluate(({ app }) => { app.emit('activate', {} as Electron.Event, false); });
			const ide = new Workbench(await opened);
			await ide.waitForReady();
			const reopened = await ide.openAgentsWindow('electron', 'chat');
			await reopened.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
			await reopened.locator(`[data-artifact-workspace="canvas:${id}"]`).click();
			await expect(reopened.locator(`rect[data-shape-id="${layer}"]`).first()).toHaveAttribute('x', String(x));
			await expect(reopened.locator('.ash-artifact-editor-header:visible')).not.toContainText('Read-only');
			return reopened;
		};
		const reopened = await openSavedDesign(104);
		const header = reopened.locator('.ash-artifact-editor-header:visible');
		await header.getByRole('button', { name: 'Artifact menu' }).click();
		await reopened.getByRole('menuitem', { name: 'Version history' }).click();
		const versionsDialog = reopened.locator('.ash-artifact-versions');
		await expect(versionsDialog).toContainText('Chat edit');
		await versionsDialog.getByRole('radio', { name: /Compare .*Before edit/u }).check();
		await versionsDialog.getByRole('button', { name: 'Restore version' }).click();
		await reopened.getByRole('button', { name: 'Restore version' }).last().click();
		await expect(versionsDialog).toContainText('Version restored.');
		await reopened.keyboard.press('Escape');
		await expect(reopened.locator(`rect[data-shape-id="${layer}"]`).first()).toHaveAttribute('x', '15');
		await expect.poll(async () => (await readSavedCanvas(manifest)).shapes[0].x).toBe(15);
		const [live] = await batch.run([online], AbortSignal.timeout(30_000));
		expect(live.status, JSON.stringify(live)).toBe('completed');
		await expect(reopened.locator(`rect[data-shape-id="${layer}"]`).first()).toHaveAttribute('x', '124');
		expect((await readSavedCanvas(manifest)).shapes[0].x).toBe(124);
		const beforeTransfer = (await readdir(history)).filter(name => name.includes('-chat-')).length;
		// Repacking a manifest changes the file revision without changing
		// any model bytes. The old window read must not authorize a write.
		const repackingTurn = batch.run([repacking], AbortSignal.timeout(60_000));
		const replacement = await readFile(manifest, 'utf8') + '\n';
		try {
			const observed = await beforeCompletion(repacked.read.promise, repackingTurn);
			expect(observed).toBe(revisions.get(online.bindingId));
			await closeWindows(application);
			await writeFile(manifest, replacement);
		} finally { repacked.resume.resolve(); }
		const [refusedTransfer] = await repackingTurn;
		expect(refusedTransfer.status).toBe('failed');
		expect(refusedTransfer.turn?.items.filter(item => item.type === 'toolResult').map(item => !!item.isError)).toEqual([false, true]);
		expect(await readFile(manifest, 'utf8')).toBe(replacement);
		expect((await readdir(history)).filter(name => name.includes('-chat-'))).toHaveLength(beforeTransfer);
		await openSavedDesign(124);
		const transferringTurn = batch.run([transferring], AbortSignal.timeout(60_000));
		try {
			const readBeforeClose = await beforeCompletion(closing.read.promise, transferringTurn);
			expect(readBeforeClose).toBe(revisions.get(online.bindingId));
			await closeWindows(application);
		} finally { closing.resume.resolve(); }
		const [transferred] = await transferringTurn;
		expect(transferred.status, JSON.stringify(transferred)).toBe('completed');
		expect(transferred.turn?.items.filter(item => item.type === 'toolResult').map(item => !!item.isError)).toEqual([false, false]);
		expect((await readSavedCanvas(manifest)).shapes[0].x).toBe(15);
		expect((await readdir(history)).filter(name => name.includes('-chat-'))).toHaveLength(beforeTransfer + 1);
		expect(await rendererState(application)).toEqual(noRenderers);
		// Stop between read and write. Only this accepted turn is interrupted,
		// and its successor must never be submitted.
		const stop = new AbortController();
		const cancelled = batch.run([interrupting, stopping], AbortSignal.any([stop.signal, AbortSignal.timeout(30_000)]));
		try {
			await beforeCompletion(interrupted.read.promise, cancelled);
			stop.abort();
			const [partial, skipped] = await cancelled;
			expect(partial.status, JSON.stringify(partial)).toBe('cancelled');
			expect(partial.turnId).toBeTruthy();
			expect(skipped.status).toBe('cancelled');
			expect(skipped.turnId).toBeUndefined();
		} finally { interrupted.resume.resolve(); }
		expect((await readSavedCanvas(manifest)).shapes[0].x).toBe(15);
		// Exercise the application's own reconnect while no renderer can supply
		// storage. Old turn authority cannot survive a managed daemon restart.
		if (!connection.launcher) throw new Error('Missing profile launcher');
		expect(failures).toEqual([]);
		await connection.launcher.restart();
		await expect.poll(() => client.isReady).toBe(false);
		failures.length = 0;
		await connection.close();
		connection = undefined;
		await expect.poll(async () => (await owner()).instanceId, { timeout: 25_000 }).not.toBe(initialOwner.instanceId);
		connection = await connectTasks();
		client = connection.client;
		await configure(client, address.port);
		const fresh = randomUUID();
		await expect.poll(async () => {
			try {
				await client.request(APP_SERVER_METHODS['artifactCatalog/canvasGrant'], {
					type: 'assets', grantId: fresh, target, entries,
				});
				return true;
			} catch { return false; }
		}, { timeout: 20_000 }).toBe(true);
		if (!connection.tasks) throw new Error('Missing reconnected task host');
		const [expired] = await connection.tasks.run([{ ...task, assetGrant: previousGrant }], AbortSignal.timeout(15_000));
		expect(expired.status).toBe('failed');
		expect(expired.turnId).toBeUndefined();
		expect((await readSavedCanvas(manifest)).shapes[0].x).toBe(15);
		const { sessionId, threadId, kind, prompt } = queued;
		await client.request(APP_SERVER_METHODS['queue/enqueue'], {
			sessionId, threadId, commandId: randomUUID(), model,
			input: [
				{ type: 'toolSelection', disabled: [], artifact: { type: 'bound', kind, bindingId: queued.bindingId, origin: 'chat' } },
				{ type: 'text', text: prompt },
			],
		});
		// The queued command is executed by the profile owner even if its
		// originating task connection goes away immediately after enqueue.
		await connection.close();
		connection = undefined;
		const pending = targets.at(-1)!;
		await expect.poll(async () => (await readSavedCanvas(pending.path)).shapes[0].x, { timeout: 30_000 }).toBe(pending.x);
		expect(await rendererState(application)).toEqual(noRenderers);
		connection = await connectTasks();
		client = connection.client;
		const turns = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId })).thread.turns;
		await expect.poll(async () => (await turns())[0]?.status).toBe('completed');
		const delivered = await turns();
		expect(delivered).toHaveLength(1);
		expect(delivered[0].items.filter(item => item.type === 'toolResult').map(item => !!item.isError)).toEqual([false, false]);
		await verifyPublication(pending);
		expect(failures).toEqual([]);
		// Keep the independent task carrier connected. Explicit Quit must
		// retire the mount even if a model response is still outstanding.
		if (!connection.tasks) throw new Error('Missing task carrier before quit');
		const quitJob = connection.tasks.run([stopping], AbortSignal.timeout(45_000));
		try {
			await beforeCompletion(quitting.read.promise, quitJob);
			const desktop = application.process();
			await application.evaluate(({ app }) => { app.quit(); });
			await expect.poll(() => desktop.exitCode, { timeout: 20_000 }).toBe(0);
		} finally { quitting.resume.resolve(); }
		const [stopped] = await quitJob;
		expect(['failed', 'unconfirmed', 'cancelled'], JSON.stringify(stopped)).toContain(stopped.status);
		expect((await readdir(history)).filter(name => name.includes('-chat-'))).toHaveLength(beforeTransfer + 1);
		await expect(start(bindingId)).rejects.toThrow();
		expect((await readSavedCanvas(manifest)).shapes[0].x).toBe(15);
	} catch (error) {
		if (failures.length) await testInfo.attach('canvas-carrier', { body: failures.join('\n'), contentType: 'text/plain' });
		for (const file of await readdir(runDirectory).catch(() => [] as string[])) {
			if (file.endsWith('.log')) await testInfo.attach('canvas-server', { path: join(runDirectory, file), contentType: 'text/plain' });
		}
		throw error;
	} finally {
		for (const step of handoffs) step.resume.resolve();
		approved.resolve();
		await connection?.close();
		server.closeAllConnections();
		await new Promise<void>(resolve => server.close(() => resolve()));
	}
});

test('A chat-created Design hands off a native commit to a window even when its publication reply is lost', { tag: '@electron-app-server' }, async ({ application, workbench, testWorkspace }) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	test.setTimeout(150_000);
	const layer = randomUUID();
	const title = 'Overnight design';
	const create = 'Create a design with a single rectangle.';
	const move = 'Move the overnight rectangle to 164.';
	const received: string[] = [];
	const server = modelServer(async body => {
		if (!body.tools?.length) return undefined;
		const messages = JSON.stringify(body.messages);
		const replies = new Map(body.messages.filter(item => item.role === 'tool').map(item => [item.tool_call_id, item.content]));
		const previous = [...replies.values()].at(-1);
		if (previous) received.push(previous);
		if (messages.includes(move)) {
			if (!replies.has('inspect')) return { id: 'inspect', name: 'read_bound_artifact', args: {} };
			const revision = revisionOf(replies.get('inspect'));
			if (!revision || replies.has('relocate')) return undefined;
			const edits = [{ type: 'update', id: layer, fields: { x: 164 } }];
			return { id: 'relocate', name: 'edit_bound_canvas', args: { revision, edits } };
		}
		if (!messages.includes(create) || replies.has('create')) return undefined;
		const shape = { kind: 'rectangle', bounds: { x: 23, y: 12, width: 80, height: 48 }, fill: '#336699' };
		const content = { type: 'canvas', edits: [{ type: 'add', parent: null, id: layer, shape }] };
		return { id: 'create', name: 'create_artifact', args: { kind: 'design', title, content } };
	});
	await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready));
	let connection: Awaited<ReturnType<typeof connectProfile>> | undefined;
	try {
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('Missing creation fixture port');
		connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
		await configure(connection.client, address.port);
		const config = await connection.client.request(APP_SERVER_METHODS['config/read'], {});
		await connection.client.request(APP_SERVER_METHODS['config/update'], { commandId: randomUUID(), expectedRevision: config.revision, model });
		const page = await workbench.openAgentsWindow('electron');
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-new-artifact-button[data-creation-kind="design"]').press('Enter');
		const chat = page.locator('[data-part="sessions"] :is(.chat-composer, .native-chat-composer):visible');
		await expect(chat.locator('.ash-chat-input-artifact-pill:visible')).toHaveAttribute('data-artifact-kind', 'design');
		const editor = new Editor(chat);
		await editor.waitForEditorFocus();
		await page.keyboard.press('ControlOrMeta+A');
		await editor.waitForTypeInEditor(create);
		await chooseFixtureModel(page, chat, model.model);
		await editor.waitForEditorFocus();
		await editor.waitForEditorContents(text => text === create);
		await page.keyboard.press('Enter');
		const lookup = async () => {
			const entries = await readStorageEntries(application, page, { scope: StorageScope.WORKSPACE, id: 'sessions' });
			return Object.entries(entries).flatMap(([key, entry]) =>
				key.startsWith(artifactSessionBindingKeyPrefix) && entry?.target === StorageTarget.MACHINE
					? parseArtifactBindings(entry.value, key, (value): value is 'design' => value === 'design') : []
			).find(binding => binding.creation?.title === title);
		};
		await expect.poll(async () => (await lookup())?.bindingId, { timeout: 25_000, message: 'Creation must persist a saved binding' }).toBeTruthy();
		const binding = await lookup();
		if (!binding?.bindingId) throw new Error('The created canvas is no longer bound');
		const { sessionId, threadId, bindingId, kind, resource } = binding;
		const id = resource.path.split('/').at(-1)!;
		expect(resource.toString()).toBe('ash-artifacts:/design/' + id);
		const profile = await application.evaluate(() => process.env.ASH_HOME!);
		const manifest = join(profile, 'Artifacts', 'design', id, 'manifest.json');
		const history = join(profile, 'Artifacts', 'history', createHash('sha256').update(resource.toString()).digest('hex'));
		const turns = async () => (await connection!.client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId })).thread.turns;
		await expect.poll(async () => (await turns()).at(-1)?.status, { timeout: 15_000 }).toBe('completed');
		expect((await readSavedCanvas(manifest)).shapes[0]).toMatchObject({ id: layer, x: 23 });
		await connection.close();
		connection = undefined;
		await closeWindows(application);
		const failures: string[] = [];
		connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page, { artifactTasks: (message, error) => failures.push(message + ' ' + String(error)) });
		if (!connection.tasks) throw new Error('Missing task carrier');

		// Pause at the real queue boundary, after Rust has staged the blocks
		// but before manifest publication. The original owner's write and
		// revision checks still run. Only the acknowledgement is dropped.
		const modulePath = resolve(import.meta.dirname, '../../../../.build/desktop/main/src/ash/platform/artifactCatalog/electron-main/artifactFilesChannel.js');
		const gate = await application.evaluateHandle((_electron, { modulePath, id }) => {
			const require = process.getBuiltinModule('module').createRequire(modulePath);
			const { ArtifactFilesChannel } = require(modulePath) as typeof import('../../../../src/ash/platform/artifactCatalog/electron-main/artifactFilesChannel.js');
			const owner = ArtifactFilesChannel.prototype;
			const original = owner.nativeOperation;
			const reached = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
			let published = 0;
			owner.nativeOperation = async function (...args) {
				const action = args[2];
				if (action.type !== 'publish' || action.documentId !== id) return original.apply(this, args);
				reached.resolve();
				await resume.promise;
				const result = await original.apply(this, args);
				if (result.type === 'published') {
					published++;
					throw new Error('Dropped canvas publication reply');
				}
				return result;
			};
			return {
				wait: () => reached.promise, resume: () => resume.resolve(), count: () => published,
				dispose() { owner.nativeOperation = original; resume.resolve(); reached.resolve(); },
			};
		}, { modulePath, id });
		try {
			const jobs = connection.tasks.run([{ sessionId, threadId, bindingId, kind, prompt: move, model }], AbortSignal.timeout(75_000));
			await beforeCompletion(gate.evaluate(gate => gate.wait()), jobs);
			expect((await readSavedCanvas(manifest)).shapes[0].x).toBe(23);
			expect(await rendererState(application)).toEqual(noRenderers);
			const opened = application.waitForEvent('window');
			await application.evaluate(({ app }) => { app.emit('activate', {} as Electron.Event, false); });
			const desktop = new Workbench(await opened);
			await desktop.waitForReady();
			const next = await desktop.openAgentsWindow('electron', 'chat');
			await next.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
			await next.locator(`[data-artifact-workspace="canvas:${id}"]`).click();
			const rectangle = next.locator(`rect[data-shape-id="${layer}"]`).first();
			const header = next.locator('.ash-artifact-editor-header:visible');
			await expect(rectangle).toHaveAttribute('x', '23');
			await expect(header).toContainText('Read-only');
			// The background turn still owns the previous project. The empty
			// window must not adopt its directories to display the saved canvas.
			const titlebar = next.locator('[data-part="titlebar"]');
			const retry = titlebar.getByRole('button', { name: 'Retry workspace restore', exact: true });
			await expect(retry).toBeVisible();
			await gate.evaluate(gate => gate.resume());
			const [result] = await jobs;
			expect(result.status, JSON.stringify(result)).toBe('completed');
			expect(result.turn?.items.filter(item => item.type === 'toolResult').map(item => !!item.isError)).toEqual([false, false]);
			await expect(rectangle).toHaveAttribute('x', '164');
			await expect(header).not.toContainText('Read-only');
			await retry.press('Enter');
			const preparing = titlebar.getByRole('button', { name: 'Preparing the workspace…', exact: true });
			await expect(retry.or(preparing)).toHaveCount(0);
			expect((await readSavedCanvas(manifest)).shapes[0].x).toBe(164);
			expect(await gate.evaluate(gate => gate.count())).toBe(1);
			expect((await readdir(history)).filter(name => name.includes('-chat-'))).toHaveLength(1);
			expect(failures).toEqual([]);
		} finally {
			await gate.evaluate(gate => gate.dispose());
			await gate.dispose();
		}
	} catch (error) {
		await test.info().attach('canvas-tool-results', { body: JSON.stringify(received), contentType: 'application/json' });
		throw error;
	} finally {
		await connection?.close();
		server.closeAllConnections();
		await new Promise<void>(resolve => server.close(() => resolve()));
	}
});

test('Quitting after a canvas storage shutdown error still flushes the profile', { tag: '@electron-app-server' }, async ({ application, workbench, testWorkspace }) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	await workbench.waitForReady();
	await closeWindows(application);
	const report = join(testWorkspace.directory, 'shutdown-events.json');
	const root = resolve(import.meta.dirname, '../../../../.build/desktop/main/src/ash/platform');
	await application.evaluate(({ app }, { root, report }) => {
		const require = process.getBuiltinModule('module').createRequire(report);
		const { AppServerArtifactStorage } = require(root + '/artifactCatalog/electron-main/appServerArtifactStorage.js') as typeof import('../../../../src/ash/platform/artifactCatalog/electron-main/appServerArtifactStorage.js');
		const { StorageMainService } = require(root + '/storage/electron-main/storageMainService.js') as typeof import('../../../../src/ash/platform/storage/electron-main/storageMainService.js');
		const events: string[] = [];
		const closeCanvas = AppServerArtifactStorage.prototype.close;
		AppServerArtifactStorage.prototype.close = async function () {
			await closeCanvas.call(this);
			events.push('canvas-failed');
			throw new Error('Deliberate canvas storage shutdown failure');
		};
		const closeProfile = StorageMainService.prototype.close;
		StorageMainService.prototype.close = async function () {
			await closeProfile.call(this);
			events.push('profile-closed');
		};
		app.once('quit', () => process.getBuiltinModule('fs').writeFileSync(report, JSON.stringify(events)));
	}, { root, report });
	const desktop = application.process();
	await application.evaluate(({ app }) => { app.quit(); });
	await expect.poll(() => desktop.exitCode, { timeout: 20_000 }).toBe(0);
	expect(JSON.parse(await readFile(report, 'utf8'))).toEqual(['canvas-failed', 'profile-closed']);
});
