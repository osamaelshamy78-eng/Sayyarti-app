import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Content-Type": "application/json",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: corsHeaders });
}

const VALID_CATEGORIES = ["engine", "electrical", "ac", "brakes", "general"];
const COUNTRY_LABELS: Record<string, string> = {
  uae: "United Arab Emirates (AED)",
  ksa: "Saudi Arabia (SAR)",
  egypt: "Egypt (EGP)",
};

async function fetchWithTimeout(url: string, options: Record<string, unknown>, timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Share of letters in the text that are Arabic script (0..1)
function arabicRatio(text: string) {
  const letters = text.match(/\p{L}/gu) || [];
  if (!letters.length) return 1;
  const arabic = text.match(/[؀-ۿ]/g) || [];
  return arabic.length / letters.length;
}

// Safety net: if the model still answered in English for an Arabic user, translate it
async function translateToArabic(text: string): Promise<string> {
  try {
    const res = await fetchWithTimeout(
      "https://api.anthropic.com/v1/messages",
      {
        method: "POST",
        headers: {
          "x-api-key": Deno.env.get("ANTHROPIC_API_KEY")!,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "claude-haiku-4-5",
          max_tokens: 900,
          system: "Translate the user's text into clear, simple Arabic (Arabic script) for car owners in the UAE, Saudi Arabia and Egypt. Keep numbers, prices and currency codes as they are. Plain text only, no markdown. If there is a final line starting with CATEGORY:, copy that line unchanged in English. Output only the translation, nothing else.",
          messages: [{ role: "user", content: text }],
        }),
      },
      15000
    );
    if (!res.ok) return text;
    const data = await res.json();
    const out = Array.isArray(data.content)
      ? data.content.filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("\n").trim()
      : "";
    return out || text;
  } catch (err) {
    console.error("translate failed:", err);
    return text;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  // Timing markers: show in Supabase function logs where the time is spent
  const t0 = Date.now();
  const lap = (step: string) => console.log(`[timing] ${step}: ${Date.now() - t0}ms`);
  lap("request received");

  const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
  const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  const authHeader = req.headers.get("Authorization") || "";
  const jwt = authHeader.replace(/^Bearer\s+/i, "");
  if (!jwt) return json({ error: "لازم تسجل دخول الأول", needsLogin: true }, 401);

  const anonClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const { data: userData, error: userErr } = await anonClient.auth.getUser(jwt);
  if (userErr || !userData?.user) {
    return json({ error: "لازم تسجل دخول الأول", needsLogin: true }, 401);
  }
  const userId = userData.user.id;
  lap("auth checked");

  const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });
  const adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  const { data: accessData, error: accessErr } = await userClient.rpc("check_and_consume_access", {
    p_feature: "diagnosis",
  });
  if (accessErr) {
    console.error("access check failed", accessErr);
    return json({ error: "حصل خطأ، حاول تاني" }, 500);
  }
  if (!accessData?.allowed) {
    return json({ error: "خلصت المحاولة المجانية، لازم تشتري كريديتس", needsCredits: true, creditsRemaining: accessData?.creditsRemaining ?? 0 }, 402);
  }
  const accessMode: string = accessData.mode;
  lap("access checked");

  const refund = () => adminClient.rpc("refund_access", { p_user_id: userId, p_feature: "diagnosis", p_mode: accessMode });

  try {
    const body = await req.json();
    lap("body parsed");
    const action = body.action === "cost" ? "cost" : "diagnose";
    const lang = String(body.lang || "ar").trim().slice(0, 5) === "en" ? "en" : "ar";
    console.log(`[lang] received="${body.lang}" using="${lang}" action=${action}`);
    const outputLanguage = lang === "en" ? "English" : "Arabic";
    const languageSystem = lang === "en"
      ? "Always write your entire reply in English."
      : "You are replying to an Arabic-speaking car owner in the UAE, Saudi Arabia or Egypt. Write your ENTIRE reply in Arabic (Arabic script), simple and clear. Do not write English sentences. You may add an English part name in parentheses only when it helps. The only exception is the final CATEGORY line when one is requested, which must stay exactly in English.";
    const userDescription = String(body.description || "").trim().slice(0, 500);

    // ---------------- ACTION: DIAGNOSE (image-based, no web search, fast) ----------------
    if (action === "diagnose") {
      const singleImage = String(body.imageBase64 || "").trim();
      const incomingFrames = Array.isArray(body.imagesBase64) ? body.imagesBase64 : [];
      const frames = incomingFrames.filter((item: unknown) => typeof item === "string" && item.trim()).slice(0, 8);
      if (!frames.length && singleImage) frames.push(singleImage);

      if (!frames.length) {
        await refund();
        return json({ error: lang === "en" ? "A photo or video is required" : "الصورة أو الفيديو مطلوبين" }, 400);
      }

      const mediaType = String(body.mediaType || "image/jpeg").startsWith("image/")
        ? String(body.mediaType || "image/jpeg")
        : "image/jpeg";

      const content: Array<Record<string, unknown>> = [];
      frames.forEach((frame: string, index: number) => {
        content.push({ type: "image", source: { type: "base64", media_type: mediaType, data: frame } });
        if (frames.length > 1 && index < frames.length - 1) {
          content.push({ type: "text", text: `Frame ${index + 1} of ${frames.length}` });
        }
      });

      const basePrompt = frames.length > 1
        ? "You are an expert car mechanic. These are consecutive frames from a short video of the same problem. Analyze the frames as one video, not as separate unrelated images. Focus on what changes between frames, motion, leaks, smoke, damage, or any abnormal movement visible. Identify: 1) what most likely appears on screen, 2) the clear problem or fault, 3) what changed or appeared across the sequence, 4) a quick tip for the user. If the frames are insufficient, say so clearly."
        : "You are an expert car mechanic. Look at this photo of a car part or problem and identify: 1) what is most likely shown, 2) whether there is a clear problem (leak, rust, damage), 3) a quick tip for the user.";

      const descPart = userDescription
        ? (basePrompt + "\n\nUser's own description of the problem (use this as important extra context alongside your analysis of the photo/video, do not ignore it): " + userDescription)
        : basePrompt;

      const formatInstruction = `\n\nIMPORTANT: Respond entirely in ${outputLanguage}, as plain text only (no markdown, no asterisks, no headers). Be concise: keep the whole answer under 130 words. Mention that this is guidance and not a substitute for a qualified mechanic when the issue seems serious. Then, on one new final line, add exactly (no extra words): CATEGORY: x where x is exactly one of: engine, electrical, ac, brakes, general (pick the best match).`;

      content.push({ type: "text", text: descPart + formatInstruction });

      let anthropicRes: Response;
      try {
        anthropicRes = await fetchWithTimeout(
          "https://api.anthropic.com/v1/messages",
          {
            method: "POST",
            headers: {
              "x-api-key": Deno.env.get("ANTHROPIC_API_KEY")!,
              "anthropic-version": "2023-06-01",
              "content-type": "application/json",
            },
            body: JSON.stringify({ model: "claude-sonnet-4-6", max_tokens: 600, system: languageSystem, messages: [{ role: "user", content }] }),
          },
          35000
        );
      } catch (timeoutErr) {
        console.error("diagnose fetch aborted:", timeoutErr);
        await refund();
        return json({ error: lang === "en" ? "The service is taking too long, please try again" : "الخدمة بتاخد وقت طويل، جرب تاني" }, 503);
      }
      lap(`AI diagnose responded (${frames.length} image(s))`);

      const aiData = await anthropicRes.json();
      if (!anthropicRes.ok) {
        console.error("anthropic error", anthropicRes.status, JSON.stringify(aiData?.error || {}));
        await refund();
        const errType = aiData?.error?.type;
        const msg = lang === "en"
          ? (errType === "overloaded_error" ? "The service is busy right now, please try again shortly" : "Something went wrong, please try again")
          : (errType === "overloaded_error" ? "الخدمة مزدحمة دلوقتي، جرب تاني بعد شوية" : "حصل خطأ في التحليل، حاول تاني");
        return json({ error: msg }, 503);
      }

      const textBlocks = Array.isArray(aiData.content)
        ? aiData.content.filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text)
        : [];
      let diagnosis = textBlocks.join("\n").trim().replace(/\*\*/g, "") || (lang === "en" ? "Could not analyze this file, try a clearer photo or video" : "معرفش أحلل الملف ده، جرب صورة أو فيديو أوضح");

      let category = "general";
      const catMatch = diagnosis.match(/CATEGORY:\s*(\w+)/i);
      if (catMatch && VALID_CATEGORIES.includes(catMatch[1].toLowerCase())) category = catMatch[1].toLowerCase();
      diagnosis = diagnosis.replace(/CATEGORY:\s*\w+\s*$/i, "").trim();

      if (lang === "ar" && arabicRatio(diagnosis) < 0.5) {
        console.log("[lang] diagnosis came back in English, translating");
        diagnosis = await translateToArabic(diagnosis);
        lap("diagnosis translated");
      }

      lap("diagnose done");
      return json({ diagnosis, category, accessMode, creditsRemaining: accessData.creditsRemaining });
    }

    // ---------------- ACTION: COST (text + web search, no image, no vision) ----------------
    const country = String(body.country || "").trim().slice(0, 10);
    const carMakeModel = String(body.carMakeModel || "").trim().slice(0, 80);
    const carYear = String(body.carYear || "").trim().slice(0, 4);
    const category = String(body.category || "general").trim().slice(0, 20);

    if (!country || !carMakeModel || !carYear || !userDescription) {
      await refund();
      return json({ error: lang === "en" ? "Please fill in the car details and describe the problem" : "لازم تكتب بيانات السيارة ووصف المشكلة الأول" }, 400);
    }

    const countryLabel = COUNTRY_LABELS[country] || country;
    const diagnosisContext = String(body.diagnosis || "").trim().slice(0, 1200);
    console.log(`[cost] car="${carMakeModel} ${carYear}" country=${country} category=${category} desc="${userDescription}" hasDiagnosis=${!!diagnosisContext}`);
    const costPrompt = `You are an experienced car repair pricing expert for the Middle East market. Estimate realistic repair costs for the problem below.\n\nCar: ${carMakeModel}, year ${carYear}\nCountry: ${countryLabel}\nFault category: ${category}\nProblem description from the owner: ${userDescription}`
      + (diagnosisContext ? `\nEarlier photo diagnosis of the same problem: ${diagnosisContext}` : "")
      + `\n\nPricing rules:\n- Price what a good independent garage would most likely actually do, not the worst case. Mechanics always try the simplest fix first.\n- Respect severity words in the description (light, small, slight, minor, seeping, or the Arabic equivalents meaning light/minor/a few drops). A light or minor problem usually needs a small repair, not a full part replacement.\n- Give 2 tiers: 1) the most likely, simplest fix (example for a light oil pan leak: tightening or replacing the drain plug and its washer, or resealing / replacing the oil pan gasket), 2) the worst case only if the simple fix does not solve it (example: replacing the whole oil pan). Say clearly which tier is more likely.\n- Use one web search for real local prices of these specific repairs on this car in ${countryLabel}. If the results are thin, use typical local independent-garage rates.\n\nIMPORTANT: Respond entirely in ${outputLanguage}, as plain text only (no markdown, no asterisks, no headers), max 100 words: each tier on its own line with a price range in the local currency (parts + labor), then one short line saying this is an approximate estimate, not an official quote.`;

    let costRes: Response;
    try {
      costRes = await fetchWithTimeout(
        "https://api.anthropic.com/v1/messages",
        {
          method: "POST",
          headers: {
            "x-api-key": Deno.env.get("ANTHROPIC_API_KEY")!,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: "claude-sonnet-4-6",
            max_tokens: 500,
            system: languageSystem,
            messages: [{ role: "user", content: costPrompt }],
            tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 1 }],
          }),
        },
        35000
      );
    } catch (timeoutErr) {
      console.error("cost fetch aborted:", timeoutErr);
      await refund();
      return json({ error: lang === "en" ? "The service is taking too long, please try again" : "الخدمة بتاخد وقت طويل، جرب تاني" }, 503);
    }
    lap("AI cost responded");

    const costData = await costRes.json();
    if (!costRes.ok) {
      console.error("anthropic cost error", costRes.status, JSON.stringify(costData?.error || {}));
      await refund();
      const errType = costData?.error?.type;
      const msg = lang === "en"
        ? (errType === "overloaded_error" ? "The service is busy right now, please try again shortly" : "Something went wrong, please try again")
        : (errType === "overloaded_error" ? "الخدمة مزدحمة دلوقتي، جرب تاني بعد شوية" : "حصل خطأ في التحليل، حاول تاني");
      return json({ error: msg }, 503);
    }

    const textBlocks = Array.isArray(costData.content)
      ? costData.content.filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text)
      : [];
    let estimatedCost = textBlocks.join("\n").trim().replace(/\*\*/g, "");
    if (!estimatedCost) {
      estimatedCost = lang === "en" ? "Could not produce an estimate, please try again." : "معرفناش نوصل لتقدير دلوقتي، جرب تاني كمان شوية.";
    } else if (lang === "ar" && arabicRatio(estimatedCost) < 0.5) {
      console.log("[lang] cost came back in English, translating");
      estimatedCost = await translateToArabic(estimatedCost);
      lap("cost translated");
    }

    lap("cost done");
    return json({ estimatedCost, accessMode, creditsRemaining: accessData.creditsRemaining });
  } catch (e) {
    console.error(e);
    await refund();
    return json({ error: "Unexpected error" }, 500);
  }
});
