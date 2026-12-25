import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Fills the Arabic and English versions of a garage's name, address and description,
// so the directory shows each garage in the app's current language whatever language it was added in.
// Safe to call more than once: it only fills fields that are still empty.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Content-Type": "application/json",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: corsHeaders });
}

const FIELDS = ["garage_name", "address", "description"] as const;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let id = "";
  try {
    const body = await req.json();
    id = String(body.id || "").trim();
  } catch {
    return json({ error: "bad request" }, 400);
  }
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "bad id" }, 400);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: row, error } = await admin
    .from("garage_listings")
    .select("id, garage_name, address, description, garage_name_ar, garage_name_en, address_ar, address_en, description_ar, description_en")
    .eq("id", id)
    .maybeSingle();
  if (error || !row) return json({ error: "not found" }, 404);

  const source: Record<string, string> = {};
  for (const f of FIELDS) {
    const v = String(row[f] || "").trim();
    if (v && (!row[`${f}_ar`] || !row[`${f}_en`])) source[f] = v;
  }
  if (!Object.keys(source).length) return json({ ok: true, skipped: true });

  const system = [
    "You translate garage directory entries for a car app used in the UAE, Saudi Arabia and Egypt.",
    "For each input field return an Arabic version and an English version.",
    "Arabic must be formal Modern Standard Arabic (not dialect), in Arabic script.",
    "Garage names: keep the brand identity. Translate descriptive words (e.g. Auto Electrical, Radiators, Garage, Workshop, Service Center) and write proper names in the other script by sound (e.g. Al Ain becomes the Arabic for Al Ain). Expand obvious abbreviations (Elect. = Electrical, Rad = Radiators).",
    "Translate the descriptive words of a name into real Arabic words (do not just write English words in Arabic letters); only proper names and brands are written by sound. 'Auto' in a garage name means cars. Use the everyday trade words car owners in the Gulf and Egypt use; the one exception is radiator, which is written by sound. The result should read like a real shop sign.",
    "Example: 'Al Barsha Auto Elect. & AC Garage' becomes Arabic 'كراج البرشاء لكهرباء وتكييف السيارات'; 'Star Radiator Workshop' becomes 'ورشة ستار للرديترات'.",
    "Addresses: translate area and city names to their common local form in each language.",
    "If a field is already in a language, keep that version as is, only cleaned of typos.",
    "Reply with JSON only, no markdown, using exactly these keys for the fields given: garage_name_ar, garage_name_en, address_ar, address_en, description_ar, description_en.",
  ].join(" ");

  let translated: Record<string, string> = {};
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "x-api-key": Deno.env.get("ANTHROPIC_API_KEY")!,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "claude-haiku-4-5",
        max_tokens: 1500,
        system,
        messages: [{ role: "user", content: JSON.stringify(source) }],
      }),
    });
    clearTimeout(timer);
    const data = await res.json();
    if (!res.ok) {
      console.error("anthropic error", res.status, JSON.stringify(data?.error || {}));
      return json({ error: "translation failed" }, 502);
    }
    const text = (data.content || []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("");
    const match = text.match(/\{[\s\S]*\}/);
    translated = match ? JSON.parse(match[0]) : {};
  } catch (err) {
    console.error("translate failed", err);
    return json({ error: "translation failed" }, 502);
  }

  const update: Record<string, string> = {};
  for (const f of Object.keys(source)) {
    for (const l of ["ar", "en"]) {
      const key = `${f}_${l}`;
      const v = String(translated[key] || "").trim().slice(0, 1500);
      if (v && !row[key]) update[key] = v;
    }
  }
  if (!Object.keys(update).length) return json({ ok: true, updated: 0 });

  const { error: upErr } = await admin.from("garage_listings").update(update).eq("id", id);
  if (upErr) {
    console.error("update failed", upErr);
    return json({ error: "save failed" }, 500);
  }
  return json({ ok: true, updated: Object.keys(update).length });
});
