import { liveModel, providerById, type ProviderId, type Wire } from "@/lib/kiln/catalog";
import { anthropicTools, geminiTools, openaiTools, settleTools, supportsTools, type ToolCall } from "@/lib/kiln/tools";

export type ChatImage = { mime: string; data: string };

export type ChatTurn = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  images?: ChatImage[];
  toolCalls?: ToolCall[];
  toolCallId?: string;
  name?: string;
};

const PROVIDER_IDS = new Set<ProviderId>([
  "groq",
  "deepseek",
  "google",
  "openai",
  "anthropic",
  "xai",
  "mistral",
  "openrouter",
  "custom",
]);

const MODEL_RE = /^[A-Za-z0-9_.:/+@-]{1,160}$/;

export function asProvider(value: unknown): ProviderId {
  if (typeof value === "string" && PROVIDER_IDS.has(value as ProviderId)) return value as ProviderId;
  throw new Error("Choose a provider from the list.");
}

export function asModel(value: unknown): string {
  if (typeof value !== "string" || !MODEL_RE.test(value.trim())) {
    throw new Error("That model id is not valid.");
  }
  return value.trim();
}

export function asKey(value: unknown): string {
  if (typeof value !== "string") throw new Error("Add an API key for this provider.");
  const key = value.trim();
  if (key.length < 8 || key.length > 400) throw new Error("Add an API key for this provider.");
  return key;
}

function scrub(message: string, secret: string): string {
  const clean = message.replace(/\s+/g, " ").trim().slice(0, 500);
  if (!secret) return clean || "The provider returned an error.";
  return (clean || "The provider returned an error.").split(secret).join("…");
}

async function errorText(res: Response, secret: string): Promise<string> {
  let raw = "";
  try {
    raw = await res.text();
  } catch {
    raw = res.statusText;
  }
  try {
    const json = JSON.parse(raw) as {
      error?: { message?: string } | string;
      message?: string;
    };
    const nested = typeof json.error === "string" ? json.error : json.error?.message;
    return plainError(scrub(nested || json.message || raw, secret));
  } catch {
    return plainError(scrub(raw || `Request failed (${res.status})`, secret));
  }
}

function plainError(message: string): string {
  if (/thought_signature|thoughtSignature/i.test(message)) return "The model couldn't continue after that device request. Try it once more.";
  if (/high demand|overloaded|try again later/i.test(message)) return "That model is busy right now. Try again in a moment.";
  return message;
}

function assertPublicHttps(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("Enter a full https endpoint, like https://api.example.com/v1");
  }
  if (url.protocol !== "https:") throw new Error("Custom endpoints must use https.");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)
  ) {
    throw new Error("That address is not allowed. Use a public https API.");
  }
  return url;
}

function modelsUrl(provider: ProviderId, customBase: string | undefined): string {
  if (provider === "custom") {
    const url = assertPublicHttps(customBase || "");
    const path = url.pathname.replace(/\/$/, "").replace(/\/chat\/completions$/, "");
    url.pathname = `${path}/models`.replace(/\/{2,}/g, "/");
    url.search = "";
    return url.toString();
  }
  if (provider === "google") return "https://generativelanguage.googleapis.com/v1beta/models";
  if (provider === "anthropic") return "https://api.anthropic.com/v1/models";
  if (provider === "openrouter") return "https://openrouter.ai/api/v1/key";
  if (provider === "deepseek") return "https://api.deepseek.com/models";
  const info = providerById(provider);
  if (!info.base) throw new Error("This provider has no key check.");
  return `${info.base}/models`;
}

export async function checkProviderKey(provider: ProviderId, apiKey: string, customBase?: string): Promise<void> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (provider === "google") headers["x-goog-api-key"] = apiKey;
  else if (provider === "anthropic") {
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetch(modelsUrl(provider, customBase), { headers });
  if (!res.ok) throw new Error(await errorText(res, apiKey));
}

