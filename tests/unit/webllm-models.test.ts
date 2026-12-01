/**
 * Unit tests for the WebLLM model listing.
 *
 * Verifies that `getWebLLMModels()` mirrors `prebuiltAppConfig.model_list`
 * minus embedding models (those cannot be used for chat). The WebLLM
 * `ModelType` enum is numeric (0 = LLM, 1 = embedding, 2 = VLM), so filtering
 * on a string value silently does nothing.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { prebuiltAppConfig, ModelType } from '@mlc-ai/web-llm';
import { getWebLLMModels, clearProviderCaches } from '../../src/providers';

function allIds(): string[] {
  return prebuiltAppConfig.model_list.map((m: any) => m.model_id as string);
}

function embeddingIds(): string[] {
  return prebuiltAppConfig.model_list
    .filter((m: any) => m.model_type === ModelType.embedding)
    .map((m: any) => m.model_id as string);
}

describe('getWebLLMModels', () => {
  beforeEach(() => {
    clearProviderCaches();
  });

  it('lists every non-embedding model from prebuiltAppConfig', async () => {
    const models = await getWebLLMModels();
    const expected = allIds().filter((id) => !embeddingIds().includes(id));

    expect(models.map((m) => m.id).sort()).toEqual(expected.sort());
  });

  it('does not offer embedding models as chat models', async () => {
    const ids = (await getWebLLMModels()).map((m) => m.id);
    const embeddings = embeddingIds();

    // Guard: the installed @mlc-ai/web-llm must still ship embedding models,
    // otherwise this test would pass vacuously.
    expect(embeddings.length).toBeGreaterThan(0);
    for (const id of embeddings) {
      expect(ids).not.toContain(id);
    }
  });

  it('maps model metadata for the chat UI', async () => {
    const models = await getWebLLMModels();

    expect(models.length).toBeGreaterThan(0);
    for (const model of models) {
      expect(model.provider).toBe('browser-ai/webllm');
      expect(model.displayName).toBe(model.id);
      expect(model.lowResource).toBeTypeOf('boolean');
    }
  });
});
