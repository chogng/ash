import { MotionPropertiesViewPane } from './motionPropertiesView.js';
import { registerArtifactCanvasProperties } from '../../artifact/browser/artifactCanvasProperties.js';
import { registerArtifactCanvasMotionContribution } from '../../artifact/browser/artifactCanvasEditorContributions.js';
import { DesignMotionWidget } from './designMotionWidget.js';

registerArtifactCanvasProperties(MotionPropertiesViewPane);

registerArtifactCanvasMotionContribution(({ ownerDocument, documentController, commands }) =>
	new DesignMotionWidget(ownerDocument, documentController.model, commands));