function chatUrl(provider: ProviderId, customBase: string | undefined): string {
  if (provider === "custom") {
    const url = assertPublicHttps(customBase || "");
    const path = url.pathname.replace(/\/$/, "");
    if (path.endsWith("/chat/completions")) return url.toString();
    url.pathname = `${path}/chat/completions`.replace(/\/{2,}/g, "/");
    return url.toString();
  }
  const info = providerById(provider);
  if (!info.base) throw new Error("This provider is not OpenAI-compatible.");
  if (provider === "deepseek") return `${info.base}/chat/completions`;
  return `${info.base}/chat/completions`;
}

function splitSystem(messages: ChatTurn[]): { system: string; turns: ChatTurn[] } {
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content.trim())
    .filter(Boolean)
    .join("\n\n");
  const turns = messages.filter((message) => {
    if (message.role === "system") return false;
    if (message.role === "tool" || message.toolCalls?.length) return true;
    return message.content.trim().length > 0 || !!message.images?.length;
  });
  return { system, turns };
}

type Emit = (text: string) => void;
type ToolAcc = { id: string; name: string; arguments: string; signature?: string };

const IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

function parseImages(value: unknown): ChatImage[] {
  if (!Array.isArray(value)) return [];
  const images: ChatImage[] = [];
  let total = 0;
  for (const item of value) {
    if (images.length >= 3 || !item || typeof item !== "object") continue;
    const mime = (item as { mime?: unknown }).mime;
    const raw = (item as { data?: unknown }).data;
    if (typeof mime !== "string" || !IMAGE_MIME.has(mime) || typeof raw !== "string") continue;
    const comma = raw.indexOf(",");
    const payload = (raw.startsWith("data:") && comma >= 0 ? raw.slice(comma + 1) : raw).replace(/\s/g, "");
    if (!/^[A-Za-z0-9+/]+=*$/.test(payload) || payload.length < 32 || payload.length > 320_000) continue;
    if (total + payload.length > 420_000) break;
    total += payload.length;
    images.push({ mime, data: payload });
  }
  return images;
}

function openaiContent(turn: ChatTurn): string | Record<string, unknown>[] {
  if (turn.role !== "user" || !turn.images?.length) return turn.content;
  return [
    { type: "text", text: turn.content || "Look at the attached image." },
    ...turn.images.map((img) => ({
      type: "image_url",
      image_url: { url: `data:${img.mime};base64,${img.data}` },
    })),
  ];
}

function anthropicContent(turn: ChatTurn): string | Record<string, unknown>[] {
  if (turn.role !== "user" || !turn.images?.length) return turn.content;
  return [
    ...turn.images.map((img) => ({
      type: "image",
      source: { type: "base64", media_type: img.mime, data: img.data },
    })),
    { type: "text", text: turn.content || "Look at the attached image." },
  ];
}

type GeminiPart = { text: string } | { inlineData: { mimeType: string; data: string } };

function geminiParts(turn: ChatTurn): GeminiPart[] {
  const parts: GeminiPart[] = [];
  const text = turn.content || (turn.images?.length ? "Look at the attached image." : "");
  if (text) parts.push({ text });
  if (turn.role === "user") {
    for (const img of turn.images ?? []) parts.push({ inlineData: { mimeType: img.mime, data: img.data } });
  }
  return parts.length ? parts : [{ text: " " }];
}

async function readUpstream(res: Response, secret: string, onDelta: Emit, wire: Wire, collect: boolean): Promise<ToolCall[]> {
  const found = new Map<number, ToolAcc>();
  if (!res.ok) throw new Error(await errorText(res, secret));
  if (!res.body) throw new Error("The provider returned an empty response.");
  const ctype = res.headers.get("content-type") || "";
  if (ctype.includes("application/json") && !ctype.includes("text/event-stream")) {
    const json = (await res.json()) as Record<string, unknown>;
    const text = textFromJson(json, wire);
    if (text) onDelta(text);
    if (collect) absorbTools(json, wire, found);
    return settleTools(found);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let reasoning = "";
  let emitted = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        const json = JSON.parse(data) as Record<string, unknown>;
        const piece = deltaFromJson(json, wire);
        if (piece.reasoning) reasoning += piece.reasoning;
        if (piece.text) {
          emitted = true;
          onDelta(piece.text);
        }
        if (collect) absorbTools(json, wire, found);
      } catch {
      }
    }
  }
  if (!emitted && reasoning.trim()) onDelta(reasoning.slice(0, 4000));
  return settleTools(found);
}

