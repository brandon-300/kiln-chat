import type { ProviderId } from "@/lib/kiln/catalog";

export type ToolName =
  | "get_device_info"
  | "get_clipboard"
  | "list_files"
  | "pick_image"
  | "take_photo"
  | "get_location";

export type ToolCall = { id: string; name: string; arguments: string; signature?: string };

export type ToolResult = { ok: boolean; error?: string; text: string; image?: { mime: "image/jpeg"; data: string } };

const NAMES: ToolName[] = ["get_device_info", "get_clipboard", "list_files", "pick_image", "take_photo", "get_location"];

const TOOL_PROVIDERS = new Set<ProviderId>(["openai", "anthropic", "google", "xai", "groq", "openrouter"]);

const SCHEMA: Record<ToolName, { description: string; parameters: Record<string, unknown> }> = {
  get_device_info: {
    description: "Read the phone model, Android version, battery percent, and free storage. No identifiers.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  get_clipboard: {
    description: "Read plain text from the clipboard. Does not read images or files.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  list_files: {
    description: "List up to 50 file names in Downloads, Documents, or both. No other folders.",
    parameters: {
      type: "object",
      properties: { folder: { type: "string", enum: ["downloads", "documents", "both"] } },
      additionalProperties: false,
    },
  },
  pick_image: {
    description: "Ask the user to choose one photo. Returns a small JPEG.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  take_photo: {
    description: "Ask the user to take one photo with the camera. Returns a small JPEG.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  get_location: {
    description: "Read the current location once. accuracy is approximate or precise. Never a background watch.",
    parameters: {
      type: "object",
      properties: { accuracy: { type: "string", enum: ["approximate", "precise"] } },
      additionalProperties: false,
    },
  },
};

export function supportsTools(provider: ProviderId): boolean {
  return TOOL_PROVIDERS.has(provider);
}

export function toolNote(prompt: string): string {
  const note =
    "Device tools you may request: get_device_info, get_clipboard, list_files, pick_image, take_photo, get_location. Each one waits until the user allows it. Do not claim a tool ran if it was denied. Do not request contacts, messages, shell, or background location.";
  if (prompt.includes("get_device_info")) return prompt;
  return prompt.trim() ? `${prompt.trim()}\n\n${note}` : note;
}

export function toolLabel(name: string): string {
  switch (name) {
    case "get_device_info":
      return "Device info";
    case "get_clipboard":
      return "Clipboard";
    case "list_files":
      return "Downloads and Documents";
    case "pick_image":
      return "Choose a photo";
    case "take_photo":
      return "Take a photo";
    case "get_location":
      return "Location";
    default:
      return "Unknown request";
  }
}

export function toolBlurb(name: string, args: Record<string, unknown>): string {
  if (name === "get_location") {
    return args.accuracy === "precise" ? "Precise location, one time." : "Approximate location, one time.";
  }
  if (name === "list_files") {
    if (args.folder === "downloads") return "Names and sizes in Downloads only.";
    if (args.folder === "documents") return "Names and sizes in Documents only.";
    return "Names and sizes in Downloads and Documents only.";
  }
  if (name === "get_clipboard") return "Plain text currently on the clipboard.";
  if (name === "get_device_info") return "Model, Android version, battery, and free space.";
  if (name === "pick_image") return "Opens the system photo picker.";
  if (name === "take_photo") return "Opens the camera for one photo.";
  return "This request is not available.";
}

export function callableName(name: string): string {
  return name.trim().replace(/^(?:default_api:)+/i, "").slice(0, 40);
}

export function knownTool(name: string): name is ToolName {
  return (NAMES as string[]).includes(name);
}

export function checkedArgs(name: string, raw: string): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  if (!knownTool(name)) return { ok: false, error: "That tool is not available." };
  let parsed: unknown = {};
  const text = raw.trim();
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, error: "The model sent invalid arguments." };
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, error: "The model sent invalid arguments." };
  const record = parsed as Record<string, unknown>;
  if (forbidden(JSON.stringify(record))) return { ok: false, error: "That request was rejected." };
  if (name === "list_files") {
    const folder = record.folder === undefined ? "both" : record.folder;
    if (folder !== "downloads" && folder !== "documents" && folder !== "both") return { ok: false, error: "That folder is not available." };
    return { ok: true, args: { folder } };
  }
  if (name === "get_location") {
    const accuracy = record.accuracy === undefined ? "approximate" : record.accuracy;
    if (accuracy !== "approximate" && accuracy !== "precise") return { ok: false, error: "That location request is not available." };
    return { ok: true, args: { accuracy } };
  }
  if (Object.keys(record).length > 0) return { ok: false, error: "That request was rejected." };
  return { ok: true, args: {} };
}

