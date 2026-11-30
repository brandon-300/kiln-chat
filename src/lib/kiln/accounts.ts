export type AccountId = "rapidapi" | "apify" | "elevenlabs" | "fish";

async function readError(res: Response, secret: string): Promise<string> {
  let raw = "";
  try {
    raw = await res.text();
  } catch {
    raw = res.statusText;
  }
  let message = raw;
  try {
    const json = JSON.parse(raw) as { message?: string; error?: { message?: string } | string };
    const nested = typeof json.error === "string" ? json.error : json.error?.message;
    message = nested || json.message || raw;
  } catch {
    message = raw;
  }
  const clean = message.replace(/\s+/g, " ").trim().slice(0, 240);
  return (clean || `Request failed (${res.status})`).split(secret).join("…");
}

function rapidVerdict(status: number, body: string): "ok" | "bad" | "skip" {
  const text = body.toLowerCase();
  if (
    text.includes("invalid api key") ||
    text.includes("invalid x-rapidapi-key") ||
    text.includes("api key is invalid") ||
    text.includes("key is not valid")
  ) {
    return "bad";
  }
  if (status === 200 || status === 429) return "ok";
  if (text.includes("not subscribed") || text.includes("subscription") || text.includes("quota")) return "ok";
  if (status === 404 || status >= 500) return "skip";
  if (status === 401 || status === 403) return "bad";
  return "skip";
}

async function checkRapid(apiKey: string): Promise<void> {
  const platform = await fetch("https://platform.rapidapi.com/v1/apps", {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "X-RapidAPI-Key": apiKey,
      Accept: "application/json",
    },
  }).catch(() => null);
  if (platform) {
    const text = await platform.text();
    const verdict = rapidVerdict(platform.status, text);
    if (verdict === "ok") return;
    if (verdict === "bad" && /invalid api key|invalid x-rapidapi-key|api key is invalid/.test(text.toLowerCase())) {
      throw new Error("That RapidAPI key was rejected.");
    }
  }
  const hosts: [string, string][] = [
    ["https://google-translate1.p.rapidapi.com/language/translate/v2/languages", "google-translate1.p.rapidapi.com"],
    ["https://wordsapiv1.p.rapidapi.com/words/hello", "wordsapiv1.p.rapidapi.com"],
  ];
  let reached = false;
  for (const [url, host] of hosts) {
    let res: Response;
    try {
      res = await fetch(url, {
        headers: {
          "X-RapidAPI-Key": apiKey,
          "X-RapidAPI-Host": host,
          Accept: "application/json",
        },
      });
    } catch {
      continue;
    }
    reached = true;
    const text = await res.text();
    const verdict = rapidVerdict(res.status, text);
    if (verdict === "ok") return;
    if (verdict === "bad") throw new Error("That RapidAPI key was rejected.");
  }
  if (!reached) throw new Error("Could not reach RapidAPI.");
  throw new Error("That RapidAPI key was rejected.");
}
export async function checkAccount(id: AccountId, apiKey: string): Promise<void> {
  if (id === "apify") {
    let res = await fetch("https://api.apify.com/v2/users/me", {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    });
    if (res.status === 401 || res.status === 403) {
      res = await fetch(`https://api.apify.com/v2/users/me?token=${encodeURIComponent(apiKey)}`, {
        headers: { Accept: "application/json" },
      });
    }
    if (!res.ok) throw new Error(await readError(res, apiKey));
    return;
  }
  if (id === "elevenlabs") {
    const res = await fetch("https://api.elevenlabs.io/v1/user", {
      headers: { "xi-api-key": apiKey, Accept: "application/json" },
    });
    if (!res.ok) throw new Error(await readError(res, apiKey));
    return;
  }
  if (id === "fish") {
    const res = await fetch("https://api.fish.audio/wallet/self/api-credit", {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    });
    if (!res.ok) throw new Error(await readError(res, apiKey));
    return;
  }
  await checkRapid(apiKey);
}
