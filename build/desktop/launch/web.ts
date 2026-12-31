import { once } from 'node:events';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import sirv from 'sirv';
import { renderUnicodeCompact } from 'uqr';
import { createMobileWebGateway, mobileWebSettings } from '../mobileWeb.ts';
import { authenticatedWebUrl, startWeb } from '../web.ts';
import { withProcessRun } from '../../processes.ts';

if (process.env.ASH_WEB_LAUNCH_WORKER !== '1') {
	await withProcessRun(resolve(import.meta.dirname, '../../..'), async (run, environment) => {
		process.exitCode = (await run.command(process.execPath, [process.argv[1], ...process.argv.slice(2)], { ...environment, ASH_WEB_LAUNCH_WORKER: '1' })).code;
	});
} else {
	const repositoryRoot = resolve(import.meta.dirname, '../../..');
	const mobile = process.argv[2] === '--mobile';
	const root = !mobile && process.argv[2] ? resolve(process.argv[2]) : resolve(repositoryRoot, '.build/desktop/web/ash');
	const port = Number(process.argv[3] ?? 5173);
	if (!Number.isInteger(port) || port < 1 || port > 65535) { throw new Error('Invalid Web server port'); }

	if (mobile) {
		if (!process.env.ASH_WORKSPACE_ROOT) throw new Error('Set ASH_WORKSPACE_ROOT to the workspace to open on this device.');
		const { origin, tls } = await mobileWebSettings(process.env);
		const launch = await startWeb({ port: 0, assets: root, environment: process.env });
		let gateway: ReturnType<typeof createMobileWebGateway> | undefined;
		let input: ReturnType<typeof createInterface> | undefined;
		const stop = () => { gateway?.revoke(); void launch.close(); };
		process.once('SIGTERM', stop);
		process.once('SIGINT', stop);
		try {
			gateway = createMobileWebGateway(launch.info, origin, tls);
			gateway.server.listen(Number(origin.port || 443), origin.hostname.replace(/^\[|\]$/g, ''));
			await once(gateway.server, 'listening');
			console.error('This link grants interactive access to ' + resolve(process.env.ASH_WORKSPACE_ROOT) + '. Share only with a trusted device.');
			if (!tls) console.error('Forward the same loopback port to the device over USB or SSH before scanning.');
			console.error('Scan within five minutes. Press Ctrl+C to revoke access and stop the server.');
			if (process.stdin.isTTY) {
				console.error('Type revoke and press Enter to disconnect the device immediately.');
				input = createInterface({ input: process.stdin, terminal: false });
				input.on('line', line => {
					if (line.trim() !== 'revoke') return;
					gateway?.revoke();
					console.error('Access revoked. Restart the server to pair again.');
				});
			}
			if (process.stderr.isTTY) console.error('\x1b[97;40m' + renderUnicodeCompact(gateway.link.href, { border: 4 }) + '\x1b[0m');
			console.error(gateway.link.href);
			process.exitCode = await launch.exited;
		} finally {
			input?.close();
			gateway?.close();
			await launch.close();
		}
	} else if (process.env.ASH_WEB_APP_SERVER === '1') {
		const launch = await startWeb({ port, assets: root, environment: process.env });
		console.log(JSON.stringify(launch.info));
		console.error(`Open Ash: ${authenticatedWebUrl(launch.info)}`);
		process.once('SIGTERM', () => void launch.close());
		process.once('SIGINT', () => void launch.close());
		process.exitCode = await launch.exited;
	} else {
		const serve = sirv(root, { etag: true });
		const server = createServer((request, response) => {
			if ((request.method === 'GET' || request.method === 'HEAD') && (request.url === '/' || request.url?.startsWith('/?'))) {
				const query = request.url.indexOf('?');
				response.writeHead(302, { Location: `/browser/workbench/workbench.html${query >= 0 ? request.url.slice(query) : ''}` });
				response.end();
				return;
			}
			serve(request, response);
		});
		server.on('upgrade', (_request, socket) => socket.destroy());
		server.listen(port, '127.0.0.1');
		const stop = (): void => { server.close(); server.closeAllConnections(); };
		process.once('SIGTERM', stop);
		process.once('SIGINT', stop);
	}

}
