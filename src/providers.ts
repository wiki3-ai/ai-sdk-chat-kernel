// src/providers.ts
// Provider factory functions for AI SDK
// Supports browser-ai/core (Chrome/Edge Prompt API) and browser-ai/webllm (WebLLM) as separate providers

import { type LanguageModel } from 'ai';

// ============================================================================
// Types
// ============================================================================

export interface ModelInfo {
  id: string;
  displayName: string;
  vramMB?: number;
  lowResource?: boolean;
  provider: string;
}

export interface ModelAvailability {
  status: 'unavailable' | 'downloadable' | 'downloading' | 'available';
  reason?: string;
}

export interface ProviderSupport {
  supported: boolean;
  reason?: string;
}

export interface ProgressReport {
  progress: number; // 0-1
  text: string;
}

// ============================================================================
// Session-level caches (populated once per session)
// ============================================================================

let webllmModelsCache: ModelInfo[] | null = null;
let providerSupportCache: Map<string, ProviderSupport> = new Map();

/**
 * Clear all session caches (for testing or reset)
 */
export function clearProviderCaches(): void {
  webllmModelsCache = null;
  providerSupportCache.clear();
  console.debug('[providers] Cleared all caches');
}

// ============================================================================
// Shared WebLLM Engine Pool
// ============================================================================

/**
 * Shared WebLLM model instance with reference counting.
 * Multiple kernels can share the same model to save VRAM and loading time.
 */
interface SharedWebLLMInstance {
  model: LanguageModel;
  modelId: string;
  refCount: number;
  lastUsed: number;
}

// Global pool of shared WebLLM instances, keyed by model ID
const webllmInstancePool: Map<string, SharedWebLLMInstance> = new Map();

// Lock to prevent race conditions during model initialization
const webllmInitLocks: Map<string, Promise<SharedWebLLMInstance>> = new Map();

/**
 * Get or create a shared WebLLM instance for a model.
 * If another kernel is currently initializing this model, wait for it.
 */
async function getSharedWebLLMInstance(
  modelId: string,
  onProgress?: (report: ProgressReport) => void
): Promise<SharedWebLLMInstance> {
  // Check if already loaded
  const existing = webllmInstancePool.get(modelId);
  if (existing) {
    existing.refCount++;
    existing.lastUsed = Date.now();
    console.info(`[providers] Reusing shared WebLLM instance for ${modelId} (refCount: ${existing.refCount})`);
    return existing;
  }

  // Check if initialization is in progress
  const pendingInit = webllmInitLocks.get(modelId);
  if (pendingInit) {
    console.info(`[providers] Waiting for in-progress WebLLM initialization of ${modelId}...`);
    const instance = await pendingInit;
    instance.refCount++;
    instance.lastUsed = Date.now();
    console.info(`[providers] Reusing WebLLM instance after wait for ${modelId} (refCount: ${instance.refCount})`);
    return instance;
  }

  // Start new initialization
  console.info(`[providers] Initializing new shared WebLLM instance for ${modelId}...`);
  
  const initPromise = (async () => {
    const { webLLM } = await import('@browser-ai/web-llm');
    const model = webLLM(modelId);

    // Check availability and potentially download
    const availability = await model.availability();
    console.debug(`[providers] ${modelId} availability:`, availability);

    if (availability === 'unavailable') {
      throw new Error(`Model ${modelId} is unavailable - WebGPU may not be supported`);
    }

    if (availability === 'downloadable' || availability === 'downloading') {
      console.info(`[providers] Downloading model ${modelId}...`);
      if (onProgress) {
        onProgress({ progress: 0, text: `Downloading ${modelId}...` });
      }
      
      await model.createSessionWithProgress((report: any) => {
        const progress = typeof report === 'number' ? report : (report?.progress ?? 0);
        const text = typeof report === 'number' 
          ? `Downloading: ${Math.round(report * 100)}%`
          : (report?.text ?? `Downloading: ${Math.round(progress * 100)}%`);
        
        if (onProgress) {
          onProgress({ progress, text });
        }
      });
      
      if (onProgress) {
        onProgress({ progress: 1, text: 'Model ready' });
      }
    }

    const instance: SharedWebLLMInstance = {
      model: model as LanguageModel,
      modelId,
      refCount: 1,
      lastUsed: Date.now()
    };
    
    webllmInstancePool.set(modelId, instance);
    return instance;
  })();

  // Store the promise so other callers can wait
  webllmInitLocks.set(modelId, initPromise);
  
  try {
    const instance = await initPromise;
    return instance;
  } finally {
    // Remove the lock once initialization completes (success or failure)
    webllmInitLocks.delete(modelId);
  }
}

