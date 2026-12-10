import type { ChatAttachment, ChatMessage } from "@/lib/kiln/store";

export type PendingFile = ChatAttachment;

const TEXT_EXT = /\.(txt|md|markdown|csv|json|xml|yaml|yml|log|html|htm|css|js|mjs|cjs|ts|tsx|jsx|py|java|kt|c|cpp|h|rs|go|sql|toml|ini|sh|tex|svg|vue|php|rb|swift|dart|lua|env|lock)$/i;
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|heic|heif|bmp)$/i;
const VIDEO_EXT = /\.(mp4|webm|mov|mkv|m4v|3gp)$/i;
const ZIP_EXT = /\.zip$/i;
const kept = new Map<string, Blob>();

export function keepBlob(id: string, blob: Blob) {
  kept.set(id, blob);
  let total = 0;
  for (const item of kept.values()) total += item.size;
  for (const key of kept.keys()) {
    if (total <= 90_000_000 || kept.size <= 1 || key === id) break;
    total -= kept.get(key)?.size ?? 0;
    kept.delete(key);
  }
}

export function takeBlob(id: string): Blob | undefined {
  return kept.get(id);
}

export function releaseBlob(id: string) {
  kept.delete(id);
}

export async function readFiles(list: FileList | File[]): Promise<{ files: PendingFile[]; error: string }> {
  const incoming = Array.from(list).slice(0, 3);
  const files: PendingFile[] = [];
  const errors: string[] = [];
  for (const file of incoming) {
    try {
      files.push(await readOne(file));
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "Couldn't read that file.");
    }
  }
  if (!files.length && errors.length) throw new Error(errors[0]);
  return { files, error: errors[0] ?? "" };
}

async function readOne(file: File): Promise<PendingFile> {
  const name = cleanName(file);
  if (isVideo(file, name)) return readVideo(file, name);
  if (await looksLikeImage(file)) return compressImage(file, name);
  if (file.type === "application/pdf" || name.toLowerCase().endsWith(".pdf")) {
    const id = crypto.randomUUID();
    keepBlob(id, file);
    return { id, name, kind: "text", mime: "application/pdf", size: file.size, text: await pdfText(file) };
  }
  if (isZip(file, name) || (await looksLikeZip(file))) return readZip(file, name);
  if (isTextFile(file, name)) return readText(file, name);
  if (file.size <= 12_000_000) {
    const id = crypto.randomUUID();
    keepBlob(id, file);
    return {
      id,
      name,
      kind: "file",
      mime: file.type || "application/octet-stream",
      size: file.size,
      text: `${name} (${formatBytes(file.size)})`,
    };
  }
  throw new Error("That file is too large for this phone.");
}

function isVideo(file: File, name: string): boolean {
  return file.type.startsWith("video/") || VIDEO_EXT.test(name);
}

function isZip(file: File, name: string): boolean {
  return file.type === "application/zip" || file.type === "application/x-zip-compressed" || ZIP_EXT.test(name);
}

async function looksLikeZip(file: File): Promise<boolean> {
  if (file.type && file.type !== "application/octet-stream" && !file.type.includes("zip")) return false;
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5 || head[2] === 7);
}

function isTextFile(file: File, name: string): boolean {
  return file.type.startsWith("text/") || file.type === "application/json" || file.type === "application/javascript" || TEXT_EXT.test(name);
}

async function readText(file: File, name: string): Promise<PendingFile> {
  if (file.size > 2_000_000) throw new Error("Keep text files under 2 MB.");
  const id = crypto.randomUUID();
  keepBlob(id, file);
  const raw = (await file.text()).replace(/\u0000/g, "").trim();
  if (raw.length < 1) throw new Error("That file has no readable text.");
  const note = raw.length > 48_000 ? "\n\n[The rest of this file stays on the phone.]" : "";
  return { id, name, kind: "text", mime: file.type || "text/plain", size: file.size, text: raw.slice(0, 48_000) + note };
}