function textFromJson(json: Record<string, unknown>, wire: Wire): string {
  if (wire === "anthropic") {
    const content = json.content;
    if (!Array.isArray(content)) return "";
    return content
      .map((part) => {
        if (!part || typeof part !== "object") return "";
        const text = (part as { text?: unknown }).text;
        return typeof text === "string" ? text : "";
      })
      .join("");
  }
  if (wire === "gemini") {
    return geminiText(json);
  }
  const choices = json.choices;
  if (!Array.isArray(choices) || !choices[0] || typeof choices[0] !== "object") return "";
  const message = (choices[0] as { message?: { content?: unknown } }).message;
  return typeof message?.content === "string" ? message.content : "";
}

function deltaFromJson(json: Record<string, unknown>, wire: Wire): { text: string; reasoning: string } {
  if (wire === "anthropic") {
    const type = json.type;
    if (type === "content_block_delta") {
      const delta = json.delta as { type?: string; text?: string } | undefined;
      if (delta?.type === "text_delta" && delta.text) return { text: delta.text, reasoning: "" };
    }
    return { text: "", reasoning: "" };
  }
  if (wire === "gemini") {
    return { text: geminiText(json), reasoning: "" };
  }
  const choices = json.choices;
  if (!Array.isArray(choices) || !choices[0] || typeof choices[0] !== "object") {
    return { text: "", reasoning: "" };
  }
  const delta = (choices[0] as { delta?: { content?: unknown; reasoning_content?: unknown } }).delta;
  const text = typeof delta?.content === "string" ? delta.content : "";
  const reasoning = typeof delta?.reasoning_content === "string" ? delta.reasoning_content : "";
  return { text, reasoning };
}

function geminiText(json: Record<string, unknown>): string {
  const candidates = json.candidates;
  if (!Array.isArray(candidates) || !candidates[0] || typeof candidates[0] !== "object") return "";
  const content = (candidates[0] as { content?: { parts?: unknown } }).content;
  const parts = content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .map((part) => {
      if (!part || typeof part !== "object") return "";
      const record = part as { text?: unknown; thought?: unknown; functionCall?: unknown };
      if (record.thought === true || record.functionCall) return "";
      return typeof record.text === "string" ? record.text : "";
    })
    .join("");
}

function keptSignature(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (text.length < 8 || text.length > 80_000) return "";
  if (/[\u0000-\u001f]/.test(text)) return "";
  return text;
}

function partSignature(part: Record<string, unknown>): string {
  return keptSignature(part.thoughtSignature ?? part.thought_signature);
}

