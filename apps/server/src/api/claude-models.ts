// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ClaudeModelsView } from '@sigil-factory/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { claudeModelsView, offeredIds } from '../agent/model-list.js';
import { DEFAULT_MODEL } from '../agent/models.js';
import { stageModelsInForce } from '../reference/in-force.js';
import type { ApiContext } from './route-context.js';

/**
 * The Health screen's Claude models card: the list of models Claude last gave the factory's
 * credential, how its last refresh ended, and which stages' models are not on it or have a
 * newer one of their family on it. Refresh asks Claude now, which an operator may do: it
 * spends the credential's one short test turn.
 */
export function registerClaudeModelRoutes(app: FastifyInstance, api: Pick<ApiContext, 'models' | 'settings' | 'audit' | 'now'>): void {
  const view = async (): Promise<ClaudeModelsView> => {
    const [list, lastRefresh, levels] = await Promise.all([api.models.stored(), api.models.lastRefresh(), stageModelsInForce(api.settings)]);
    return claudeModelsView({ list, lastRefresh, levels, now: api.now(), defaultModel: DEFAULT_MODEL });
  };

  app.get('/api/claude-models', view);

  app.post('/api/claude-models/refresh', async (request, reply): Promise<ClaudeModelsView | FastifyReply> => {
    const result = await api.models.refresh('asked');
    if (!result.ran) {
      return reply.code(409).send({ error: result.why });
    }
    await api.audit.record({ actor: request.user!, action: 'claude-models.refresh', detail: { outcome: result.record.outcome, models: result.record.outcome === 'fetched' && result.list ? offeredIds(result.list.models).length : null } });
    return view();
  });
}