async function readVideo(file: File, name: string): Promise<PendingFile> {
  if (file.size > 80_000_000) throw new Error("Keep videos under 80 MB.");
  const id = crypto.randomUUID();
  keepBlob(id, file);
  let image = "";
  try {
    image = await videoPoster(file);
  } catch {
    image = "";
  }
  return { id, name, kind: "video", mime: file.type || "video/mp4", size: file.size, image };
}

async function readZip(file: File, name: string): Promise<PendingFile> {
  if (file.size > 12_000_000) throw new Error("Keep zip files under 12 MB.");
  const id = crypto.randomUUID();
  keepBlob(id, file);
  let text = `${name} (${formatBytes(file.size)})`;
  try {
    text = await zipText(file);
  } catch {
    text = `${name} (${formatBytes(file.size)})`;
  }
  return { id, name, kind: "file", mime: "application/zip", size: file.size, text };
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function cleanName(file: File): string {
  const name = file.name?.trim();
  if (name && name !== "undefined") return name;
  if (file.type.startsWith("image/")) return "Photo";
  return "File";
}

async function looksLikeImage(file: File): Promise<boolean> {
  if (file.type.startsWith("image/") || IMAGE_EXT.test(file.name || "")) return true;
  if (file.type && file.type !== "application/octet-stream") return false;
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  if (head.length < 3) return false;
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return true;
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return true;
  if (head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46) return true;
  if (head[0] === 0x42 && head[1] === 0x4d) return true;
  return head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50;
}

async function compressImage(file: File, name: string): Promise<PendingFile> {
  if (file.size > 12_000_000) throw new Error("That photo is too large for this phone.");
  let bitmap = await decodeImage(file, 1024);
  try {
    let blob = await bitmapToJpeg(bitmap, 0.72);
    if (blob.size > 170_000) {
      const scale = Math.min(1, Math.sqrt(150_000 / blob.size));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const smaller = await createImageBitmap(bitmap, { resizeWidth: width, resizeHeight: height, resizeQuality: "medium" });
      bitmap.close();
      bitmap = smaller;
      blob = await bitmapToJpeg(bitmap, 0.62);
    }
    if (blob.size > 220_000) throw new Error("That photo is too large for this phone.");
    const image = await blobToDataUrl(blob);
    return { id: crypto.randomUUID(), name, kind: "image", mime: "image/jpeg", image };
  } finally {
    bitmap.close();
  }
}

async function decodeImage(file: File, edge: number): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { resizeWidth: edge, resizeQuality: "medium" });
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const image = await loadImage(url);
      const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight, 1));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) throw new Error("Couldn't read that photo.");
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      return await createImageBitmap(canvas);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Couldn't read that photo."));
    image.src = url;
  });
}

function bitmapToJpeg(bitmap: ImageBitmap, quality: number): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return Promise.reject(new Error("Couldn't read that photo."));
  ctx.drawImage(bitmap, 0, 0);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        canvas.width = 0;
        canvas.height = 0;
        if (blob) resolve(blob);
        else reject(new Error("Couldn't read that photo."));
      },
      "image/jpeg",
      quality,
    );
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = typeof reader.result === "string" ? reader.result : "";
      if (!value.startsWith("data:image/")) reject(new Error("Couldn't read that photo."));
      else resolve(value);
    };
    reader.onerror = () => reject(new Error("Couldn't read that photo."));
    reader.readAsDataURL(blob);
  });
}

