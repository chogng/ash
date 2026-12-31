import * as protocol from '../../.build/protocol/typescript/WebProtocolDecoder.ts';
import { createMobileWebGateway as createGateway } from '../../src/ash/platform/remoteTunnel/node/mobileWeb.ts';

export { mobileWebOrigin, mobileWebSettings } from '../../src/ash/platform/remoteTunnel/node/mobileWeb.ts';
export const createMobileWebGateway = createGateway.bind(undefined, protocol);