/**
 * Release a shared WebLLM instance.
 * When refCount reaches 0, the instance is kept cached but can be cleaned up.
 */
export function releaseWebLLMInstance(modelId: string): void {
  const instance = webllmInstancePool.get(modelId);
  if (!instance) {
    console.warn(`[providers] Attempted to release unknown WebLLM instance: ${modelId}`);
    return;
  }

  instance.refCount--;
  console.debug(`[providers] Released WebLLM instance ${modelId} (refCount: ${instance.refCount})`);
  
  // Don't immediately delete - keep cached for potential reuse
  // Could add a cleanup timer here if needed
  if (instance.refCount <= 0) {
    console.info(`[providers] WebLLM instance ${modelId} has no active users (keeping cached)`);
  }
}

/**
 * Clean up unused WebLLM instances (refCount <= 0).
 * Call this to free VRAM when models are no longer needed.
 */
export function cleanupUnusedWebLLMInstances(): number {
  let cleaned = 0;
  for (const [modelId, instance] of webllmInstancePool.entries()) {
    if (instance.refCount <= 0) {
      console.info(`[providers] Cleaning up unused WebLLM instance: ${modelId}`);
      webllmInstancePool.delete(modelId);
      cleaned++;
    }
  }
  if (cleaned > 0) {
    console.info(`[providers] Cleaned up ${cleaned} unused WebLLM instance(s)`);
  }
  return cleaned;
}

/**
 * Get info about shared WebLLM instances (for debugging/status)
 */
export function getWebLLMPoolStatus(): { modelId: string; refCount: number; lastUsed: Date }[] {
  return Array.from(webllmInstancePool.values()).map(instance => ({
    modelId: instance.modelId,
    refCount: instance.refCount,
    lastUsed: new Date(instance.lastUsed)
  }));
}

// ============================================================================
// Provider Support Detection
// ============================================================================

/**
 * Check if Chrome/Edge Browser AI Prompt API is available
 */
export async function isBuiltInAICoreSupported(): Promise<ProviderSupport> {
  const cached = providerSupportCache.get('browser-ai/core');
  if (cached) return cached;

  try {
    const { doesBrowserSupportBrowserAI } = await import('@browser-ai/core');
    const supported = doesBrowserSupportBrowserAI();
    const result: ProviderSupport = {
      supported,
      reason: supported ? undefined : 'Chrome/Edge Browser AI not available. Enable in chrome://flags or edge://flags'
    };
    providerSupportCache.set('browser-ai/core', result);
    console.debug('[providers] browser-ai/core support:', result);
    return result;
  } catch (error) {
    const result: ProviderSupport = {
      supported: false,
      reason: `Failed to check browser AI support: ${error}`
    };
    providerSupportCache.set('browser-ai/core', result);
    console.warn('[providers] browser-ai/core check failed:', error);
    return result;
  }
}

/**
 * Check if Transformers.js is available
 */
