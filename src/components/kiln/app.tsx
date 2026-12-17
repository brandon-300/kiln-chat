import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import {
  Camera,
  Check,
  Copy,
  Download,
  FileText,
  Image as ImageIcon,
  Menu,
  Mic,
  Moon,
  Play,
  Plus,
  RotateCcw,
  Search,
  Send,
  Settings,
  Share2,
  Square,
  Sun,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import {
  KEY_FIELDS,
  PROVIDERS,
  TEXT_MODELS,
  ELEVEN_MODELS,
  ELEVEN_VOICES,
  FISH_TTS_MODELS,
  GEMINI_TTS_MODELS,
  GEMINI_VOICES,
  GROQ_STT_MODELS,
  OPENAI_STT_MODELS,
  OPENAI_TTS_MODELS,
  OPENAI_VOICES,
  modelLabel,
  providerById,
  type ProviderId,
} from "@/lib/kiln/catalog";
import { pickRecorderMime, postChat, speakText, stopSpeech, testKey, transcribeBlob } from "@/lib/kiln/client";
import { readFiles, releaseBlob, takeBlob, turnsFromMessages } from "@/lib/kiln/files";
import { Markdown } from "@/lib/kiln/markdown";
import {
  bindToolResults,
  callableName,
  checkedArgs,
  knownTool,
  prettyArgs,
  runDeviceTool,
  supportsTools,
  toolBlurb,
  toolFact,
  toolLabel,
  toolNote,
  type ToolCall,
} from "@/lib/kiln/tools";
import {
  applyTheme,
  resolvedDark,
  useKiln,
  type ChatAttachment,
  type ChatMessage,
  type ThemeMode,
  type VoiceSettings,
} from "@/lib/kiln/store";
import type { ChatTurn } from "@/lib/kiln/upstream";

const PROMPTS = [
  "Explain shear force like I am new to it",
  "Tighten this anime recap into 5 lines",
  "Give me a calm plan for the next hour",
];

function Mark() {
  return (
    <svg width="36" height="36" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="currentColor" className="text-fg" />
      <path fill="var(--color-bg)" d="M7 27V15.2a9 9 0 0 1 18 0V27h-4.2V16a4.8 4.8 0 0 0-9.6 0V27H7z" />
      <circle cx="16" cy="21.4" r="2.15" fill="var(--color-accent)" />
    </svg>
  );
}

function when(ts: number) {
  const date = new Date(ts);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function Sheet({
  open,
  title,
  onClose,
  side,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  side: "left" | "right";
  children: ReactNode;
}) {
  const [present, setPresent] = useState(false);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      setClosing(false);
      setPresent(open);
      return;
    }
    if (open) {
      setPresent(false);
      setClosing(false);
      const frame = requestAnimationFrame(() => setPresent(true));
      return () => cancelAnimationFrame(frame);
    }
    setClosing(true);
    const timer = window.setTimeout(() => {
      setPresent(false);
      setClosing(false);
    }, 240);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!present) return null;
  return (
    <div className={`sheet fixed inset-0 z-40${closing ? " sheet-closing" : ""}`}>
      <button type="button" className="sheet-backdrop absolute inset-0 bg-ink/40" aria-label="Close" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`sheet-panel absolute inset-y-0 flex w-full max-w-md flex-col ${side === "left" ? "sheet-left left-0" : "sheet-right right-0"}`}
      >
        <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-line px-4">
          <h2 className="text-lg font-semibold tracking-tight text-fg">{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X className="size-5" />
          </button>
        </div>
        <div className="sheet-body thread-scroll min-h-0 flex-1">{children}</div>
      </div>
    </div>
  );
}

type DraftFile = ChatAttachment & { status: "reading" | "ready"; preview?: string };