export function turnsFromMessages(messages: ChatMessage[]) {
  const keep = new Set<string>();
  let budget = 240_000;
  for (let index = messages.length - 1; index >= 0 && budget > 20_000; index -= 1) {
    const message = messages[index];
    if (message.role !== "user" || message.error) continue;
    const images = (message.attachments ?? []).filter((file) => file.kind === "image" && file.image);
    if (!images.length) continue;
    const cost = images.reduce((sum, file) => sum + imagePayload(file.image).length, 0);
    if (!cost || cost > budget) continue;
    budget -= cost;
    keep.add(message.id);
  }
  const turns: { role: "user" | "assistant"; content: string; images?: { mime: string; data: string }[] }[] = [];
  for (const message of messages) {
    if (message.error || message.pending) continue;
    const blocks: string[] = [];
    if (message.content.trim()) blocks.push(message.content.trim());
    const images: { mime: string; data: string }[] = [];
    for (const file of message.attachments ?? []) {
      if (file.kind === "text" && file.text) {
        blocks.push(`[${file.name}]\n${file.text}`);
        continue;
      }
      if (file.kind === "video") {
        blocks.push(`[Video: ${file.name}${file.size ? `, ${formatBytes(file.size)}` : ""}. The video stays on the phone and is not uploaded.]`);
        continue;
      }
      if (file.kind === "file") {
        blocks.push(file.text ? `[${file.name}]\n${file.text}` : `[File: ${file.name}]`);
        continue;
      }
      if (file.kind !== "image") continue;
      const data = keep.has(message.id) ? imagePayload(file.image) : "";
      if (data) images.push({ mime: "image/jpeg", data });
      else blocks.push(`[Photo: ${file.name}]`);
    }
    const content = blocks.join("\n\n").slice(0, 16_000);
    if (!content && !images.length) continue;
    turns.push({ role: message.role, content, images: images.length ? images : undefined });
  }
  return turns;
}

function imagePayload(value: string | undefined): string {
  if (!value || !value.startsWith("data:image/")) return "";
  const comma = value.indexOf(",");
  if (comma < 0) return "";
  return value.slice(comma + 1).replace(/\s/g, "");
}

function videoPoster(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    let settled = false;
    const timer = window.setTimeout(() => finish(new Error("Couldn't read that video.")), 2500);
    const finish = (error?: Error, value?: string) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      URL.revokeObjectURL(url);
      video.src = "";
      if (error || !value) reject(error ?? new Error("Couldn't read that video."));
      else resolve(value);
    };
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.onerror = () => finish(new Error("Couldn't read that video."));
    video.onloadeddata = () => {
      video.currentTime = Math.min(0.2, (video.duration || 1) / 2);
    };
    video.onseeked = () => {
      try {
        const scale = Math.min(1, 480 / Math.max(video.videoWidth, 1));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round((video.videoHeight || 1) * scale));
        const ctx = canvas.getContext("2d", { alpha: false });
        if (!ctx) {
          finish(new Error("Couldn't read that video."));
          return;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(async (blob) => {
          if (!blob) {
            finish(new Error("Couldn't read that video."));
            return;
          }
          try {
            finish(undefined, await blobToDataUrl(blob));
          } catch (error) {
            finish(error instanceof Error ? error : new Error("Couldn't read that video."));
          }
        }, "image/jpeg", 0.7);
      } catch (error) {
        finish(error instanceof Error ? error : new Error("Couldn't read that video."));
      }
    };
    video.src = url;
  });
}

async function zipText(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const entries = zipEntries(bytes);
  const lines = [`${file.name || "Archive"} (${formatBytes(file.size)})`, ...entries.map((entry) => `- ${entry.name} (${formatBytes(entry.size)})`)];
  let body = lines.join("\n");
  for (const entry of entries) {
    if (body.length >= 12_000) break;
    if (!TEXT_EXT.test(entry.name) || entry.size > 80_000 || entry.data.length > 80_000) continue;
    let text = "";
    try {
      text = entry.method === 0 ? new TextDecoder().decode(entry.data) : await inflateRaw(entry.data);
    } catch {
      text = "";
    }
    const clean = text.replace(/\u0000/g, "").trim();
    if (!clean) continue;
    body += `\n\n[${entry.name}]\n${clean.slice(0, 4_000)}`;
  }
  return body.slice(0, 12_000);
}