export async function isTransformersSupported(): Promise<ProviderSupport> {
  const cached = providerSupportCache.get('browser-ai/transformers');
  if (cached) return cached;

  try {
    const { doesBrowserSupportTransformersJS } = await import('@browser-ai/transformers-js');
    const supported = doesBrowserSupportTransformersJS();
    const result: ProviderSupport = {
      supported,
      reason: supported ? undefined : 'Transformers.js not available in this browser'
    };
    providerSupportCache.set('browser-ai/transformers', result);
    console.debug('[providers] browser-ai/transformers support:', result);
    return result;
  } catch (error) {
    const result: ProviderSupport = {
      supported: false,
      reason: `Failed to check Transformers support: ${error}`
    };
    providerSupportCache.set('browser-ai/transformers', result);
    console.warn('[providers] browser-ai/transformers check failed:', error);
    return result;
  }
}

/**
 * Check if WebLLM (WebGPU) is available
 */
export async function isWebLLMSupported(): Promise<ProviderSupport> {
  const cached = providerSupportCache.get('browser-ai/webllm');
  if (cached) return cached;

  try {
    const { doesBrowserSupportWebLLM } = await import('@browser-ai/web-llm');
    const supported = doesBrowserSupportWebLLM();
    const result: ProviderSupport = {
      supported,
      reason: supported ? undefined : 'WebGPU not available in this browser'
    };
    providerSupportCache.set('browser-ai/webllm', result);
    console.debug('[providers] browser-ai/webllm support:', result);
    return result;
  } catch (error) {
    const result: ProviderSupport = {
      supported: false,
      reason: `Failed to check WebLLM support: ${error}`
    };
    providerSupportCache.set('browser-ai/webllm', result);
    console.warn('[providers] browser-ai/webllm check failed:', error);
    return result;
  }
}

/**
 * Check if a provider is supported
 */
export async function checkProviderSupport(providerName: string): Promise<ProviderSupport> {
  switch (providerName) {
    case 'browser-ai/core':
      return await isBuiltInAICoreSupported();
    case 'browser-ai/transformers':
      return await isTransformersSupported();
    case 'browser-ai/webllm':
      return await isWebLLMSupported();
    case 'openai':
    case 'anthropic':
    case 'google':
      // Cloud providers are always "supported" - they just need API keys
      return { supported: true };
    default:
      return { supported: false, reason: `Unknown provider: ${providerName}` };
  }
}

/**
 * Auto-select the best available local provider
 * Returns 'browser-ai/core' if available, else 'browser-ai/webllm' if WebGPU available, else 'browser-ai/transformers', else null
 * Note: This only checks if the browser APIs are present, not if initialization will succeed.
 * Actual initialization may still fail and require fallback.
 */
export async function autoSelectLocalProvider(): Promise<string | null> {
  const coreSupport = await isBuiltInAICoreSupported();
  if (coreSupport.supported) {
    console.info('[providers] Auto-selected browser-ai/core');
    return 'browser-ai/core';
  }

  const webllmSupport = await isWebLLMSupported();
  if (webllmSupport.supported) {
    console.info('[providers] Auto-selected browser-ai/webllm (fallback from core)');
    return 'browser-ai/webllm';
  }

  const transformersSupport = await isTransformersSupported();
  if (transformersSupport.supported) {
    console.info('[providers] Auto-selected browser-ai/transformers (fallback from webllm)');
    return 'browser-ai/transformers';
  }

  console.warn('[providers] No local provider available');
  return null;
}

/**
 * Get the next fallback provider after a failed provider
 * Used when initialization fails even though browser support check passed
 */
export function getNextFallbackProvider(failedProvider: string): string | null {
  const fallbackOrder = ['browser-ai/core', 'browser-ai/webllm', 'browser-ai/transformers'];
  const currentIndex = fallbackOrder.indexOf(failedProvider);
  if (currentIndex >= 0 && currentIndex < fallbackOrder.length - 1) {
    return fallbackOrder[currentIndex + 1];
  }
  return null;
}

// ============================================================================
// Model Listing
// ============================================================================

/**
 * Get the context_window_size for a WebLLM model from prebuiltAppConfig.
 * Returns the value from the model's overrides, or 4096 as a fallback.
 */