function forbidden(raw: string): boolean {
  return /(\.\.|"path"|"uri"|"query"|content:|file:|sms:|tel:|contacts|\/data\/)/i.test(raw);
}

export function prettyArgs(raw: string): string {
  const text = raw.trim();
  if (!text || text === "{}") return "";
  try {
    return JSON.stringify(JSON.parse(text), null, 2).slice(0, 400);
  } catch {
    return text.slice(0, 400);
  }
}

export function openaiTools(): Record<string, unknown>[] {
  return NAMES.map((name) => ({
    type: "function",
    function: { name, description: SCHEMA[name].description, parameters: SCHEMA[name].parameters },
  }));
}

export function anthropicTools(): Record<string, unknown>[] {
  return NAMES.map((name) => ({
    name,
    description: SCHEMA[name].description,
    input_schema: SCHEMA[name].parameters,
  }));
}

export function geminiTools(): Record<string, unknown>[] {
  return [
    {
      functionDeclarations: NAMES.map((name) => ({
        name,
        description: SCHEMA[name].description,
        parameters: geminiSchema(SCHEMA[name].parameters),
      })),
    },
  ];
}

function geminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const next = { ...schema };
  delete next.additionalProperties;
  return next;
}

type ToolWindow = Window & {
  KilnNative?: { tool?: (id: string, name: string, argsJson: string) => void };
  __kilnOnTool?: (id: string, text: string) => void;
};

const pending = new Map<string, (text: string) => void>();

function toolWindow(): ToolWindow | null {
  if (typeof window === "undefined") return null;
  return window as ToolWindow;
}

export function bindToolResults() {
  const view = toolWindow();
  if (!view) return;
  view.__kilnOnTool = (id, text) => {
    const done = pending.get(id);
    if (!done) return;
    pending.delete(id);
    done(text);
  };
}

export function runDeviceTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const view = toolWindow();
  const native = view?.KilnNative?.tool;
  if (!view || typeof native !== "function") {
    return Promise.resolve({ ok: false, error: "This tool only works in the Kiln app.", text: "This tool only works in the Kiln app." });
  }
  bindToolResults();
  const id = Math.random().toString(36).slice(2, 12);
  const wait = name === "get_location" || name === "pick_image" || name === "take_photo" ? 60_000 : 12_000;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      const text = "That request timed out.";
      resolve({ ok: false, error: text, text });
    }, wait);
    pending.set(id, (raw) => {
      window.clearTimeout(timer);
      resolve(parseToolResult(raw));
    });
    try {
      native(id, name, JSON.stringify(args));
    } catch {
      window.clearTimeout(timer);
      pending.delete(id);
      const text = "The phone could not run that request.";
      resolve({ ok: false, error: text, text });
    }
  });
}

function parseToolResult(raw: string): ToolResult {
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    const text = "The phone returned an unreadable result.";
    return { ok: false, error: text, text };
  }
  const ok = json.ok === true;
  const error = typeof json.error === "string" ? json.error.slice(0, 240) : "";
  const data = typeof json.data === "string" ? json.data : "";
  const mime = json.mime === "image/jpeg" ? "image/jpeg" : "";
  if (ok && mime && data.length > 32 && data.length < 320_000) {
    return { ok: true, text: "Photo captured.", image: { mime, data } };
  }
  const copy = { ...json };
  delete copy.data;
  const text = JSON.stringify(copy).slice(0, 6000);
  if (!ok) return { ok: false, error: error || "The request failed.", text };
  return { ok: true, text };
}

export function settleTools(found: Map<number, { id: string; name: string; arguments: string; signature?: string }>): ToolCall[] {
  const calls: ToolCall[] = [];
  const keys = [...found.keys()].sort((a, b) => a - b);
  for (const key of keys) {
    if (calls.length >= 2) break;
    const item = found.get(key);
    if (!item) continue;
    const name = callableName(item.name);
    if (!/^[a-z_]{1,40}$/.test(name)) continue;
    let id = item.id.trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) id = `call_${key}_${name}`.slice(0, 40);
    const signature = item.signature && item.signature.length >= 8 ? item.signature.slice(0, 16000) : "";
    calls.push({ id, name, arguments: item.arguments.slice(0, 2000), ...(signature ? { signature } : {}) });
  }
  return calls;
}
