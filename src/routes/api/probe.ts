import { createFileRoute } from "@tanstack/react-router";
import { checkAccount, type AccountId } from "@/lib/kiln/accounts";
import { asKey, asProvider, checkProviderKey } from "@/lib/kiln/upstream";

const ACCOUNTS = new Set<AccountId>(["rapidapi", "apify", "elevenlabs", "fish"]);

export const Route = createFileRoute("/api/probe")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const body = (await request.json()) as { id?: unknown; apiKey?: unknown; customBase?: unknown };
          const id = body.id;
          const apiKey = asKey(body.apiKey);
          if (typeof id !== "string") throw new Error("Choose a key to test.");
          if (ACCOUNTS.has(id as AccountId)) await checkAccount(id as AccountId, apiKey);
          else await checkProviderKey(asProvider(id), apiKey, typeof body.customBase === "string" ? body.customBase : "");
          return Response.json({ ok: true });
        } catch (error) {
          const message = error instanceof Error ? error.message : "That key did not work.";
          return Response.json({ error: message }, { status: 400 });
        }
      },
    },
  },
});