function absorbTools(json: Record<string, unknown>, wire: Wire, found: Map<number, ToolAcc>) {
  if (wire === "anthropic") {
    const type = json.type;
    if (type === "content_block_start") {
      const block = json.content_block as { type?: string; id?: string; name?: string } | undefined;
      const index = typeof json.index === "number" ? json.index : found.size;
      if (block?.type === "tool_use" && typeof block.name === "string") {
        found.set(index, { id: typeof block.id === "string" ? block.id : "", name: block.name, arguments: "" });
      }
    }
    if (type === "content_block_delta") {
      const delta = json.delta as { type?: string; partial_json?: string } | undefined;
      const index = typeof json.index === "number" ? json.index : 0;
      if (delta?.type === "input_json_delta" && delta.partial_json && found.has(index)) {
        const item = found.get(index);
        if (item && item.arguments.length < 2000) item.arguments += delta.partial_json;
      }
    }
    const content = json.content;
    if (Array.isArray(content)) {
      content.forEach((part, index) => {
        if (!part || typeof part !== "object") return;
        const block = part as { type?: string; id?: string; name?: string; input?: unknown };
        if (block.type !== "tool_use" || typeof block.name !== "string") return;
        found.set(index, {
          id: typeof block.id === "string" ? block.id : "",
          name: block.name,
          arguments: JSON.stringify(block.input ?? {}).slice(0, 2000),
        });
      });
    }
    return;
  }
  if (wire === "gemini") {
    const candidates = json.candidates;
    if (!Array.isArray(candidates) || !candidates[0] || typeof candidates[0] !== "object") return;
    const parts = (candidates[0] as { content?: { parts?: unknown } }).content?.parts;
    if (!Array.isArray(parts)) return;
    parts.forEach((part, index) => {
      if (!part || typeof part !== "object") return;
      const record = part as Record<string, unknown>;
      const signature = partSignature(record);
      const call = record.functionCall as { name?: string; args?: unknown } | undefined;
      if (call && typeof call.name === "string") {
        const current = found.get(index) ?? { id: "", name: "", arguments: "" };
        current.name = call.name.slice(0, 80);
        if (!current.arguments) current.arguments = JSON.stringify(call.args ?? {}).slice(0, 2000);
        if (signature) current.signature = signature;
        found.set(index, current);
        return;
      }
      if (!signature) return;
      const keys = [...found.keys()].sort((a, b) => a - b);
      for (const key of keys) {
        const item = found.get(key);
        if (item && !item.signature) {
          item.signature = signature;
          break;
        }
      }
    });
    return;
  }
  const choice = Array.isArray(json.choices) ? json.choices[0] : undefined;
  if (!choice || typeof choice !== "object") return;
  const message = (choice as { message?: { tool_calls?: unknown } }).message;
  const delta = (choice as { delta?: { tool_calls?: unknown } }).delta;
  const listed = message?.tool_calls ?? delta?.tool_calls;
  if (!Array.isArray(listed)) return;
  for (const item of listed) {
    if (!item || typeof item !== "object") continue;
    const call = item as {
      index?: number;
      id?: string;
      thought_signature?: unknown;
      extra_content?: { google?: { thought_signature?: unknown } };
      function?: { name?: string; arguments?: string; thought_signature?: unknown };
    };
    const index = typeof call.index === "number" ? call.index : found.size;
    const current = found.get(index) ?? { id: "", name: "", arguments: "" };
    if (typeof call.id === "string" && call.id) current.id = call.id;
    if (typeof call.function?.name === "string") current.name += call.function.name;
    if (typeof call.function?.arguments === "string" && current.arguments.length < 2000) current.arguments += call.function.arguments;
    const signature = keptSignature(
      call.extra_content?.google?.thought_signature ?? call.thought_signature ?? call.function?.thought_signature,
    );
    if (signature) current.signature = signature;
    found.set(index, current);
  }
}