function zipEntries(bytes: Uint8Array): { name: string; size: number; method: number; data: Uint8Array }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const start = Math.max(0, bytes.length - 66_000);
  for (let index = bytes.length - 22; index >= start; index -= 1) {
    if (view.getUint32(index, true) === 0x06054b50) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) return [];
  const count = view.getUint16(eocd + 10, true);
  let cursor = view.getUint32(eocd + 16, true);
  const found: { name: string; size: number; method: number; data: Uint8Array }[] = [];
  for (let index = 0; index < count && index < 40 && cursor + 46 <= bytes.length; index += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) break;
    const method = view.getUint16(cursor + 10, true);
    const size = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const local = view.getUint32(cursor + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;
    if (!name || name.endsWith("/")) continue;
    if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) {
      found.push({ name, size, method, data: new Uint8Array() });
      continue;
    }
    const localName = view.getUint16(local + 26, true);
    const localExtra = view.getUint16(local + 28, true);
    const dataStart = local + 30 + localName + localExtra;
    const comp = view.getUint32(local + 18, true);
    const data = dataStart + comp <= bytes.length ? bytes.subarray(dataStart, dataStart + comp) : new Uint8Array();
    found.push({ name, size, method, data });
  }
  return found;
}

async function inflateRaw(bytes: Uint8Array): Promise<string> {
  if (typeof DecompressionStream === "undefined") return "";
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return await new Response(stream).text();
}

async function pdfText(file: File): Promise<string> {
  if (file.size > 2_500_000) throw new Error("That PDF is too large for this phone.");
  if (typeof DecompressionStream === "undefined") throw new Error("Couldn't read that PDF. Try a photo of the page.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length < 8 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== "%PDF") {
    throw new Error("Couldn't read that PDF.");
  }
  const latin = new TextDecoder("latin1").decode(bytes);
  const chunks: string[] = [];
  let from = 0;
  while (chunks.join("\n").length < 12_000) {
    const start = latin.indexOf("stream", from);
    if (start < 0) break;
    let dataStart = start + 6;
    if (latin.charCodeAt(dataStart) === 13) dataStart += 1;
    if (latin.charCodeAt(dataStart) === 10) dataStart += 1;
    const end = latin.indexOf("endstream", dataStart);
    if (end < 0) break;
    const header = latin.slice(Math.max(0, start - 240), start);
    let body = "";
    if (header.includes("FlateDecode")) {
      try {
        body = await inflatePdf(bytes.subarray(dataStart, end));
      } catch {
        body = "";
      }
    } else if (!header.includes("/Image")) {
      body = latin.slice(dataStart, end);
    }
    const text = pdfStrings(body);
    if (text) chunks.push(text);
    from = end + 9;
  }
  const joined = chunks.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 12_000);
  if (joined.length < 12) throw new Error("Couldn't read that PDF. Try a photo of the page.");
  return joined;
}

async function inflatePdf(slice: Uint8Array): Promise<string> {
  const copy = new Uint8Array(slice.byteLength);
  copy.set(slice);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("deflate"));
  const out = await new Response(stream).arrayBuffer();
  return new TextDecoder("latin1").decode(out);
}

function pdfStrings(source: string): string {
  if (!source) return "";
  const parts: string[] = [];
  const pattern = /\((?:\\.|[^\\)]){2,}\)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    const text = pdfUnescape(match[0].slice(1, -1)).replace(/[^\S\n]+/g, " ").trim();
    if (text.length < 2) continue;
    let printable = 0;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code === 10 || (code >= 32 && code < 127) || code > 159) printable += 1;
    }
    if (printable / text.length < 0.85) continue;
    parts.push(text);
    if (parts.join(" ").length > 12_000) break;
  }
  return parts.join(" ").replace(/[ \t]{2,}/g, " ").trim();
}

function pdfUnescape(value: string): string {
  return value
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\([()\\])/g, "$1")
    .replace(/\\(\d{3})/g, (_, oct: string) => String.fromCharCode(Number.parseInt(oct, 8)));
}
