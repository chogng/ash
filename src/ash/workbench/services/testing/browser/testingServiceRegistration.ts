import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ITestingService } from '../common/testingService.js';
import { TestingService } from './testingService.js';

registerSingleton(ITestingService, TestingService, InstantiationType.Eager);