function sseResponse(run: (send: (payload: Record<string, unknown>) => void) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (payload: Record<string, unknown>) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      };
      try {
        await run(send);
        send({ done: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : "The request failed.";
        send({ error: message });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

function busyUpstream(status: number, body: string): boolean {
  return status === 429 || status === 503 || /high demand|overloaded|unavailable|try again later/i.test(body);
}

export function streamChat(
  input: {
    provider: ProviderId;
    model: string;
    apiKey: string;
    messages: ChatTurn[];
    temperature: number;
    customBase?: string;
    probe?: boolean;
    origin?: string;
    tools?: boolean;
  },
  signal?: AbortSignal,
): Response {
  const model = liveModel(input.model);
  let next = model === input.model ? input : { ...input, model };
  if (next.tools && !supportsTools(next.provider)) next = { ...next, tools: false };
  return sseResponse(async (send) => {
    const wire = providerById(next.provider).wire;
    const maxTokens = next.probe ? 32 : 2048;
    let omitTemperature = wire === "openai" && next.provider === "openai";
    let useTools = next.tools === true;
    const call = async (dropTemperature: boolean, withTools: boolean) => {
      const payload = { ...next, tools: withTools };
      if (wire === "anthropic") return anthropicRequest(payload, maxTokens, signal);
      if (wire === "gemini") return geminiRequest(payload, maxTokens, dropTemperature, signal);
      return openaiRequest(payload, maxTokens, dropTemperature || omitTemperature, signal);
    };
    let res = await call(false, useTools);
    if (!res.ok && !next.probe && !signal?.aborted) {
      let err = await res.clone().text();
      if (busyUpstream(res.status, err)) {
        await pause(700, signal);
        if (!signal?.aborted) {
          res = await call(false, useTools);
          if (!res.ok) err = await res.clone().text();
        }
      }
      if (!res.ok && useTools && /tool|function/i.test(err) && !/thought_signature|thoughtSignature/i.test(err)) {
        useTools = false;
        res = await call(false, false);
        if (!res.ok) err = await res.clone().text();
      }
      if (!res.ok && /temperature|max_tokens|max_completion_tokens/i.test(err)) {
        omitTemperature = true;
        res = await call(true, useTools);
      }
    }
    const tools = await readUpstream(res, next.apiKey, (text) => send({ d: text }), wire, useTools);
    for (const tool of tools) send({ t: tool });
  });
}

function openaiMessage(message: ChatTurn, model: string, provider: ProviderId): Record<string, unknown> {
  if (message.role === "tool") {
    return { role: "tool", tool_call_id: message.toolCallId || "", content: message.content.slice(0, 6000) };
  }
  if (message.toolCalls?.length) {
    const gemini = provider === "openrouter" && /gemini/i.test(model);
    return {
      role: "assistant",
      content: message.content || "",
      tool_calls: message.toolCalls.map((call) => {
        const entry: Record<string, unknown> = {
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: call.arguments || "{}" },
        };
        if (gemini && call.signature) entry.extra_content = { google: { thought_signature: call.signature } };
        return entry;
      }),
    };
  }
  return { role: message.role, content: openaiContent(message) };
}

function anthropicMessages(turns: ChatTurn[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const turn of turns) {
    if (turn.role === "tool") {
      const block = { type: "tool_result", tool_use_id: turn.toolCallId || "", content: turn.content.slice(0, 6000) };
      const last = out[out.length - 1];
      if (last?.role === "user" && Array.isArray(last.content)) (last.content as unknown[]).push(block);
      else out.push({ role: "user", content: [block] });
      continue;
    }
    if (turn.role === "assistant" && turn.toolCalls?.length) {
      const content: Record<string, unknown>[] = [];
      if (turn.content.trim()) content.push({ type: "text", text: turn.content });
      for (const call of turn.toolCalls) {
        let input: unknown = {};
        try {
          input = JSON.parse(call.arguments || "{}");
        } catch {
          input = {};
        }
        content.push({ type: "tool_use", id: call.id, name: call.name, input });
      }
      out.push({ role: "assistant", content });
      continue;
    }
    if (turn.role !== "user" && turn.role !== "assistant") continue;
    const content = anthropicContent(turn);
    const last = out[out.length - 1];
    if (turn.role === "user" && last?.role === "user") {
      const blocks = Array.isArray(last.content) ? (last.content as unknown[]) : [{ type: "text", text: String(last.content ?? "") }];
      if (Array.isArray(content)) blocks.push(...content);
      else blocks.push({ type: "text", text: content });
      last.content = blocks;
      continue;
    }
    out.push({ role: turn.role, content });
  }
  return out;
}

function geminiContents(turns: ChatTurn[]): { role: string; parts: Record<string, unknown>[] }[] {
  const contents: { role: string; parts: Record<string, unknown>[] }[] = [];
  for (const turn of turns) {
    if (turn.role === "tool") {
      let response: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(turn.content) as unknown;
        response = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { result: turn.content };
      } catch {
        response = { result: turn.content.slice(0, 6000) };
      }
      const part = { functionResponse: { name: turn.name || "tool", response } };
      const last = contents[contents.length - 1];
      if (last?.role === "user" && last.parts.every((item) => "functionResponse" in item)) last.parts.push(part);
      else contents.push({ role: "user", parts: [part] });
      continue;
    }
    if (turn.role === "assistant" && turn.toolCalls?.length) {
      const parts: Record<string, unknown>[] = [];
      if (turn.content.trim()) parts.push({ text: turn.content });
      let signed = false;
      for (const call of turn.toolCalls) {
        let args: unknown = {};
        try {
          args = JSON.parse(call.arguments || "{}");
        } catch {
          args = {};
        }
        const part: Record<string, unknown> = { functionCall: { name: call.name, args } };
        if (!signed) {
          part.thoughtSignature = call.signature || "skip_thought_signature_validator";
          signed = true;
        } else if (call.signature) {
          part.thoughtSignature = call.signature;
        }
        parts.push(part);
      }
      contents.push({ role: "model", parts });
      continue;
    }
    if (turn.role !== "user" && turn.role !== "assistant") continue;
    const role = turn.role === "assistant" ? "model" : "user";
    const parts = geminiParts(turn) as Record<string, unknown>[];
    const last = contents[contents.length - 1];
    const lastIsTool = !!last?.parts.some((part) => "functionResponse" in part);
    if (last && last.role === role && !turn.toolCalls?.length && !lastIsTool) last.parts.push(...parts);
    else contents.push({ role, parts });
  }
  return contents.length ? contents : [{ role: "user", parts: [{ text: " " }] }];
}

async function openaiRequest(
  input: {
    provider: ProviderId;
    model: string;
    apiKey: string;
    messages: ChatTurn[];
    temperature: number;
    customBase?: string;
    origin?: string;
    tools?: boolean;
  },
  maxTokens: number,
  dropTemperature: boolean,
  signal?: AbortSignal,
): Promise<Response> {
  const body: Record<string, unknown> = {
    model: input.model,
    messages: input.messages.map((message) => openaiMessage(message, input.model, input.provider)),
    stream: true,
  };
  if (input.tools) {
    body.tools = openaiTools();
    body.tool_choice = "auto";
  }
  if (input.provider === "openai") body.max_completion_tokens = maxTokens;
  else body.max_tokens = maxTokens;
  if (!dropTemperature) body.temperature = input.temperature;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${input.apiKey}`,
    "Content-Type": "application/json",
  };
  if (input.provider === "openrouter") {
    headers["HTTP-Referer"] = input.origin || "https://kiln.app";
    headers["X-Title"] = "Kiln";
  }
  return fetch(chatUrl(input.provider, input.customBase), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal,
  });
}

async function anthropicRequest(
  input: { model: string; apiKey: string; messages: ChatTurn[]; tools?: boolean },
  maxTokens: number,
  signal?: AbortSignal,
): Promise<Response> {
  const { system, turns } = splitSystem(input.messages);
  const body: Record<string, unknown> = {
    model: input.model,
    max_tokens: maxTokens,
    stream: true,
    messages: anthropicMessages(turns),
  };
  if (system) body.system = system;
  if (input.tools) body.tools = anthropicTools();
  return fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": input.apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal,
  });
}

async function geminiRequest(
  input: { model: string; apiKey: string; messages: ChatTurn[]; temperature: number; tools?: boolean },
  maxTokens: number,
  dropTemperature: boolean,
  signal?: AbortSignal,
): Promise<Response> {
  const { system, turns } = splitSystem(input.messages);
  const contents = geminiContents(turns);
  const body: Record<string, unknown> = {
    contents,
    generationConfig: {
      maxOutputTokens: maxTokens,
      ...(dropTemperature ? {} : { temperature: input.temperature }),
    },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  if (input.tools) body.tools = geminiTools();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(input.model)}:streamGenerateContent?alt=sse`;
  return fetch(url, {
    method: "POST",
    headers: {
      "x-goog-api-key": input.apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal,
  });
}

export async function synthesize(input: {
  provider: "openai" | "elevenlabs" | "gemini" | "fish";
  model: string;
  voice: string;
  text: string;
  apiKey: string;
}): Promise<Response> {
  const text = input.text.trim().slice(0, 2500);
  if (!text) throw new Error("Nothing to read aloud.");
  if (input.provider === "openai") return openaiSpeech(input.model, input.voice, text, input.apiKey);
  if (input.provider === "elevenlabs") return elevenSpeech(input.model, input.voice, text, input.apiKey);
  if (input.provider === "fish") return fishSpeech(input.model, input.voice, text, input.apiKey);
  return geminiSpeech(input.model, input.voice, text, input.apiKey);
}

async function openaiSpeech(model: string, voice: string, text: string, apiKey: string): Promise<Response> {
  const body: Record<string, unknown> = {
    model: asModel(model),
    voice,
    input: text,
    response_format: "mp3",
  };
  if (model === "gpt-4o-mini-tts") body.instructions = "Speak clearly, calmly, and at a natural pace.";
  const res = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await errorText(res, apiKey));
  return audioResponse(await res.arrayBuffer());
}

async function elevenSpeech(model: string, voice: string, text: string, apiKey: string): Promise<Response> {
  if (!/^[A-Za-z0-9]{8,40}$/.test(voice)) throw new Error("Enter a valid ElevenLabs voice id.");
  const res = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_64`,
    {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text,
        model_id: asModel(model),
      }),
    },
  );
  if (!res.ok) throw new Error(await errorText(res, apiKey));
  return audioResponse(await res.arrayBuffer());
}

async function fishSpeech(model: string, voice: string, text: string, apiKey: string): Promise<Response> {
  if (!/^[A-Za-z0-9]{16,64}$/.test(voice)) throw new Error("Enter a Fish Audio voice id.");
  const res = await fetch("https://api.fish.audio/v1/tts", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      model: asModel(liveModel(model)),
    },
    body: JSON.stringify({
      text,
      reference_id: voice,
      format: "mp3",
      mp3_bitrate: 128,
      latency: "normal",
    }),
  });
  if (!res.ok) throw new Error(await errorText(res, apiKey));
  return audioResponse(await res.arrayBuffer());
}

function audioResponse(buf: ArrayBuffer, type = "audio/mpeg"): Response {
  if (buf.byteLength > 4_000_000) throw new Error("That audio was too large for this phone.");
  return new Response(buf, {
    headers: { "Content-Type": type, "Cache-Control": "no-store" },
  });
}

async function geminiSpeech(model: string, voice: string, text: string, apiKey: string): Promise<Response> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(liveModel(asModel(model)))}:generateContent`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
      },
    }),
  });
  if (!res.ok) throw new Error(await errorText(res, apiKey));
  const json = (await res.json()) as {
    candidates?: { content?: { parts?: { inlineData?: { mimeType?: string; data?: string } }[] } }[];
  };
  const inline = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
  if (!inline?.data) throw new Error("Gemini did not return audio. Check the speech model id.");
  const bytes = bodyBytes(decodeBase64(inline.data));
  const mime = inline.mimeType || "";
  if (mime.includes("mpeg") || mime.includes("mp3") || mime.includes("wav")) {
    const type = mime.includes("wav") ? "audio/wav" : "audio/mpeg";
    return audioResponse(bytes, type);
  }
  const rate = /rate=(\d+)/.exec(mime)?.[1];
  const wav = pcmToWav(new Uint8Array(bytes), rate ? Number(rate) : 24000);
  return audioResponse(wav, "audio/wav");
}

