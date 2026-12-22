import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { registerLocalPluginConnection } from '../../../../workbench/contrib/extensions/browser/agentPluginEditor/pluginConnections.js';
import { documentConnectorAction, DocumentControlService, IDocumentControlService } from './documentControlService.js';

registerSingleton(IDocumentControlService, DocumentControlService, InstantiationType.Delayed);
registerLocalPluginConnection('document-provider', documentConnectorAction);
