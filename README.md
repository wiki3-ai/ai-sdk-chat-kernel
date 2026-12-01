# @wiki3-ai/ai-sdk-chat-kernel

AI SDK chat kernel for JupyterLite using Vercel AI SDK. This kernel supports multiple LLM providers including local browser-based AI and cloud providers like OpenAI, Anthropic, and Google.

## Installation

```bash
pip install ai-sdk-chat-kernel
```

Or for development:

```bash
pip install -e .
```

## Features

- **Separated Local AI Providers**: 
  - `browser-ai/core` - Chrome/Edge Prompt API (Gemini Nano, Phi-4 Mini)
  - `browser-ai/webllm` - WebLLM local inference with open-source models (WebGPU)
  - `browser-ai/transformers` - Transformers.js local inference with HuggingFace models
- **Smart Auto-Selection**: Automatically tries `browser-ai/core` → `browser-ai/webllm` → `browser-ai/transformers` with graceful fallback if initialization fails
- **Dynamic Model Listing**: Fetches available WebLLM models dynamically from `prebuiltAppConfig`
- **Model Filtering**: Filter by name pattern, low-resource, or VRAM requirements
- **Download Progress**: Shows model download progress during WebLLM model loading
- **Multi-Provider Support**: Works with OpenAI, Anthropic, Google, and other Vercel AI SDK providers
- **Flexible API Key Management**: Magic command arguments or JupyterLite settings
- **Tool Calling via MCP Packs**: Enable tool packs (e.g. Wikipedia `wiki-query`) with `%chat mcp enable <pack>`
- **Context Window Awareness**: Reads the model's context size and scales tool-result truncation to it; retries with a truncated prompt (or returns a partial answer) instead of failing on overflow
- **Configurable Tool-Call Steps**: `%chat steps <n>` sets how many tool-call iterations a single message may use (default 10)

## Usage

### Local AI Providers (Default)

By default, the kernel auto-selects a local AI provider with fallback:

1. **browser-ai/core** (preferred): Chrome/Edge browser AI using Gemini Nano or Phi-4 Mini
   - Requires enabling in `chrome://flags` or `edge://flags`
   - Model: `text` (only option)

2. **browser-ai/webllm** (first fallback): Local inference via WebGPU
   - Requires WebGPU-enabled browser
   - Many models available (Llama, Qwen, Phi, SmolLM, etc.)

3. **browser-ai/transformers** (second fallback): Local inference with Transformers.js
   - Works in modern browsers with WASM support
   - HuggingFace models (Qwen, Llama, Phi, SmolLM, etc.)

No API key needed!

```python
# Using Chrome/Edge Browser AI (if enabled)
%chat provider browser-ai/core
%chat model text
Hello! How are you?

# Or use WebLLM for local inference with open-source models
%chat provider browser-ai/webllm
%chat model SmolLM2-360M-Instruct-q4f16_1-MLC

# Or use Transformers.js for local inference with HuggingFace models
%chat provider browser-ai/transformers
%chat model HuggingFaceTB/SmolLM2-360M-Instruct
```

### Listing and Filtering Models

```python
# List all available providers
%chat list

# List WebLLM models
%chat list browser-ai/webllm

# List Transformers.js models
%chat list browser-ai/transformers

# Filter models by name pattern
%chat list browser-ai/webllm --filter llama

# Show only low-resource models (good for limited VRAM)
%chat list browser-ai/webllm --low-resource

# Combine filters
%chat list browser-ai/webllm --filter qwen --low-resource
```

Model listings show VRAM requirements (e.g., `[1500 MB]`) to help you choose.

### Using Cloud Providers

To use cloud providers like OpenAI, Anthropic, or Google:

**For Browser Environments (JupyterLite):**

API keys must be provided via magic commands:

```python
# Set provider with API key
%chat provider openai --key sk-proj-your-key-here

# Or set key separately
%chat provider openai
%chat key sk-proj-your-key-here

# Switch models (see available models with %chat list openai)
%chat model gpt-4o-mini
```

**For Server/Local Deployments:**

You can use environment variables:

```bash
export OPENAI_API_KEY="sk-proj-your-key-here"
export ANTHROPIC_API_KEY="sk-ant-your-key-here"
export GOOGLE_GENERATIVE_AI_API_KEY="your-key-here"
```

Or still use magic commands as shown above.

