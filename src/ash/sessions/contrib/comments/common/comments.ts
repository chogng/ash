import { commentSettings } from '../../../../workbench/contrib/comments/common/commentsConfiguration.js';

export const agentWindowCommentsSetting = 'chat.experimental.agentsWindowEditorComments';
export const sessionCommentSettings = [agentWindowCommentsSetting, ...commentSettings];
