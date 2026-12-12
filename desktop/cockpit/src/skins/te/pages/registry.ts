// SPDX-License-Identifier: MIT
import type { ModelsPage, TEPage } from '../page.js';
import { createModelsPage } from './models.js';
import { createQuotaPage } from './quota.js';
import { createUsagePage } from './usage.js';
import { createWherePage } from './where.js';

export interface TEPages {
  /** Fixed order: Quota, Usage, Where, Models. The index is the page key. */
  readonly list: readonly [TEPage, TEPage, TEPage, ModelsPage];
  readonly models: ModelsPage;
}

/** One set of page instances per mounted deck; private page state lives in each instance. */
export function createPages(): TEPages {
  const models = createModelsPage();
  return { list: [createQuotaPage(), createUsagePage(), createWherePage(), models], models };
}
