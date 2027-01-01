import { randomUUID } from 'node:crypto';
import { watch, writeFileSync } from 'node:fs';
import { access, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

/** Creates an exclusive temporary marker file for `--wait` launches. */
export async function createWaitMarkerFile(verbose?: boolean): Promise<string> {
	const marker = join(tmpdir(), `ash-wait-${randomUUID()}`);
	await writeFile(marker, '', { flag: 'wx' });
	if (verbose) {
		console.log(`Marker file for --wait created: ${marker}`);
	}
	return marker;
}

/** Synchronously creates an exclusive temporary marker file for `--wait` launches. */
export function createWaitMarkerFileSync(verbose?: boolean): string | undefined {
	const marker = join(tmpdir(), `ash-wait-${randomUUID()}`);
	try {
		writeFileSync(marker, '', { flag: 'wx' });
		if (verbose) {
			console.log(`Marker file for --wait created: ${marker}`);
		}
		return marker;
	} catch (error) {
		if (verbose) {
			console.error(`Failed to create marker file for --wait: ${error}`);
		}
		return undefined;
	}
}

/** Resolves once the primary desktop instance deletes the wait marker file. */
export async function waitForMarkerDeletion(marker: string): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		let settled = false;
		let interval: ReturnType<typeof setInterval> | undefined;
		const finish = (error?: unknown): void => {
			if (settled) return;
			settled = true;
			if (interval) clearInterval(interval);
			watcher.close();
			if (error) reject(error);
			else resolve();
		};
		const check = (): void => {
			void access(marker).catch(error => {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
					finish();
				} else {
					finish(error);
				}
			});
		};
		const watcher = watch(dirname(marker), (_event, name) => {
			if (!name || name.toString() === basename(marker)) {
				check();
			}
		});
		watcher.on('error', error => finish(error));
		// Guard against OS watcher startup gaps (e.g. macOS FSEvents missing an immediate unlink).
		interval = setInterval(check, 250);
		// Subscribe first, then check: the primary may already have completed the request.
		check();
	});
}