### Magic Commands

- `%chat provider <name>` - Set the provider (browser-ai/core, browser-ai/webllm, openai, etc.)
- `%chat model <name>` - Set the model (provider-specific)
- `%chat key <api-key>` - Set API key for current provider
- `%chat steps [n]` - Show or set the max tool-call iterations per message (1-50, default 10)
- `%chat list` - List available providers
- `%chat list <provider>` - List available models for a specific provider
- `%chat list <provider> --filter <pattern>` - Filter models by name pattern
- `%chat list <provider> --low-resource` - Show only low-resource models
- `%chat mcp` - MCP tool management (list / enable / disable / status)
- `%chat status` - Show current configuration, including context window and step limit
- `%chat help` - Show help message

### Tool Calling and Context Windows

Models can call tools when a tool pack is enabled:

```python
%chat mcp enable wiki-query   # Wikipedia search/fetch tools
%chat mcp status              # Show the enabled tools
%chat steps 15                # Allow up to 15 tool-call iterations
```

The kernel sizes its tool-result truncation from the model's context window, which it
reads from the model configuration:

| Provider | Context window |
|---|---|
| `browser-ai/webllm` | `context_window_size` from the model's `prebuiltAppConfig` overrides (4096 if absent) |
| `browser-ai/core` | 4096 tokens |
| Cloud providers | 128000 tokens |

If a prompt or a streamed response still exceeds the window, the kernel retries once with a
truncated prompt (no tools) and, if that happens mid-stream, returns the partial answer with a
warning instead of erroring. Use `%chat status` to see the active values.

### Supported Providers

- **browser-ai/core**: Chrome/Edge Prompt API (default, no API key needed)
  - Model: `text` (Gemini Nano or Phi-4 Mini depending on browser)
  - Requires flag enabled in browser settings
  
- **browser-ai/transformers**: Transformers.js local inference (first fallback, no API key needed)
  - HuggingFace models: Qwen2.5, Llama-3.2, Phi-3.5, SmolLM2, etc.
  - Use `%chat list browser-ai/transformers` to see available models
  - Works in modern browsers with WASM support
  
- **browser-ai/webllm**: WebLLM local inference (second fallback, no API key needed)
  - Many models: Llama-3.2, Qwen2.5, Phi-3.5, SmolLM2, etc.
  - Use `%chat list browser-ai/webllm` to see all available models
  - Requires WebGPU-enabled browser
  
- **openai**: OpenAI models (requires API key)
  - Default: `gpt-4o-mini` (economical, fast)
  - Available: gpt-4o, gpt-4-turbo, gpt-4, gpt-3.5-turbo
  
- **anthropic**: Anthropic models (requires API key)
  - Default: `claude-3-5-haiku-20241022` (economical, fast)
  - Available: claude-3-5-sonnet, claude-3-opus, etc.
  
- **google**: Google models (requires API key)
  - Default: `gemini-1.5-flash` (economical, fast)
  - Available: gemini-2.0-flash-exp, gemini-1.5-pro, etc.

Use `%chat list <provider>` to see all available models for each provider.

## Development

Node.js 22.12+, 24+, or 26+ is required to build and test the project.

```bash
# Install npm dependencies exactly as locked
npm ci

# Build the extension
npm run build

# Install in development mode
pip install -e .

# Tests
npm run test:unit          # Vitest (also type-checks)
npm run test:integration   # Playwright against a served JupyterLite site
```

See [`tests/README.md`](tests/README.md) for the integration-test setup.

### Dev Container

`.devcontainer/` builds on `quay.io/jupyter/minimal-notebook:lab-4.6.6` and adds Node.js
(>= 24), the Chromium system libraries needed by Playwright, and a browser download, so
both test suites run out of the box. Rebuild the container when bumping `@jupyterlab/*` or
`@jupyterlite/kernel` — the image tag and the pinned `jupyterlite` version must match them.

### Version Management

The version is managed in a single location: `pyproject.toml`. To update the version:

1. Edit the version in `pyproject.toml`
2. Run `npm run sync-version` (or just `npm run build` which includes this step)

The version will automatically sync to:
- `package.json` (via `sync-version` script)
- `ai_sdk_chat_kernel/__init__.py` (dynamically reads from `pyproject.toml`)

**Note:** Do not manually edit the version in `package.json` or `__init__.py` - it will be overwritten.
