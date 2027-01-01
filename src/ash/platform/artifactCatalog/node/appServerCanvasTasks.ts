import { setTimeout as delay } from 'node:timers/promises';
import { generateUuid } from '../../../base/common/uuid.js';
import { AppServerProfileConnection, type ProfileTransportLauncher } from '../../agentHost/node/appServerProfileConnection.js';
import { AppServerRemoteError } from '../../agentHost/common/appServerError.js';
import type { AppServerProtocolClient } from '../../agentHost/common/appServerProtocolClient.js';
import { APP_SERVER_METHODS, type ApprovalMode, type ModelRef, type Turn } from '../../../../../.build/protocol/typescript/index.js';

export interface CanvasTask {
	readonly sessionId: string;
	readonly threadId: string;
	readonly kind: 'design' | 'slides' | 'whiteboard' | 'motion';
	readonly bindingId: string;
	readonly assetGrant?: string;
	readonly prompt: string;
	readonly model?: ModelRef;
	readonly approvalMode?: ApprovalMode;
}

export interface CanvasTaskResult {
	readonly bindingId: string;
	readonly commandId: string;
	readonly turnId?: string;
	readonly status: 'completed' | 'failed' | 'cancelled' | 'waiting' | 'unconfirmed';
	/** Includes already committed tool results even if a later tool failed. */
	readonly turn?: Turn;
	readonly error?: string;
}

/**
 * Desktop background task entry point. The authenticated profile connection
 * advertises artifactTasks:1 or owns the storage host. Each item goes through
 * ordinary turn admission. No access decision or revision crosses targets.
 */
export class AppServerCanvasTasks {
	constructor(private readonly client: AppServerProtocolClient) { }

	/** Open an authenticated, task-only carrier. The application owns storage
	 * and recovery. A submitting host must explicitly reconnect and inspect
	 * its acknowledged turns after a disconnect. */
	static async connect(launcher: ProfileTransportLauncher, profileRoot: string, onFailure: (message: string, error: unknown) => void) {
		const connection = new AppServerProfileConnection(launcher, profileRoot, {
			clientName: 'ash-canvas-tasks', capabilities: { artifactTasks: 1 },
		}, onFailure, { autoRestore: false });
		const close = async () => {
			try { await connection.stop(); }
			finally { connection.dispose(); }
		};
		try {
			await connection.start();
			return { tasks: new AppServerCanvasTasks(connection.client), client: connection.client, close };
		} catch (error) {
			await close();
			throw error;
		}
	}

	async run(tasks: readonly CanvasTask[], signal: AbortSignal): Promise<CanvasTaskResult[]> {
		const results: CanvasTaskResult[] = [];
		const generation = this.client.generation;
		const checkConnection = () => {
			if (!this.client.isReady || this.client.generation !== generation) throw new Error('The canvas task connection changed');
		};
		for (const task of tasks) {
			const commandId = generateUuid();
			const identity = { commandId, bindingId: task.bindingId };
			if (signal.aborted) {
				results.push({ ...identity, status: 'cancelled' });
				continue;
			}
			const { sessionId, threadId, bindingId, kind, assetGrant, prompt, model, approvalMode } = task;
			const read = async () => (await this.client.request(APP_SERVER_METHODS['session/thread/read'], {
				sessionId, threadId, history: { type: 'latest', turnLimit: 4 },
			})).thread;
			let turnId: string | undefined;
			let submitted = false;
			let lastTurn: Turn | undefined;
			try {
				checkConnection();
				const baseline = await read();
				checkConnection();
				signal.throwIfAborted();
				submitted = true;
				const accepted = await this.client.request(APP_SERVER_METHODS['session/request'], {
					commandId, sessionId,
					request: {
						type: 'startTurn', threadId, expectedSequence: baseline.sequence, model, approvalMode, toolMode: 'direct',
						input: [
							{ type: 'toolSelection', disabled: [], artifact: { type: 'bound', kind, bindingId, origin: 'chat', assetGrant } },
							{ type: 'text', text: prompt },
						],
					},
				});
				if (accepted.type !== 'turn') throw new Error('Expected a canvas turn acknowledgement');
				turnId = accepted.value.turnId;
				let interruptSent = false;
				for (; ;) {
					checkConnection();
					const current = await read();
					const turn = current.turns.find(t => t.turnId === turnId);
					if (!turn) throw new Error('Canvas turn is no longer in recent history');
					lastTurn = turn;
					if (turn.status === 'completed' || turn.status === 'interrupted' || turn.status === 'failed') {
						const failed = turn.items.some(item => item.type === 'toolResult' && item.isError);
						const status = turn.status === 'interrupted' ? 'cancelled' : failed ? 'failed' : turn.status;
						results.push({ ...identity, turnId, status, turn });
						break;
					}
					if (signal.aborted && !interruptSent && turn.status !== 'cancelling') {
						checkConnection();
						interruptSent = true;
						// The accepted turn ID prevents cancellation of a successor.
						await this.client.request(APP_SERVER_METHODS['session/request'], {
							commandId: generateUuid(), sessionId,
							request: { type: 'interruptTurn', threadId, turnId, expectedSequence: current.sequence },
						});
					} else if (!signal.aborted && turn.status.startsWith('waitingFor')) {
						results.push({ ...identity, turnId, turn, status: 'waiting' });
						break;
					}
					await delay(250);
				}
			} catch (error) {
				// An interrupted transport is not evidence of a failed write. Never
				// re-submit the prompt to resolve an uncertain outcome.
				const uncertain = submitted && (turnId !== undefined || !(error instanceof AppServerRemoteError));
				const status = uncertain ? 'unconfirmed' : !submitted && signal.aborted ? 'cancelled' : 'failed';
				results.push({ ...identity, turnId, status, turn: lastTurn, error: String(error) });
			}
		}
		return results;
	}
}