export function KilnApp() {
  const chats = useKiln((s) => s.chats);
  const activeId = useKiln((s) => s.activeId);
  const theme = useKiln((s) => s.theme);
  const selection = useKiln((s) => s.selection);
  const keys = useKiln((s) => s.keys);
  const customBase = useKiln((s) => s.customBase);
  const systemPrompt = useKiln((s) => s.systemPrompt);
  const temperature = useKiln((s) => s.temperature);
  const voice = useKiln((s) => s.voice);
  const setTheme = useKiln((s) => s.setTheme);
  const setSelection = useKiln((s) => s.setSelection);
  const setKey = useKiln((s) => s.setKey);
  const clearKey = useKiln((s) => s.clearKey);
  const setCustomBase = useKiln((s) => s.setCustomBase);
  const setSystemPrompt = useKiln((s) => s.setSystemPrompt);
  const setTemperature = useKiln((s) => s.setTemperature);
  const setVoice = useKiln((s) => s.setVoice);
  const startChat = useKiln((s) => s.startChat);
  const setActive = useKiln((s) => s.setActive);
  const deleteChat = useKiln((s) => s.deleteChat);
  const appendMessage = useKiln((s) => s.appendMessage);
  const updateMessage = useKiln((s) => s.updateMessage);
  const removeMessage = useKiln((s) => s.removeMessage);
  const clearChats = useKiln((s) => s.clearChats);
  const toolsOn = useKiln((s) => s.toolsOn);
  const toolLog = useKiln((s) => s.toolLog);
  const setToolsOn = useKiln((s) => s.setToolsOn);
  const pushToolLog = useKiln((s) => s.pushToolLog);

  const [chatsOpen, setChatsOpen] = useState(false);
  const [modelsOpen, setModelsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [banner, setBanner] = useState("");
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [probe, setProbe] = useState<string | null>(null);
  const [draftKeys, setDraftKeys] = useState<Record<string, string>>({});
  const [keyNote, setKeyNote] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [files, setFiles] = useState<DraftFile[]>([]);
  const [viewing, setViewing] = useState<ChatAttachment | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [toolAsk, setToolAsk] = useState<ToolCall | null>(null);

  const threadRef = useRef<HTMLDivElement>(null);
  const pinRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const attachRef = useRef<HTMLDivElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const toolAnswerRef = useRef<((ok: boolean) => void) | null>(null);
  const active = chats.find((chat) => chat.id === activeId) ?? null;
  const [dark, setDark] = useState(true);

  useEffect(() => {
    const sync = () => setDark(resolvedDark(useKiln.getState().theme));
    void Promise.resolve(useKiln.persist.rehydrate()).finally(() => {
      useKiln.setState({ hydrated: true });
      applyTheme(useKiln.getState().theme);
      sync();
    });
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onScheme = () => {
      if (useKiln.getState().theme === "system") {
        applyTheme("system");
        sync();
      }
    };
    media.addEventListener("change", onScheme);
    return () => media.removeEventListener("change", onScheme);
  }, []);

  useEffect(() => {
    setDark(resolvedDark(theme));
  }, [theme]);

  useEffect(() => {
    if (!settingsOpen || !focusKey) return;
    document.getElementById(`key-${focusKey}`)?.scrollIntoView({ block: "center" });
  }, [settingsOpen, focusKey]);

  useEffect(() => {
    const el = threadRef.current;
    if (!el || !pinRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [active?.messages, busy]);

  useEffect(() => {
    const view = window as Window & { __kilnBack?: () => boolean };
    view.__kilnBack = () => {
      if (toolAnswerRef.current) {
        toolAnswerRef.current(false);
        return true;
      }
      if (viewing) {
        setViewing(null);
        return true;
      }
      if (confirmDelete) {
        setConfirmDelete(null);
        return true;
      }
      if (settingsOpen) {
        setSettingsOpen(false);
        setFocusKey(null);
        return true;
      }
      if (modelsOpen) {
        setModelsOpen(false);
        return true;
      }
      if (chatsOpen) {
        setChatsOpen(false);
        setConfirmDelete(null);
        return true;
      }
      if (attachOpen) {
        setAttachOpen(false);
        return true;
      }
      const state = useKiln.getState();
      const chat = state.chats.find((item) => item.id === state.activeId);
      if (chat && chat.messages.length > 0) {
        abortRef.current?.abort();
        setActive(null);
        return true;
      }
      return false;
    };
    return () => {
      delete view.__kilnBack;
    };
  }, [attachOpen, chatsOpen, confirmDelete, modelsOpen, setActive, settingsOpen, viewing]);

  useEffect(() => {
    if (!attachOpen) return;
    const onPointer = (event: PointerEvent) => {
      const node = attachRef.current;
      if (node && event.target instanceof Node && node.contains(event.target)) return;
      setAttachOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [attachOpen]);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = "0px";
    box.style.height = `${Math.min(box.scrollHeight, 160)}px`;
  }, [draft]);

  function stop() {
    abortRef.current?.abort();
  }

  function needKey(provider: ProviderId) {
    const name = providerById(provider).name;
    setBanner(`Add your ${name} key.`);
    setFocusKey(provider);
    setSettingsOpen(true);
  }

  async function runReply(chatId: string, asstId: string, prior: ChatTurn[]) {
    const state = useKiln.getState();
    const key = state.keys[state.selection.provider] ?? "";
    if (key.trim().length < 8) {
      needKey(state.selection.provider);
      removeMessage(chatId, asstId);
      return;
    }
    if (state.selection.provider === "custom" && !state.customBase.trim()) {
      setBanner("Add the custom endpoint URL in Settings.");
      setFocusKey("custom");
      setSettingsOpen(true);
      removeMessage(chatId, asstId);
      return;
    }
    setBusy(true);
    setBanner("");
    const useTools = state.toolsOn !== false && supportsTools(state.selection.provider);
    const system = prior.filter((message) => message.role === "system").slice(0, 1);
    const rest = prior.filter((message) => message.role !== "system").slice(-30);
    let messages: ChatTurn[] = useTools
      ? [{ role: "system", content: toolNote(system[0]?.content || state.systemPrompt) }, ...rest]
      : [...system, ...rest];
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let shown = "";
    let timer = 0;
    const flush = () => {
      timer = 0;
      updateMessage(chatId, asstId, { content: shown });
    };
    try {
      bindToolResults();
      for (let round = 0; round < 3; round += 1) {
        const calls: ToolCall[] = [];
        const before = shown;
        await postChat(
          {
            provider: state.selection.provider,
            model: state.selection.model,
            apiKey: key,
            temperature: state.temperature,
            customBase: state.customBase,
            messages,
            tools: useTools,
          },
          ctrl.signal,
          (delta) => {
            shown += delta;
            if (!timer) timer = window.setTimeout(flush, 80);
          },
          (call) => calls.push(call),
        );
        window.clearTimeout(timer);
        timer = 0;
        if (!calls.length || !useKiln.getState().toolsOn) break;
        if (round === 2) {
          shown = shown.trim() || "Kiln stopped after three device requests.";
          break;
        }
        const batch = calls.slice(0, 2).map((call) => ({ ...call, name: callableName(call.name) }));
        const shots: { mime: "image/jpeg"; data: string }[] = [];
        messages = [...messages, { role: "assistant", content: shown.slice(before.length).trim(), toolCalls: batch }];
        for (const call of batch) {
          if (ctrl.signal.aborted) break;
          const name = callableName(call.name);
          if (!knownTool(name)) {
            pushToolLog({ at: Date.now(), name: name.slice(0, 40), decision: "error" });
            messages.push({ role: "tool", toolCallId: call.id, name, content: JSON.stringify({ ok: false, error: "That tool is not available." }) });
            continue;
          }
          const checked = checkedArgs(name, call.arguments);
          if (!checked.ok) {
            pushToolLog({ at: Date.now(), name, decision: "error" });
            messages.push({ role: "tool", toolCallId: call.id, name, content: JSON.stringify({ ok: false, error: checked.error }) });
            continue;
          }
          updateMessage(chatId, asstId, { content: shown.trim() || `Waiting for you to allow ${toolLabel(name)}.` });
          const allowed = await confirmTool({ ...call, name }, ctrl.signal);
          if (!allowed) {
            pushToolLog({ at: Date.now(), name, decision: "deny" });
            messages.push({ role: "tool", toolCallId: call.id, name, content: JSON.stringify({ ok: false, error: "The user denied this request." }) });
            continue;
          }
          const result = await runDeviceTool(name, checked.args);
          pushToolLog({ at: Date.now(), name, decision: result.ok ? "allow" : "error" });
          messages.push({ role: "tool", toolCallId: call.id, name, content: result.text });
          if (result.image) shots.push(result.image);
          const fact = result.ok ? toolFact(name, result.text) : result.error || "The request failed.";
          if (fact) {
            shown = `${shown.trim()}\n\n${fact}`.trim();
            updateMessage(chatId, asstId, { content: shown });
          }
        }
        if (shots.length) messages.push({ role: "user", content: "Photos from the allowed tools.", images: shots.slice(0, 2) });
        if (ctrl.signal.aborted) break;
        if (shown && !shown.endsWith("\n")) shown += "\n\n";
      }
      window.clearTimeout(timer);
      const finalText = shown.trim();
      if (!finalText) {
        updateMessage(chatId, asstId, {
          content: "The model returned an empty reply. Try another model, or check the key.",
          pending: false,
          error: true,
        });
        return;
      }
      updateMessage(chatId, asstId, { content: shown, pending: false, error: false });
      if (state.voice.autoSpeak && state.voice.tts !== "off") {
        void playVoice(asstId, shown);
      }
    } catch (error) {
      window.clearTimeout(timer);
      if (ctrl.signal.aborted) {
        updateMessage(chatId, asstId, {
          content: shown || "Stopped.",
          pending: false,
          error: !shown,
        });
      } else {
        const message = error instanceof Error ? error.message : "The model could not answer.";
        updateMessage(chatId, asstId, { content: message, pending: false, error: true });
      }
    } finally {
      setBusy(false);
      abortRef.current = null;
      setToolAsk(null);
    }
  }

  function confirmTool(call: ToolCall, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      const finish = (ok: boolean) => {
        if (toolAnswerRef.current !== finish) return;
        toolAnswerRef.current = null;
        setToolAsk(null);
        signal.removeEventListener("abort", onAbort);
        resolve(ok);
      };
      const onAbort = () => finish(false);
      toolAnswerRef.current = finish;
      signal.addEventListener("abort", onAbort, { once: true });
      setToolAsk(call);
    });
  }

  function historyFor(chatId: string, skipId: string): ChatTurn[] {
    const prompt = useKiln.getState().systemPrompt.trim();
    const messages = useKiln.getState().chats.find((chat) => chat.id === chatId)?.messages ?? [];
    const turns = turnsFromMessages(messages.filter((message) => message.id !== skipId));
    return prompt ? [{ role: "system", content: prompt }, ...turns] : turns;
  }

  async function send(text: string) {
    const clean = text.trim();
    const attached = files.filter((file) => file.status === "ready");
    if (files.some((file) => file.status === "reading") || (!clean && attached.length === 0) || busy) return;
    const state = useKiln.getState();
    let chatId = state.activeId;
    if (!chatId || !state.chats.some((chat) => chat.id === chatId)) chatId = startChat();
    const user: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: clean,
      createdAt: Date.now(),
      attachments: attached.length
        ? attached.map(({ id, name, kind, mime, image, text: body, size }) => ({ id, name, kind, mime, image, text: body, size }))
        : undefined,
    };
    const asst: ChatMessage = {
      id: crypto.randomUUID(),
      role: "assistant",
      content: "",
      createdAt: Date.now(),
      pending: true,
    };
    appendMessage(chatId, user);
    appendMessage(chatId, asst);
    setDraft("");
    for (const file of files) {
      if (file.preview) URL.revokeObjectURL(file.preview);
    }
    setFiles([]);
    setAttachOpen(false);
    pinRef.current = true;
    await runReply(chatId, asst.id, historyFor(chatId, asst.id));
  }

  async function regenerate() {
    if (busy || !active) return;
    const msgs = active.messages;
    const last = msgs[msgs.length - 1];
    if (last?.role !== "assistant") return;
    const user = [...msgs].reverse().find((m) => m.role === "user" && !m.error);
    if (!user) return;
    removeMessage(active.id, last.id);
    const asst: ChatMessage = {
      id: crypto.randomUUID(),
      role: "assistant",
      content: "",
      createdAt: Date.now(),
      pending: true,
    };
    appendMessage(active.id, asst);
    await runReply(active.id, asst.id, historyFor(active.id, asst.id));
  }

  async function playVoice(messageId: string, text: string) {
    const state = useKiln.getState();
    const choice = state.voice.tts;
    if (choice === "off") {
      setBanner("Pick a voice model in Settings.");
      setFocusKey(null);
      setSettingsOpen(true);
      return;
    }
    const spec =
      choice === "openai"
        ? { provider: "openai" as const, model: state.voice.openaiTtsModel, voice: state.voice.openaiVoice, keyId: "openai" }
        : choice === "elevenlabs"
          ? { provider: "elevenlabs" as const, model: state.voice.elevenModel, voice: state.voice.elevenVoice, keyId: "elevenlabs" }
          : choice === "fish"
            ? { provider: "fish" as const, model: state.voice.fishModel, voice: state.voice.fishVoice, keyId: "fish" }
            : { provider: "gemini" as const, model: state.voice.geminiTtsModel, voice: state.voice.geminiVoice, keyId: "google" };
    const apiKey = state.keys[spec.keyId] ?? "";
    if (apiKey.trim().length < 8) {
      setFocusKey(spec.keyId);
      setBanner("Add the key for that voice provider.");
      setSettingsOpen(true);
      return;
    }
    setSpeakingId(messageId);
    setBanner("");
    try {
      await speakText({ provider: spec.provider, model: spec.model, voice: spec.voice, text, apiKey });
    } catch (error) {
      if (speakingId === messageId || true) {
        setBanner(error instanceof Error ? error.message : "Could not play that voice.");
      }
    } finally {
      setSpeakingId((current) => (current === messageId ? null : current));
    }
  }

  async function toggleMic() {
    if (recorderRef.current) {
      recorderRef.current.stop();
      return;
    }
    const state = useKiln.getState();
    const keyId = state.voice.stt === "groq" ? "groq" : "openai";
    if ((state.keys[keyId] ?? "").trim().length < 8) {
      setFocusKey(keyId);
      setBanner(state.voice.stt === "groq" ? "Add a Groq key to transcribe speech." : "Add an OpenAI key to transcribe speech.");
      setSettingsOpen(true);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setBanner("This browser cannot record audio. Try Chrome.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = pickRecorderMime();
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks: Blob[] = [];
      rec.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        recorderRef.current = null;
        setRecording(false);
        const blob = new Blob(chunks, { type: rec.mimeType || mime || "audio/webm" });
        if (blob.size < 800) {
          setBanner("That recording was too short.");
          return;
        }
        const latest = useKiln.getState();
        const model = latest.voice.stt === "groq" ? latest.voice.groqSttModel : latest.voice.openaiSttModel;
        void transcribeBlob(blob, latest.voice.stt, model, latest.keys[keyId] ?? "")
          .then((text) => {
            setDraft((current) => (current ? `${current.trim()} ${text}` : text));
            boxRef.current?.focus();
          })
          .catch((error: unknown) => {
            setBanner(error instanceof Error ? error.message : "Could not transcribe that recording.");
          });
      };
      recorderRef.current = rec;
      setRecording(true);
      setBanner("");
      rec.start();
      window.setTimeout(() => {
        if (recorderRef.current === rec && rec.state === "recording") rec.stop();
      }, 60_000);
    } catch {
      setBanner("Allow the microphone, then try again.");
    }
  }

  function dropFile(id: string) {
    setFiles((current) => {
      const found = current.find((item) => item.id === id);
      if (found?.preview) URL.revokeObjectURL(found.preview);
      releaseBlob(id);
      return current.filter((item) => item.id !== id);
    });
  }

  async function onPicked(event: ChangeEvent<HTMLInputElement>) {
    const list = event.target.files;
    if (!list?.length) return;
    const picked = Array.from(list);
    event.target.value = "";
    setAttachOpen(false);
    const room = Math.max(0, 3 - files.length);
    const batch = picked.slice(0, room);
    if (!batch.length || picked.length > room) setBanner("Three files at a time.");
    else setBanner("");
    const placeholders: DraftFile[] = batch.map((file) => {
      const raw = file.name?.trim() || "";
      const video = file.type.startsWith("video/") || /\.(mp4|webm|mov|mkv|m4v|3gp)$/i.test(raw);
      const imageish = !video && (file.type.startsWith("image/") || /\.(jpe?g|png|webp|gif|heic|heif|bmp)$/i.test(raw));
      const named = raw || (video ? "Video" : imageish ? "Photo" : "File");
      return {
        id: crypto.randomUUID(),
        name: named,
        kind: video ? "video" : imageish ? "image" : "text",
        mime: file.type || "application/octet-stream",
        preview: imageish ? URL.createObjectURL(file) : undefined,
        status: "reading" as const,
      };
    });
    setFiles((current) => [...current, ...placeholders].slice(0, 3));
    for (const [index, file] of batch.entries()) {
      const holder = placeholders[index];
      if (!holder) continue;
      try {
        const result = await readFiles([file]);
        const ready = result.files[0];
        if (!ready) throw new Error(result.error || "Couldn't read that file.");
        setFiles((current) => {
          if (!current.some((item) => item.id === holder.id)) {
            releaseBlob(ready.id);
            return current;
          }
          return current.map((item) => (item.id === holder.id ? { ...ready, status: "ready" } : item));
        });
        if (holder.preview) {
          const preview = holder.preview;
          requestAnimationFrame(() => URL.revokeObjectURL(preview));
        }
        if (result.error) setBanner(result.error);
      } catch (error) {
        setBanner(error instanceof Error ? error.message : "Couldn't read that file.");
        dropFile(holder.id);
      }
    }
  }

  function openPicker(input: HTMLInputElement | null) {
    setAttachOpen(false);
    input?.click();
  }

  async function copyText(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((current) => (current === id ? null : current)), 1200);
    } catch {
      setBanner("Could not copy that message.");
    }
  }

  function fieldValue(id: string) {
    return draftKeys[id] ?? keys[id] ?? "";
  }

  function noteFor(id: string, ok: boolean, text: string) {
    setKeyNote((current) => ({ ...current, [id]: { ok, text } }));
  }

  function keepKey(id: string, value: string) {
    setKey(id, value);
    setDraftKeys((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  function dropKey(id: string) {
    clearKey(id);
    setDraftKeys((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
    setKeyNote((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  async function testProvider(id: string) {
    const raw = fieldValue(id).trim();
    if (raw.length < 8) {
      noteFor(id, false, "Paste a key first.");
      return;
    }
    if (id === "custom" && !customBase.trim()) {
      noteFor(id, false, "Add an endpoint first.");
      return;
    }
    setProbe(id);
    noteFor(id, false, "Checking…");
    try {
      await testKey(id, raw, customBase);
      keepKey(id, raw);
      noteFor(id, true, "Key works.");
    } catch (error) {
      noteFor(id, false, error instanceof Error ? error.message : "That key did not work.");
    } finally {
      setProbe(null);
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return TEXT_MODELS.filter((model) => {
      if (!q) return true;
      return (
        model.label.toLowerCase().includes(q) ||
        model.model.toLowerCase().includes(q) ||
        providerById(model.provider).name.toLowerCase().includes(q)
      );
    });
  }, [query]);

  const currentLabel = modelLabel(selection.provider, selection.model);

  return (
    <main className="app-screen mx-auto flex w-full max-w-3xl flex-col bg-bg text-fg">
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="Chats" onClick={() => setChatsOpen(true)}>
          <Menu className="size-5" />
        </button>
        <div className="min-w-0 flex-1 px-1">
          <h1 className="text-base font-semibold leading-none tracking-tight">Kiln</h1>
          <p className="mt-1 truncate text-xs text-muted">{active?.title && active.title !== "New chat" ? active.title : "Your keys. Your models."}</p>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
          onClick={() => setTheme(dark ? "light" : "dark")}
        >
          {dark ? <Sun className="size-5" /> : <Moon className="size-5" />}
        </button>
        <button type="button" className="icon-btn" aria-label="Settings" onClick={() => setSettingsOpen(true)}>
          <Settings className="size-5" />
        </button>
      </header>

      <div
        ref={threadRef}
        className="thread-scroll min-h-0 flex-1 px-4 py-5"
        onScroll={(event) => {
          const el = event.currentTarget;
          pinRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {!active || active.messages.length === 0 ? (
          <div className="flex min-h-full flex-col justify-center gap-8">
            <div>
              <Mark />
              <h2 className="mt-4 font-display text-4xl font-semibold leading-none tracking-tight">Kiln</h2>
              <p className="mt-2 text-sm text-muted">Your keys. Your models.</p>
            </div>
            <div className="flex flex-col gap-2">
              {PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="prompt"
                  onClick={() => {
                    setDraft(prompt);
                    boxRef.current?.focus();
                  }}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            {active.messages.map((message, index) => (
              <MessageRow
                key={message.id}
                message={message}
                isLast={index === active.messages.length - 1}
                copied={copiedId === message.id}
                speaking={speakingId === message.id}
                onCopy={() => void copyText(message.id, message.content)}
                onSpeak={() => {
                  if (speakingId === message.id) {
                    stopSpeech();
                    setSpeakingId(null);
                    return;
                  }
                  void playVoice(message.id, message.content);
                }}
                onRetry={() => void regenerate()}
                onOpen={setViewing}
              />
            ))}
          </div>
        )}
      </div>

      <div className="dock">
        {banner ? (
          <p className="mb-2 rounded-xl bg-surface-2 px-3 py-2 text-sm leading-snug text-fg" role="status">
            {banner}
          </p>
        ) : null}
        <div className="composer">
          <div className="mb-1 flex items-center px-1">
            <button type="button" className="model-chip min-w-0" onClick={() => setModelsOpen(true)}>
              <span className="truncate">{currentLabel}</span>
              <span className="shrink-0 text-muted">{providerById(selection.provider).name}</span>
            </button>
          </div>
          {files.length ? (
            <div className="attach-row">
              {files.map((file) => (
                <DraftChip key={file.id} file={file} onRemove={() => dropFile(file.id)} onOpen={setViewing} />
              ))}
            </div>
          ) : null}
          <form
            className="flex items-end gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              void send(draft);
            }}
          >
            <div className="relative shrink-0" ref={attachRef}>
              {attachOpen ? (
                <div className="attach-menu" role="menu">
                  <button type="button" role="menuitem" onClick={() => openPicker(cameraRef.current)}>
                    <Camera className="size-5" />
                    Camera
                  </button>
                  <button type="button" role="menuitem" onClick={() => openPicker(galleryRef.current)}>
                    <ImageIcon className="size-5" />
                    Gallery
                  </button>
                  <button type="button" role="menuitem" onClick={() => openPicker(fileRef.current)}>
                    <FileText className="size-5" />
                    Files
                  </button>
                </div>
              ) : null}
              <button
                type="button"
                className="icon-btn"
                aria-label="Add a file"
                aria-expanded={attachOpen}
                onClick={() => setAttachOpen((open) => !open)}
              >
                <Plus className="size-5" />
              </button>
            </div>
            <button
              type="button"
              className={`icon-btn shrink-0 ${recording ? "text-accent" : ""}`}
              aria-label={recording ? "Stop recording" : "Record a message"}
              aria-pressed={recording}
              onClick={() => void toggleMic()}
            >
              {recording ? <span className="caret size-2.5 rounded-full bg-accent" /> : <Mic className="size-5" />}
            </button>
            <label className="min-w-0 flex-1 py-2">
              <span className="sr-only">Message</span>
              <textarea
                ref={boxRef}
                rows={1}
                value={draft}
                maxLength={8000}
                placeholder={recording ? "Listening…" : "Message"}
                className="max-h-40 w-full resize-none bg-transparent text-base leading-normal text-fg outline-none placeholder:text-muted"
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    if (window.matchMedia("(pointer: coarse)").matches) return;
                    event.preventDefault();
                    void send(draft);
                  }
                }}
              />
            </label>
            <button
              type={busy ? "button" : "submit"}
              className="send-btn"
              aria-label={busy ? "Stop" : "Send"}
              disabled={busy ? false : files.some((file) => file.status === "reading") || (!draft.trim() && !files.some((file) => file.status === "ready"))}
              onClick={busy ? stop : undefined}
            >
              {busy ? <Square className="size-3.5 fill-current" /> : <Send className="size-4" />}
            </button>
          </form>
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="sr-only" onChange={(event) => void onPicked(event)} />
          <input ref={galleryRef} type="file" accept="image/*,video/*" multiple className="sr-only" onChange={(event) => void onPicked(event)} />
          <input ref={fileRef} type="file" accept="*/*" multiple className="sr-only" onChange={(event) => void onPicked(event)} />
        </div>
      </div>

      <Sheet open={chatsOpen} title="Chats" side="left" onClose={() => setChatsOpen(false)}>
        <div className="sheet-section flex flex-col gap-1 p-3">
          <button
            type="button"
            className="mb-2 inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-fg text-sm font-medium text-bg"
            onClick={() => {
              stop();
              const id = startChat();
              setActive(id);
              setChatsOpen(false);
              setDraft("");
            }}
          >
            <Plus className="size-5" />
            New chat
          </button>
          {chats.length === 0 ? <p className="px-2 py-6 text-sm text-muted">No chats yet.</p> : null}
          {chats.map((chat) => (
            <div key={chat.id} className={`chat-row ${chat.id === activeId ? "chat-row-on" : ""}`}>
              <button
                type="button"
                className="min-w-0 flex-1 px-3 py-3 text-left"
                onClick={() => {
                  stop();
                  setActive(chat.id);
                  setChatsOpen(false);
                }}
              >
                <span className="block truncate text-base">{chat.title}</span>
                <span className="text-sm text-muted">{when(chat.updatedAt)}</span>
              </button>
              {confirmDelete === chat.id ? (
                <button
                  type="button"
                  className="px-3 text-sm text-accent"
                  onClick={() => {
                    deleteChat(chat.id);
                    setConfirmDelete(null);
                  }}
                >
                  Delete
                </button>
              ) : (
                <button type="button" className="grid size-11 place-items-center" aria-label={`Delete ${chat.title}`} onClick={() => setConfirmDelete(chat.id)}>
                  <Trash2 className="size-4" />
                </button>
              )}
            </div>
          ))}
        </div>
      </Sheet>

      <Sheet open={modelsOpen} title="Models" side="right" onClose={() => setModelsOpen(false)}>
        <div className="sheet-section flex flex-col gap-4 p-4">
          <label className="mb-1 flex h-11 items-center gap-2 rounded-xl border border-line bg-bg px-3">
            <Search className="size-4 text-muted" />
            <span className="sr-only">Search models</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search"
              className="w-full bg-transparent text-base outline-none"
            />
          </label>
          {PROVIDERS.filter((provider) => provider.id !== "custom").map((provider) => {
            const models = filtered.filter((model) => model.provider === provider.id);
            if (models.length === 0) return null;
            const hasKey = (keys[provider.id] ?? "").trim().length >= 8;
            return (
              <section key={provider.id}>
                <div className="mb-2 flex items-baseline justify-between gap-3">
                  <h3 className="kicker">{provider.name}</h3>
                  <span className="text-sm text-muted">{hasKey ? "Key saved" : "No key"}</span>
                </div>
                <div className="flex flex-col gap-1">
                  {models.map((model) => {
                    const selected = selection.provider === model.provider && selection.model === model.model;
                    return (
                      <button
                        key={model.model}
                        type="button"
                        className={`model-row ${selected ? "model-row-on" : ""}`}
                        onClick={() => {
                          setSelection({ provider: model.provider, model: model.model });
                          setModelsOpen(false);
                          if (!hasKey) needKey(model.provider);
                        }}
                      >
                        <span className="block text-base">{model.label}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
          <section className="card">
            <h3 className="kicker">Model id</h3>
            <input
              value={selection.model}
              spellCheck={false}
              autoCapitalize="off"
              onChange={(event) => setSelection({ ...selection, model: event.target.value.trim() })}
              className="field mt-3 font-mono text-sm"
            />
            <button
              type="button"
              className="mt-3 text-sm text-accent"
              onClick={() => {
                setSelection({ provider: "custom", model: selection.model || "model-id" });
              }}
            >
              Use a custom endpoint instead
            </button>
            {selection.provider === "custom" ? (
              <label className="mt-3 block text-sm">
                Endpoint
                <input
                  value={customBase}
                  spellCheck={false}
                  autoCapitalize="off"
                  placeholder="https://api.example.com/v1"
                  onChange={(event) => setCustomBase(event.target.value)}
                  className="field mt-1"
                />
              </label>
            ) : null}
          </section>
        </div>
      </Sheet>

      <Sheet
        open={settingsOpen}
        title="Settings"
        side="right"
        onClose={() => {
          setSettingsOpen(false);
          setFocusKey(null);
        }}
      >
        <div className="flex flex-col gap-6 p-4 pb-16">
          <section className="sheet-section">
            <h3 className="kicker">Appearance</h3>
            <div className="seg seg-3">
              {(["light", "dark", "system"] as ThemeMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`capitalize ${theme === mode ? "seg-on" : ""}`}
                  onClick={() => setTheme(mode)}
                >
                  {mode}
                </button>
              ))}
            </div>
          </section>

          {(["rapidapi", "apify"] as const).map((id) => {
            const field = KEY_FIELDS.find((item) => item.id === id);
            if (!field) return null;
            return (
              <section key={id} className="sheet-section">
                <h3 className="kicker">{id === "rapidapi" ? "RapidAPI.com" : "Apify.com"}</h3>
                <div className="mt-3">
                  <KeyCard
                    field={field}
                    value={fieldValue(field.id)}
                    saved={(keys[field.id] ?? "").trim().length >= 8 && (draftKeys[field.id] === undefined || draftKeys[field.id].trim() === (keys[field.id] ?? ""))}
                    removable={(keys[field.id] ?? "").length > 0 || (draftKeys[field.id] ?? "").length > 0}
                    note={keyNote[field.id]}
                    checking={probe === field.id}
                    onChange={(value) => {
                      setDraftKeys((current) => ({ ...current, [field.id]: value }));
                      setKeyNote((current) => {
                        if (!(field.id in current)) return current;
                        const next = { ...current };
                        delete next[field.id];
                        return next;
                      });
                    }}
                    onTest={() => void testProvider(field.id)}
                    onRemove={() => dropKey(field.id)}
                  />
                </div>
              </section>
            );
          })}

          <section className="sheet-section">
            <h3 className="kicker">API keys</h3>
            <div className="mt-3 flex flex-col gap-3">
              {KEY_FIELDS.filter((field) => field.id !== "rapidapi" && field.id !== "apify").map((field) => (
                <KeyCard
                  key={field.id}
                  field={field}
                  value={fieldValue(field.id)}
                  saved={(keys[field.id] ?? "").trim().length >= 8 && (draftKeys[field.id] === undefined || draftKeys[field.id].trim() === (keys[field.id] ?? ""))}
                  removable={(keys[field.id] ?? "").length > 0 || (draftKeys[field.id] ?? "").length > 0}
                  note={keyNote[field.id]}
                  checking={probe === field.id}
                  onChange={(value) => {
                    setDraftKeys((current) => ({ ...current, [field.id]: value }));
                    setKeyNote((current) => {
                      if (!(field.id in current)) return current;
                      const next = { ...current };
                      delete next[field.id];
                      return next;
                    });
                  }}
                  onTest={() => void testProvider(field.id)}
                  onRemove={() => dropKey(field.id)}
                />
              ))}
              <label className="block text-sm">
                Custom endpoint
                <input
                  value={customBase}
                  spellCheck={false}
                  autoCapitalize="off"
                  placeholder="https://api.example.com/v1"
                  onChange={(event) => setCustomBase(event.target.value)}
                  className="field mt-1"
                />
              </label>
            </div>
          </section>

          <VoiceFields voice={voice} setVoice={setVoice} />

          <section className="sheet-section">
            <h3 className="kicker">Device</h3>
            <button
              type="button"
              role="switch"
              aria-checked={toolsOn}
              className="mt-2 flex w-full items-center justify-between gap-3 text-left"
              onClick={() => setToolsOn(!toolsOn)}
            >
              <span>
                <span className="block text-sm">Device tools</span>
                <span className="mt-1 block text-xs text-muted">Each use still asks you first.</span>
              </span>
              <span className={`inline-flex h-7 min-w-12 items-center justify-center rounded-full px-2 text-xs ${toolsOn ? "seg-on" : "bg-surface-2 text-muted"}`}>
                {toolsOn ? "On" : "Off"}
              </span>
            </button>
            {toolLog.length ? (
              <ul className="mt-3 flex flex-col gap-1 text-xs text-muted">
                {toolLog.slice(0, 5).map((entry) => (
                  <li key={`${entry.at}-${entry.name}`}>
                    {toolLabel(entry.name)} · {entry.decision}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          <section className="sheet-section">
            <h3 className="kicker">Replies</h3>
            <label className="mt-2 block text-sm">
              Temperature {temperature.toFixed(1)}
              <input
                type="range"
                min={0}
                max={1.2}
                step={0.1}
                value={temperature}
                onChange={(event) => setTemperature(Number(event.target.value))}
                className="mt-2 w-full"
              />
            </label>
            <label className="mt-3 block text-sm">
              Instructions
              <textarea
                value={systemPrompt}
                rows={4}
                onChange={(event) => setSystemPrompt(event.target.value)}
                className="mt-1 w-full rounded-xl border border-line bg-bg px-3 py-2 text-base leading-relaxed outline-none"
              />
            </label>
          </section>

          <section className="sheet-section border-t border-line pt-4">
            <button type="button" className="text-sm text-accent" onClick={clearChats}>
              Delete all chats on this device
            </button>
          </section>
        </div>
      </Sheet>
      {viewing ? <FileView file={viewing} onClose={() => setViewing(null)} onError={setBanner} /> : null}
      {toolAsk ? <ToolAsk call={toolAsk} onAllow={() => toolAnswerRef.current?.(true)} onDeny={() => toolAnswerRef.current?.(false)} /> : null}
    </main>
  );
}

function ToolAsk({ call, onAllow, onDeny }: { call: ToolCall; onAllow: () => void; onDeny: () => void }) {
  const checked = checkedArgs(call.name, call.arguments);
  const args = checked.ok ? checked.args : {};
  const extra = prettyArgs(call.arguments);
  return (
    <div className="tool-ask" role="dialog" aria-modal="true" aria-label="Allow this once">
      <p className="kicker">Allow this once</p>
      <h2 className="mt-1 text-lg">{toolLabel(call.name)}</h2>
      <p className="mt-1 text-sm text-muted">{toolBlurb(call.name, args)}</p>
      {extra ? <pre className="mt-3 max-h-28 overflow-auto whitespace-pre-wrap text-xs text-muted">{extra}</pre> : null}
      <div className="mt-4 grid grid-cols-2 gap-2">
        <button type="button" className="h-12 rounded-2xl bg-surface-2 text-sm" onClick={onDeny}>
          Deny
        </button>
        <button type="button" className="h-12 rounded-2xl bg-fg text-sm text-bg" onClick={onAllow}>
          Allow
        </button>
      </div>
    </div>
  );
}

function VoiceFields({ voice, setVoice }: { voice: VoiceSettings; setVoice: (patch: Partial<VoiceSettings>) => void }) {
  return (
    <section className="sheet-section">
      <h3 className="kicker">Voice</h3>
      <div className="seg seg-2">
        {(
          [
            ["off", "Off"],
            ["openai", "OpenAI"],
            ["elevenlabs", "ElevenLabs"],
            ["gemini", "Gemini"],
            ["fish", "Fish"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={voice.tts === id ? "seg-on" : ""}
            onClick={() => setVoice({ tts: id, autoSpeak: id === "off" ? false : voice.autoSpeak })}
          >
            {label}
          </button>
        ))}
      </div>
      <div key={voice.tts} className={voice.tts === "off" ? undefined : "rise"}>
      {voice.tts === "openai" ? (
        <div className="mt-3 flex flex-col gap-2">
          <Select label="Speech model" value={voice.openaiTtsModel} onChange={(openaiTtsModel) => setVoice({ openaiTtsModel })} options={OPENAI_TTS_MODELS.map((m) => ({ value: m.id, label: m.label }))} />
          <Select label="Voice" value={voice.openaiVoice} onChange={(openaiVoice) => setVoice({ openaiVoice })} options={OPENAI_VOICES.map((v) => ({ value: v, label: v }))} />
        </div>
      ) : null}
      {voice.tts === "elevenlabs" ? (
        <div className="mt-3 flex flex-col gap-2">
          <Select label="Speech model" value={voice.elevenModel} onChange={(elevenModel) => setVoice({ elevenModel })} options={ELEVEN_MODELS.map((m) => ({ value: m.id, label: m.label }))} />
          <Select label="Voice" value={voice.elevenVoice} onChange={(elevenVoice) => setVoice({ elevenVoice })} options={ELEVEN_VOICES.map((v) => ({ value: v.id, label: v.label }))} />
          <label className="text-sm">
            Or a voice id
            <input
              value={voice.elevenVoice}
              spellCheck={false}
              autoCapitalize="off"
              onChange={(event) => setVoice({ elevenVoice: event.target.value.trim() })}
              className="field mt-1 font-mono text-sm"
            />
          </label>
        </div>
      ) : null}
      {voice.tts === "gemini" ? (
        <div className="mt-3 flex flex-col gap-2">
          <Select label="Speech model" value={voice.geminiTtsModel} onChange={(geminiTtsModel) => setVoice({ geminiTtsModel })} options={GEMINI_TTS_MODELS.map((m) => ({ value: m.id, label: m.label }))} />
          <Select label="Voice" value={voice.geminiVoice} onChange={(geminiVoice) => setVoice({ geminiVoice })} options={GEMINI_VOICES.map((v) => ({ value: v, label: v }))} />
        </div>
      ) : null}
      {voice.tts === "fish" ? (
        <div className="mt-3 flex flex-col gap-2">
          <Select label="Speech model" value={voice.fishModel || "s3-pro"} onChange={(fishModel) => setVoice({ fishModel })} options={FISH_TTS_MODELS.map((m) => ({ value: m.id, label: m.label }))} />
          <label className="text-sm">
            Voice id
            <input
              value={voice.fishVoice || ""}
              spellCheck={false}
              autoCapitalize="off"
              onChange={(event) => setVoice({ fishVoice: event.target.value.trim() })}
              className="field mt-1 font-mono text-sm"
            />
          </label>
        </div>
      ) : null}
      </div>
      <label className="mt-3 flex items-center justify-between gap-3 text-base">
        Read replies aloud
        <input
          type="checkbox"
          checked={voice.autoSpeak}
          disabled={voice.tts === "off"}
          onChange={(event) => setVoice({ autoSpeak: event.target.checked })}
          className="size-5"
        />
      </label>
      <div className="mt-4 seg seg-2">
        {(
          [
            ["groq", "Groq Whisper"],
            ["openai", "OpenAI transcribe"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={voice.stt === id ? "seg-on" : ""}
            onClick={() => setVoice({ stt: id })}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="mt-2">
        {voice.stt === "groq" ? (
          <Select label="Transcription model" value={voice.groqSttModel} onChange={(groqSttModel) => setVoice({ groqSttModel })} options={GROQ_STT_MODELS.map((m) => ({ value: m.id, label: m.label }))} />
        ) : (
          <Select label="Transcription model" value={voice.openaiSttModel} onChange={(openaiSttModel) => setVoice({ openaiSttModel })} options={OPENAI_STT_MODELS.map((m) => ({ value: m.id, label: m.label }))} />
        )}
      </div>
    </section>
  );
}

function KeyCard({
  field,
  value,
  saved,
  removable,
  note,
  checking,
  onChange,
  onTest,
  onRemove,
}: {
  field: { id: string; label: string; hint: string };
  value: string;
  saved: boolean;
  removable: boolean;
  note?: { ok: boolean; text: string };
  checking: boolean;
  onChange: (value: string) => void;
  onTest: () => void;
  onRemove: () => void;
}) {
  return (
    <div id={`key-${field.id}`} className="card">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{field.label}</span>
        {saved ? <span className="pill">Saved</span> : null}
      </div>
      <input
        id={`key-input-${field.id}`}
        type="password"
        value={value}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        placeholder={field.hint}
        onChange={(event) => onChange(event.target.value)}
        className="field mt-2"
      />
      <div className="mt-2 flex items-center gap-4">
        <button
          type="button"
          className="text-sm font-medium text-accent disabled:opacity-50"
          disabled={checking}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onTest();
          }}
        >
          {checking ? "Checking…" : "Test key"}
        </button>
        {removable ? (
          <button
            type="button"
            className="text-sm text-muted"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onRemove();
            }}
          >
            Remove
          </button>
        ) : null}
      </div>
      {note ? (
        <p className={`mt-2 text-sm ${note.ok ? "text-muted" : "text-accent"}`} role="status">
          {note.text}
        </p>
      ) : null}
    </div>
  );
}

function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <label className="block text-sm text-muted">
      {label}
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="select mt-1"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function DraftChip({ file, onRemove, onOpen }: { file: DraftFile; onRemove: () => void; onOpen: (file: ChatAttachment) => void }) {
  const [broken, setBroken] = useState(false);
  const src = broken ? undefined : file.image || file.preview;
  return (
    <div className={`attach-chip${file.status === "reading" ? " is-reading" : ""}`}>
      <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => file.status === "ready" && onOpen(file)} disabled={file.status !== "ready"}>
        {src ? <img src={src} alt="" onError={() => setBroken(true)} /> : (
          <span className="attach-glyph" aria-hidden="true">
            {file.kind === "video" ? <Play className="size-5" /> : <FileText className="size-5" />}
          </span>
        )}
        <span className="attach-name">{file.name}</span>
      </button>
      <button type="button" className="attach-x" aria-label={`Remove ${file.name}`} onClick={onRemove}>
        <X className="size-3" />
      </button>
    </div>
  );
}

function MessageRow({
  message,
  isLast,
  copied,
  speaking,
  onCopy,
  onSpeak,
  onRetry,
  onOpen,
}: {
  message: ChatMessage;
  isLast: boolean;
  copied: boolean;
  speaking: boolean;
  onCopy: () => void;
  onSpeak: () => void;
  onRetry: () => void;
  onOpen: (file: ChatAttachment) => void;
}) {
  const mine = message.role === "user";
  const attachments = message.attachments ?? [];
  return (
    <article className={`msg flex ${mine ? "justify-end" : "justify-start"}`}>
      <div className={mine ? "user-bubble" : "w-full max-w-none"}>
        {attachments.length ? (
          <div className={message.content ? "mb-2 flex flex-col gap-2" : "flex flex-col gap-2"}>
            {attachments.map((file) => (
              <AttachmentView key={file.id} file={file} mine={mine} onOpen={() => onOpen(file)} />
            ))}
          </div>
        ) : null}
        {mine ? (
          message.content ? <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{message.content}</p> : null
        ) : message.pending ? (
          <p className="whitespace-pre-wrap text-[15px] leading-relaxed">
            {message.content}
            <span className="caret ml-0.5 inline-block h-4 w-0.5 translate-y-0.5 bg-accent align-middle" />
          </p>
        ) : (
          <div className={`text-[15px] leading-relaxed ${message.error ? "text-accent" : ""}`}>
            <Markdown text={message.content} />
          </div>
        )}
        {!mine && !message.pending && message.content ? (
          <div className="msg-tools -ml-2 mt-1 flex items-center">
            <button type="button" aria-label="Copy" onClick={onCopy}>
              {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
            </button>
            <button type="button" aria-pressed={speaking} aria-label={speaking ? "Stop voice" : "Play AI voice"} onClick={onSpeak}>
              {speaking ? <Square className="size-4" /> : <Volume2 className="size-4" />}
            </button>
            {isLast ? (
              <button type="button" aria-label="Regenerate" onClick={onRetry}>
                <RotateCcw className="size-4" />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}

function AttachmentView({ file, mine, onOpen }: { file: ChatAttachment; mine: boolean; onOpen: () => void }) {
  const image = file.image?.startsWith("data:image/") ? file.image : "";
  return (
    <button type="button" className="block w-full text-left" onClick={onOpen} aria-label={`Open ${file.name}`}>
      {image ? <img src={image} alt="" className="max-h-44 w-full rounded-xl object-cover" /> : null}
      <span className={`mt-1 flex items-center gap-2 truncate rounded-lg px-2 py-1 text-xs ${mine ? "bg-black/10" : "bg-surface-2 text-muted"}`}>
        {file.kind === "video" ? <Play className="size-3.5 shrink-0" /> : file.kind === "image" ? null : <FileText className="size-3.5 shrink-0" />}
        <span className="truncate">{file.name}</span>
      </span>
    </button>
  );
}

function FileView({ file, onClose, onError }: { file: ChatAttachment; onClose: () => void; onError: (message: string) => void }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<"save" | "share" | null>(null);
  useEffect(() => {
    const blob = takeBlob(file.id);
    if (!blob || (file.kind !== "video" && file.kind !== "image")) return;
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  async function handoff(mode: "save" | "share") {
    const blob = takeBlob(file.id) || storedBlob(file);
    if (!blob) {
      onError("That file is no longer on this phone. Attach it again.");
      return;
    }
    setBusy(mode);
    try {
      const native = (window as Window & { KilnNative?: { shareStart?: (id: string, name: string, mime: string, mode: string) => void; shareChunk?: (id: string, b64: string) => void; shareFinish?: (id: string) => void } }).KilnNative;
      if (native?.shareStart && native.shareChunk && native.shareFinish) {
        native.shareStart(file.id, file.name, blob.type || file.mime || "application/octet-stream", mode);
        const step = 180 * 1024;
        for (let offset = 0; offset < blob.size; offset += step) {
          native.shareChunk(file.id, await sliceBase64(blob.slice(offset, offset + step)));
        }
        native.shareFinish(file.id);
        return;
      }
      if (mode === "share" && navigator.share) {
        const item = new File([blob], file.name, { type: blob.type || file.mime || "application/octet-stream" });
        await navigator.share({ files: [item], title: file.name });
        return;
      }
      const link = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = link;
      anchor.download = file.name;
      anchor.click();
      URL.revokeObjectURL(link);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      onError(error instanceof Error ? error.message : "Couldn't share that file.");
    } finally {
      setBusy(null);
    }
  }
  const picture = file.kind === "image" && file.image?.startsWith("data:image/") ? file.image : "";
  return (
    <div className="file-view" role="dialog" aria-modal="true" aria-label={file.name}>
      <div className="flex h-14 shrink-0 items-center gap-2 px-2 pt-[env(safe-area-inset-top)]">
        <button type="button" className="icon-btn text-white" aria-label="Close" onClick={onClose}>
          <X className="size-5" />
        </button>
        <p className="min-w-0 flex-1 truncate text-sm">{file.name}</p>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto px-4">
        {file.kind === "video" ? (
          url ? <video src={url} controls playsInline className="max-h-full max-w-full" /> : picture ? <img src={picture} alt="" className="max-h-full max-w-full object-contain" /> : <p className="text-sm text-white/70">This video is no longer on the phone.</p>
        ) : picture ? (
          <img src={url || picture} alt="" className="max-h-full max-w-full object-contain" />
        ) : (
          <pre className="max-h-full w-full overflow-auto whitespace-pre-wrap text-left text-sm leading-relaxed">{file.text || file.name}</pre>
        )}
      </div>
      <div className="file-actions">
        <button type="button" onClick={() => void handoff("save")} disabled={busy !== null}>
          <Download className="size-5" />
          {busy === "save" ? "Saving…" : "Download"}
        </button>
        <button type="button" onClick={() => void handoff("share")} disabled={busy !== null}>
          <Share2 className="size-5" />
          {busy === "share" ? "Sharing…" : "Share"}
        </button>
      </div>
    </div>
  );
}

function storedBlob(file: ChatAttachment): Blob | null {
  if (file.kind === "image" && file.image?.startsWith("data:")) return dataBlob(file.image);
  if (file.text && (file.kind === "text" || file.kind === "file")) return new Blob([file.text], { type: file.mime || "text/plain" });
  return null;
}

function dataBlob(value: string): Blob | null {
  const comma = value.indexOf(",");
  if (comma < 0) return null;
  const mime = value.slice(5, value.indexOf(";")) || "application/octet-stream";
  const binary = atob(value.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mime });
}

function sliceBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = typeof reader.result === "string" ? reader.result : "";
      const comma = value.indexOf(",");
      if (comma < 0) reject(new Error("Couldn't read that file."));
      else resolve(value.slice(comma + 1));
    };
    reader.onerror = () => reject(new Error("Couldn't read that file."));
    reader.readAsDataURL(blob);
  });
}
