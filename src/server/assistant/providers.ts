import Anthropic from '@anthropic-ai/sdk';
import type { AssistantTool } from './tools.js';

/** One tool call the model asked for. */
export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResult {
  id: string;
  name: string;
  content: string;
  isError: boolean;
}

export interface StepResult {
  /** The model's message, appended to the transcript exactly as it came back. */
  message: unknown;
  text: string;
  calls: ToolCall[];
  /** Why the model stopped, when it wasn't a normal end or a tool call. */
  problem?: 'refused' | 'too_long';
  /**
   * Tool calls left in the message that won't run, because the answer stopped (cut short or refused)
   * before the call was finished. Each still needs a result, or Claude refuses every later message.
   */
  unanswered?: ToolCall[];
}

/**
 * A chat provider works on its own native transcript (a JSON array), so nothing is lost between
 * turns: Claude's thinking blocks, for one, have to be passed back unchanged.
 */
export interface ChatProvider {
  name: 'anthropic' | 'ollama';
  userMessage(text: string, results?: ToolResult[]): unknown[];
  step(system: string, tools: AssistantTool[], transcript: unknown[]): Promise<StepResult>;
}

export class AssistantError extends Error {}

// ---------------- Claude ----------------

export function anthropicProvider(apiKey: string, model: string): ChatProvider {
  const client = new Anthropic({ apiKey, maxRetries: 2, timeout: 180_000 });
  // Opus and Sonnet can hand a declined request to another model by themselves; Haiku can't.
  const fallbacks = model === 'claude-haiku-5-5' ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const };
  return {
    name: 'anthropic',
    userMessage(text, results = []) {
      const content: Anthropic.Beta.BetaContentBlockParam[] = results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content, is_error: r.isError }));
      if (text) content.push({ type: 'text', text });
      return [{ role: 'user', content }];
    },
    async step(system, tools, transcript) {
      let res: Anthropic.Beta.BetaMessage;
      try {
        res = await client.beta.messages.create({
          model,
          max_tokens: 16000,
          ...fallbacks,
          output_config: { effort: 'medium' },
          cache_control: { type: 'ephemeral' },
          system,
          // A one-off answer (such as AI recommendations) has no tools to offer.
          ...(tools.length ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Beta.BetaTool.InputSchema })) } : {}),
          messages: transcript as Anthropic.Beta.BetaMessageParam[],
        });
      } catch (err) {
        if (err instanceof Anthropic.AuthenticationError) throw new AssistantError('The Anthropic API key was refused. An admin can check it in Settings → Assistant.');
        if (err instanceof Anthropic.RateLimitError) throw new AssistantError('Claude is busy or this API key hit its rate limit. Try again in a minute.');
        if (err instanceof Anthropic.APIError) throw new AssistantError(`Claude returned an error${err.status ? ` (${err.status})` : ''}: ${err.message}`);
        throw new AssistantError(`Couldn't reach Claude: ${(err as Error).message}`);
      }
      const text = res.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim();
      const uses = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input }));
      const calls = res.stop_reason === 'tool_use' ? uses : [];
      const unanswered = res.stop_reason === 'tool_use' ? [] : uses;
      const problem = res.stop_reason === 'refusal' ? 'refused' : res.stop_reason === 'max_tokens' ? 'too_long' : undefined;
      return { message: { role: 'assistant', content: res.content }, text, calls, problem, ...(unanswered.length ? { unanswered } : {}) };
    },
  };
}

// ---------------- Ollama ----------------

interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: { function: { name: string; arguments: unknown } }[];
  tool_name?: string;
}

export function ollamaProvider(baseUrl: string, model: string): ChatProvider {
  const url = `${baseUrl.replace(/\/+$/, '')}/api/chat`;
  return {
    name: 'ollama',
    userMessage(text, results = []) {
      const out: OllamaMessage[] = results.map((r) => ({ role: 'tool', tool_name: r.name, content: r.isError ? `Error: ${r.content}` : r.content }));
      if (text) out.push({ role: 'user', content: text });
      return out;
    },
    async step(system, tools, transcript) {
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model,
            stream: false,
            messages: [{ role: 'system', content: system }, ...(transcript as OllamaMessage[])],
            ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
          }),
          signal: AbortSignal.timeout(300_000),
        });
      } catch (err) {
        throw new AssistantError(`Couldn't reach Ollama at ${baseUrl}: ${(err as Error).message}`);
      }
      const data = (await res.json().catch(() => null)) as { message?: OllamaMessage; error?: string; done_reason?: string } | null;
      if (!res.ok || !data?.message) throw new AssistantError(`Ollama returned an error: ${data?.error ?? res.statusText}`);
      const message: OllamaMessage = { role: 'assistant', content: data.message.content ?? '', ...(data.message.tool_calls?.length ? { tool_calls: data.message.tool_calls } : {}) };
      const calls = (message.tool_calls ?? []).map((c, i) => ({
        id: `call_${Date.now().toString(36)}_${i}`,
        name: c.function.name,
        input: typeof c.function.arguments === 'string' ? safeJson(c.function.arguments) : c.function.arguments,
      }));
      // Some models think out loud in <think> tags; that isn't for the person reading.
      const text = message.content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      return { message, text, calls, problem: data.done_reason === 'length' ? 'too_long' : undefined };
    },
  };
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