export async function getWebLLMModelContextSize(modelId: string): Promise<number> {
  try {
    const { prebuiltAppConfig } = await import('@mlc-ai/web-llm');
    const record = prebuiltAppConfig.model_list.find((m: any) => m.model_id === modelId);
    if (record?.overrides?.context_window_size) {
      return record.overrides.context_window_size;
    }
  } catch (error) {
    console.warn('[providers] Failed to read context window size from prebuiltAppConfig:', error);
  }
  return 4096; // Default fallback
}

/**
 * Get all WebLLM models from prebuiltAppConfig (cached per session)
 */
export async function getWebLLMModels(): Promise<ModelInfo[]> {
  if (webllmModelsCache) {
    return webllmModelsCache;
  }

  try {
    // Import prebuiltAppConfig from @mlc-ai/web-llm (the underlying package)
    const { prebuiltAppConfig, ModelType } = await import('@mlc-ai/web-llm');

    // ModelType is a numeric enum (0 = LLM, 1 = embedding, 2 = VLM). Accept the
    // string form too, in case the library switches to string values.
    const isEmbedding = (m: any) =>
      m.model_type === ModelType?.embedding || m.model_type === 'embedding';

    const models: ModelInfo[] = prebuiltAppConfig.model_list
      .filter((m: any) => !isEmbedding(m))
      .map((m: any) => ({
        id: m.model_id,
        displayName: m.model_id,
        vramMB: m.vram_required_MB,
        lowResource: m.low_resource_required ?? false,
        provider: 'browser-ai/webllm'
      }));

    webllmModelsCache = models;
    console.info(`[providers] Loaded ${models.length} WebLLM models from prebuiltAppConfig`);
    return models;
  } catch (error) {
    console.error('[providers] Failed to load WebLLM models:', error);
    // Return minimal fallback list
    const fallback: ModelInfo[] = [
      { id: 'SmolLM2-360M-Instruct-q4f16_1-MLC', displayName: 'SmolLM2-360M-Instruct', vramMB: 500, lowResource: true, provider: 'browser-ai/webllm' },
      { id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC', displayName: 'Llama-3.2-1B-Instruct', vramMB: 1000, lowResource: true, provider: 'browser-ai/webllm' },
      { id: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC', displayName: 'Qwen2.5-0.5B-Instruct', vramMB: 600, lowResource: true, provider: 'browser-ai/webllm' },
    ];
    webllmModelsCache = fallback;
    return fallback;
  }
}

/**
 * Filter models by criteria
 */
export function filterModels(
  models: ModelInfo[],
  options: {
    namePattern?: string;
    lowResourceOnly?: boolean;
    maxVramMB?: number;
  } = {}
): ModelInfo[] {
  let filtered = models;

  if (options.namePattern) {
    const pattern = options.namePattern.toLowerCase();
    filtered = filtered.filter(m => 
      m.id.toLowerCase().includes(pattern) || 
      m.displayName.toLowerCase().includes(pattern)
    );
  }

  if (options.lowResourceOnly) {
    filtered = filtered.filter(m => m.lowResource === true);
  }

  if (options.maxVramMB !== undefined) {
    filtered = filtered.filter(m => !m.vramMB || m.vramMB <= options.maxVramMB!);
  }

  return filtered;
}

/**
 * Get available models for a provider
 */
export async function getProviderModels(
  providerName: string,
  filterOptions?: { namePattern?: string; lowResourceOnly?: boolean; maxVramMB?: number }
): Promise<ModelInfo[]> {
  try {
    let models: ModelInfo[];

    switch (providerName) {
      case 'browser-ai/core': {
        // Chrome/Edge browser AI has a single model
        models = [{
          id: 'text',
          displayName: 'Browser AI (Gemini Nano / Phi-4 Mini)',
          provider: 'browser-ai/core'
        }];
        break;
      }

      case 'browser-ai/transformers': {
        // Transformers.js supports many models from HuggingFace
        // List some common small models suitable for browser inference
        models = [
          { id: 'onnx-community/Qwen2.5-0.5B-Instruct', displayName: 'Qwen2.5 0.5B Instruct', provider: 'browser-ai/transformers' },
          { id: 'onnx-community/Llama-3.2-1B-Instruct', displayName: 'Llama 3.2 1B Instruct', provider: 'browser-ai/transformers' },
          { id: 'onnx-community/Phi-3.5-mini-instruct', displayName: 'Phi-3.5 Mini Instruct', provider: 'browser-ai/transformers' },
          { id: 'HuggingFaceTB/SmolLM2-360M-Instruct', displayName: 'SmolLM2 360M Instruct', provider: 'browser-ai/transformers' },
        ];
        break;
      }

      case 'browser-ai/webllm': {
        models = await getWebLLMModels();
        break;
      }

      case 'openai': {
        // OpenAI doesn't expose a model listing API, use curated list
        models = [
          { id: 'gpt-4o-mini', displayName: 'GPT-4o Mini', provider: 'openai' },
          { id: 'gpt-4o', displayName: 'GPT-4o', provider: 'openai' },
          { id: 'gpt-4-turbo', displayName: 'GPT-4 Turbo', provider: 'openai' },
          { id: 'gpt-4', displayName: 'GPT-4', provider: 'openai' },
          { id: 'gpt-3.5-turbo', displayName: 'GPT-3.5 Turbo', provider: 'openai' },
        ];
        break;
      }

      case 'anthropic': {
        models = [
          { id: 'claude-sonnet-4-20250514', displayName: 'Claude Sonnet 4', provider: 'anthropic' },
          { id: 'claude-3-5-sonnet-20241022', displayName: 'Claude 3.5 Sonnet', provider: 'anthropic' },
          { id: 'claude-3-5-haiku-20241022', displayName: 'Claude 3.5 Haiku', provider: 'anthropic' },
          { id: 'claude-3-opus-20240229', displayName: 'Claude 3 Opus', provider: 'anthropic' },
          { id: 'claude-3-haiku-20240307', displayName: 'Claude 3 Haiku', provider: 'anthropic' },
        ];
        break;
      }

      case 'google': {
        models = [
          { id: 'gemini-2.0-flash-exp', displayName: 'Gemini 2.0 Flash', provider: 'google' },
          { id: 'gemini-1.5-flash', displayName: 'Gemini 1.5 Flash', provider: 'google' },
          { id: 'gemini-1.5-flash-8b', displayName: 'Gemini 1.5 Flash 8B', provider: 'google' },
          { id: 'gemini-1.5-pro', displayName: 'Gemini 1.5 Pro', provider: 'google' },
        ];
        break;
      }

      default:
        console.warn(`[providers] Unknown provider: ${providerName}`);
        return [];
    }

    // Apply filters if provided
    if (filterOptions) {
      models = filterModels(models, filterOptions);
    }

    return models;
  } catch (error) {
    console.error(`[providers] Error getting models for ${providerName}:`, error);
    return [];
  }
}

/**
 * Get default model for a provider
 */
export async function getDefaultModel(providerName: string): Promise<string> {
  switch (providerName) {
    case 'browser-ai/core':
      return 'text'; // Single model for browser AI
    case 'browser-ai/transformers':
      return 'HuggingFaceTB/SmolLM2-360M-Instruct'; // Smallest efficient model
    case 'browser-ai/webllm': {
      // Return smallest low-resource model
      const models = await getWebLLMModels();
      const lowResource = models.filter(m => m.lowResource).sort((a, b) => (a.vramMB || 0) - (b.vramMB || 0));
      return lowResource[0]?.id || 'SmolLM2-360M-Instruct-q4f16_1-MLC';
    }
    case 'openai':
      return 'gpt-4o-mini';
    case 'anthropic':
      return 'claude-3-5-haiku-20241022';
    case 'google':
      return 'gemini-1.5-flash';
    default:
      return 'default';
  }
}

// ============================================================================
// Model Availability
// ============================================================================

/**
 * Check the availability status of a specific model
 */
export async function getModelAvailability(
  providerName: string,
  modelId: string
): Promise<ModelAvailability> {
  try {
    switch (providerName) {
      case 'browser-ai/core': {
        const { browserAI } = await import('@browser-ai/core');
        const model = browserAI();
        const status = await model.availability();
        return { status: status as ModelAvailability['status'] };
      }

      case 'browser-ai/transformers': {
        const { transformersJS } = await import('@browser-ai/transformers-js');
        const model = transformersJS(modelId);
        const status = await model.availability();
        return { status: status as ModelAvailability['status'] };
      }

      case 'browser-ai/webllm': {
        const { webLLM } = await import('@browser-ai/web-llm');
        const model = webLLM(modelId);
        const status = await model.availability();
        return { status: status as ModelAvailability['status'] };
      }

      case 'openai':
      case 'anthropic':
      case 'google':
        // Cloud providers are always "available" if you have an API key
        return { status: 'available' };

      default:
        return { status: 'unavailable', reason: `Unknown provider: ${providerName}` };
    }
  } catch (error) {
    console.error(`[providers] Error checking availability for ${providerName}/${modelId}:`, error);
    return { status: 'unavailable', reason: String(error) };
  }
}

// ============================================================================
// Provider/Model Creation
// ============================================================================

/**
 * Create a browser-ai/core provider instance
 */
export async function createBuiltInAICoreProvider(
  onProgress?: (report: ProgressReport) => void
): Promise<LanguageModel> {
  console.info('[providers] Creating browser-ai/core provider');
  
  const support = await isBuiltInAICoreSupported();
  if (!support.supported) {
    throw new Error(`browser-ai/core not available: ${support.reason}`);
  }

  const { browserAI } = await import('@browser-ai/core');
  const model = browserAI();

  // Check availability and potentially download
  const availability = await model.availability();
  console.debug('[providers] browser-ai/core availability:', availability);

  if (availability === 'unavailable') {
    throw new Error('Browser AI model is unavailable in this browser');
  }

  if (availability === 'downloadable' || availability === 'downloading') {
    console.info('[providers] Downloading browser AI model...');
    if (onProgress) {
      onProgress({ progress: 0, text: 'Downloading browser AI model...' });
    }
    
    await model.createSessionWithProgress((progress: number) => {
      if (onProgress) {
        onProgress({ progress, text: `Downloading: ${Math.round(progress * 100)}%` });
      }
    });
    
    if (onProgress) {
      onProgress({ progress: 1, text: 'Model ready' });
    }
  }

  return model as LanguageModel;
}

/**
 * Create a browser-ai/transformers provider instance
 */
export async function createTransformersProvider(
  modelId: string,
  onProgress?: (report: ProgressReport) => void
): Promise<LanguageModel> {
  console.info(`[providers] Creating browser-ai/transformers provider with model: ${modelId}`);
  
  const support = await isTransformersSupported();
  if (!support.supported) {
    throw new Error(`browser-ai/transformers not available: ${support.reason}`);
  }

  const { transformersJS } = await import('@browser-ai/transformers-js');
  const model = transformersJS(modelId);

  // Check availability and potentially download
  const availability = await model.availability();
  console.debug(`[providers] ${modelId} availability:`, availability);

  if (availability === 'unavailable') {
    throw new Error(`Model ${modelId} is unavailable`);
  }

  if (availability === 'downloadable') {
    console.info(`[providers] Downloading model ${modelId}...`);
    if (onProgress) {
      onProgress({ progress: 0, text: `Downloading ${modelId}...` });
    }
    
    await model.createSessionWithProgress((report: any) => {
      const progress = typeof report === 'number' ? report : (report?.progress ?? 0);
      const text = typeof report === 'number' 
        ? `Downloading: ${Math.round(report * 100)}%`
        : (report?.text ?? `Downloading: ${Math.round(progress * 100)}%`);
      
      if (onProgress) {
        onProgress({ progress, text });
      }
    });
    
    if (onProgress) {
      onProgress({ progress: 1, text: 'Model ready' });
    }
  }

  return model as LanguageModel;
}

/**
 * Create a browser-ai/webllm provider instance.
 * Uses shared engine pool to avoid loading the same model multiple times.
 * Returns the model ID so the caller can release it later.
 */
export async function createWebLLMProvider(
  modelId: string,
  onProgress?: (report: ProgressReport) => void
): Promise<{ model: LanguageModel; modelId: string }> {
  console.info(`[providers] Creating browser-ai/webllm provider with model: ${modelId}`);
  
  const support = await isWebLLMSupported();
  if (!support.supported) {
    throw new Error(`browser-ai/webllm not available: ${support.reason}`);
  }

  // Use shared instance pool
  const instance = await getSharedWebLLMInstance(modelId, onProgress);
  
  return { model: instance.model, modelId: instance.modelId };
}

/**
 * Result from creating a provider, includes cleanup info for shared resources
 */
export interface ProviderInstance {
  model: LanguageModel;
  // For WebLLM: the model ID to release when done
  webllmModelId?: string;
}

/**
 * Create a provider instance dynamically
 */
export async function createProvider(
  providerName: string,
  modelName: string,
  apiKey?: string,
  onProgress?: (report: ProgressReport) => void
): Promise<ProviderInstance> {
  console.info(`[providers] Creating provider: ${providerName}, model: ${modelName}`);
  
  try {
    switch (providerName) {
      case 'browser-ai/core':
        return { model: await createBuiltInAICoreProvider(onProgress) };

      case 'browser-ai/transformers':
        return { model: await createTransformersProvider(modelName, onProgress) };

      case 'browser-ai/webllm': {
        const result = await createWebLLMProvider(modelName, onProgress);
        return { model: result.model, webllmModelId: result.modelId };
      }

      case 'openai': {
        const { createOpenAI } = await import('@ai-sdk/openai');
        const provider = createOpenAI({ apiKey: apiKey ?? undefined });
        return { model: provider.chat(modelName) as LanguageModel };
      }

      case 'anthropic': {
        const { createAnthropic } = await import('@ai-sdk/anthropic');
        const provider = createAnthropic({ apiKey: apiKey ?? undefined });
        return { model: provider(modelName) as LanguageModel };
      }

      case 'google': {
        const { createGoogleGenerativeAI } = await import('@ai-sdk/google');
        const provider = createGoogleGenerativeAI({ apiKey: apiKey ?? undefined });
        return { model: provider(modelName) as LanguageModel };
      }

      default:
        throw new Error(`Unknown provider: ${providerName}. Supported: browser-ai/core, browser-ai/transformers, browser-ai/webllm, openai, anthropic, google`);
    }
  } catch (error: any) {
    console.error(`[providers] Failed to create provider ${providerName}:`, error);
    throw error;
  }
}

// ============================================================================
// Utility functions
// ============================================================================

/**
 * Format model info for display
 */
export function formatModelInfo(model: ModelInfo): string {
  let info = model.id;
  const parts: string[] = [];
  
  if (model.vramMB) {
    parts.push(`${Math.round(model.vramMB)}MB VRAM`);
  }
  if (model.lowResource) {
    parts.push('low-resource');
  }
  
  if (parts.length > 0) {
    info += ` (${parts.join(', ')})`;
  }
  
  return info;
}

/**
 * Get all supported provider names
 */
export function getAllProviderNames(): string[] {
  return ['browser-ai/core', 'browser-ai/transformers', 'browser-ai/webllm', 'openai', 'anthropic', 'google'];
}