function decodeBase64(data: string): Uint8Array {
  const bin = atob(data);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function bodyBytes(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function pcmToWav(pcm: Uint8Array, sampleRate: number): ArrayBuffer {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const write = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + pcm.byteLength, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, pcm.byteLength, true);
  const wav = new ArrayBuffer(44 + pcm.byteLength);
  const out = new Uint8Array(wav);
  out.set(new Uint8Array(header), 0);
  out.set(pcm, 44);
  return wav;
}

export async function transcribe(form: FormData): Promise<string> {
  const provider = form.get("provider");
  const model = asModel(form.get("model"));
  const apiKey = asKey(form.get("apiKey"));
  const file = form.get("file");
  if (!(file instanceof File)) throw new Error("No recording was received.");
  if (file.size > 8_000_000) throw new Error("That recording is too long. Keep it under a minute.");
  if (provider !== "openai" && provider !== "groq") throw new Error("Choose a transcription model.");
  const url =
    provider === "groq"
      ? "https://api.groq.com/openai/v1/audio/transcriptions"
      : "https://api.openai.com/v1/audio/transcriptions";
  const body = new FormData();
  body.set("file", file, file.name || "speech.webm");
  body.set("model", model);
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body,
  });
  if (!res.ok) throw new Error(await errorText(res, apiKey));
  const json = (await res.json()) as { text?: string };
  const text = json.text?.trim();
  if (!text) throw new Error("No speech was detected.");
  return text;
}

