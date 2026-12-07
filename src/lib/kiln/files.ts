import type { ChatAttachment, ChatMessage } from "@/lib/kiln/store";

export type PendingFile = ChatAttachment;

const TEXT_EXT = /\.(txt|md|markdown|csv|json|xml|yaml|yml|log|html|css|js|mjs|ts|tsx|jsx|py|java|kt|c|cpp|h|rs|go|sql|toml|ini|sh|tex|svg)$/i;
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|heic|heif|bmp)$/i;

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
  if (await looksLikeImage(file)) return compressImage(file, name);
  if (file.type === "application/pdf" || name.toLowerCase().endsWith(".pdf")) {
    return {
      id: crypto.randomUUID(),
      name,
      kind: "text",
      mime: "application/pdf",
      text: await pdfText(file),
    };
  }
  if (file.type.startsWith("text/") || file.type === "application/json" || TEXT_EXT.test(name)) {
    if (file.size > 200_000) throw new Error("Keep text files under 200 KB.");
    const text = (await file.text()).replace(/\u0000/g, "").trim().slice(0, 12_000);
    if (text.length < 1) throw new Error("That file has no readable text.");
    return { id: crypto.randomUUID(), name, kind: "text", mime: file.type || "text/plain", text };
  }
  throw new Error("Send a photo or a text file.");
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
