import { watchAppServer } from '../desktop/appServer.ts';

const lifetime = new AbortController();
const shutdown = (): void => lifetime.abort();
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
await watchAppServer({ protocolOnly: true, signal: lifetime.signal });