export function parseChatBody(raw: unknown, origin?: string): Parameters<typeof streamChat>[0] {
  if (!raw || typeof raw !== "object") throw new Error("Missing request.");
  const body = raw as Record<string, unknown>;
  const provider = asProvider(body.provider);
  const model = asModel(body.model);
  const apiKey = asKey(body.apiKey);
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw new Error("Write a message first.");
  }
  if (body.messages.length > 48) throw new Error("This chat is too long to send. Start a new one.");
  const messages: ChatTurn[] = [];
  for (const item of body.messages) {
    if (!item || typeof item !== "object") continue;
    const role = (item as { role?: unknown }).role;
    const content = (item as { content?: unknown }).content;
    if (role !== "system" && role !== "user" && role !== "assistant" && role !== "tool") continue;
    if (typeof content !== "string") continue;
    const trimmed = content.trim().slice(0, role === "tool" ? 6000 : 16_000);
    const images = role === "user" ? parseImages((item as { images?: unknown }).images) : [];
    const toolCalls = role === "assistant" ? parseToolCalls((item as { toolCalls?: unknown }).toolCalls) : [];
    const toolCallId = typeof (item as { toolCallId?: unknown }).toolCallId === "string"
      ? (item as { toolCallId: string }).toolCallId.slice(0, 80)
      : "";
    const name = typeof (item as { name?: unknown }).name === "string" ? (item as { name: string }).name.slice(0, 40) : "";
    if (!trimmed && images.length === 0 && toolCalls.length === 0) continue;
    messages.push({
      role,
      content: trimmed,
      images: images.length ? images : undefined,
      toolCalls: toolCalls.length ? toolCalls : undefined,
      toolCallId: toolCallId || undefined,
      name: name || undefined,
    });
  }
  if (!messages.some((m) => m.role === "user")) throw new Error("Write a message first.");
  const temperatureRaw = typeof body.temperature === "number" ? body.temperature : 0.7;
  const temperature = Math.min(1.5, Math.max(0, temperatureRaw));
  const customBase = typeof body.customBase === "string" ? body.customBase.slice(0, 300) : undefined;
  return {
    provider,
    model,
    apiKey,
    messages,
    temperature,
    customBase,
    probe: body.probe === true,
    tools: body.tools === true,
    origin,
  };
}

function parseToolCalls(value: unknown): ToolCall[] {
  if (!Array.isArray(value)) return [];
  const calls: ToolCall[] = [];
  for (const item of value) {
    if (calls.length >= 2 || !item || typeof item !== "object") continue;
    const id = (item as { id?: unknown }).id;
    const name = (item as { name?: unknown }).name;
    const args = (item as { arguments?: unknown }).arguments;
    const signature = keptSignature((item as { signature?: unknown }).signature);
    if (typeof id !== "string" || typeof name !== "string" || typeof args !== "string") continue;
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || !/^[a-z_]{1,40}$/.test(name)) continue;
    calls.push({ id, name, arguments: args.slice(0, 2000), ...(signature ? { signature } : {}) });
  }
  return calls;
}
