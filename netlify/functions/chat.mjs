// دالة Netlify: توصل نهرين بموديلات سريعة ومجانية (Gemini أو Groq)
// المفاتيح تنحط بإعدادات Netlify (Environment variables) وما تبين للزوار أبداً:
//   GEMINI_API_KEY  من aistudio.google.com   (الأفضل: عربي أدق + بحث Google)
//   GROQ_API_KEY    من console.groq.com      (احتياط: سريع كلش)
let geminiModels = null; // تنحسب مرة وحدة: الموديلات المتاحة لمفتاحك
async function pickGemini(key) {
  if (geminiModels) return geminiModels;
  const want = process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : [];
  try {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": key } });
    const j = await r.json();
    const ok = (j.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => m.name.replace(/^models\//, ""))
      .filter((n) => /^gemini-[\d.]+-flash/.test(n) && !/(image|tts|audio|live|thinking|exp|embedding)/.test(n));
    const ver = (n) => parseFloat((n.match(/gemini-([\d.]+)/) || [])[1] || 0);
    ok.sort((a, b) => (/lite/.test(a) - /lite/.test(b)) || (/preview/.test(a) - /preview/.test(b)) || ver(b) - ver(a));
    geminiModels = [...new Set([...want, ...ok.slice(0, 4), "gemini-2.5-flash", "gemini-2.5-flash-lite"])];
  } catch {
    geminiModels = [...want, "gemini-2.5-flash", "gemini-2.5-flash-lite"];
  }
  return geminiModels;
}
const GROQ_MODEL = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";
const GROQ_WEB_MODEL = process.env.GROQ_WEB_MODEL || "groq/compound";

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

async function gemini(key, system, messages, web) {
  const errs = [];
  for (const model of await pickGemini(key)) {
    try {
      const r = await geminiOne(key, model, system, messages, web);
      if (geminiModels && geminiModels[0] !== model) geminiModels = [model, ...geminiModels.filter((m) => m !== model)]; // نحفظ الموديل الشغال حتى يصير أول واحد
      return r;
    } catch (e) { errs.push(e.message); }
  }
  throw new Error(errs.join(" | "));
}
async function geminiOne(key, GEMINI_MODEL, system, messages, web) {
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: String(m.content) }] })),
    generationConfig: { temperature: 0.8, maxOutputTokens: 2048 },
  };
  if (web) body.tools = [{ google_search: {} }];
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`gemini ${GEMINI_MODEL} ${r.status}: ${(await r.text()).slice(0, 160)}`);
  const j = await r.json();
  const c = j.candidates?.[0];
  const text = (c?.content?.parts || []).map((p) => p.text || "").join("").trim();
  if (!text) throw new Error("gemini empty");
  const sources = (c?.groundingMetadata?.groundingChunks || [])
    .map((g) => g.web).filter((w) => w?.uri?.startsWith("https://"))
    .slice(0, 6).map((w) => ({ t: w.title || "مصدر", u: w.uri }));
  return { text, sources, engine: "gemini:" + GEMINI_MODEL };
}

async function groq(key, system, messages, web) {
  const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify({ model: web ? GROQ_WEB_MODEL : GROQ_MODEL, temperature: 0.8, max_tokens: 2048, messages: [{ role: "system", content: system }, ...messages] }),
  });
  if (!r.ok) throw new Error("groq " + r.status);
  const j = await r.json();
  const text = j.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error("groq empty");
  return { text, sources: [], engine: "groq" };
}

export default async (req) => {
  const G = process.env.GEMINI_API_KEY, Q = process.env.GROQ_API_KEY;
  if (req.method === "GET") {
    const info = { ready: !!(G || Q), gemini: !!G, groq: !!Q };
    // افتح الرابط ويا ?test=1 حتى تجرب رسالة حقيقية وتشوف شنو يرد
    if (new URL(req.url).searchParams.get("test")) {
      const msg = [{ role: "user", content: "گول هلا بجملة وحدة بالعراقي" }];
      try { info.gemini_models = G ? await pickGemini(G) : []; } catch {}
      if (G) { try { const r = await gemini(G, "جاوب بالعراقي", msg, false); info.gemini_test = r.engine + " ✓ " + r.text; } catch (e) { info.gemini_error = e.message; } }
      if (Q) { try { const r = await groq(Q, "جاوب بالعراقي", msg, false); info.groq_test = "✓ " + r.text; } catch (e) { info.groq_error = e.message; } }
    }
    return json(info);
  }
  if (!G && !Q) return json({ error: "no_keys" }, 503);
  let p;
  try { p = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
  const system = String(p.system || "").slice(0, 12000);
  const messages = (Array.isArray(p.messages) ? p.messages : []).slice(-12)
    .filter((m) => m && (m.role === "user" || m.role === "assistant"))
    .map((m) => ({ role: m.role, content: String(m.content).slice(0, 8000) }));
  if (!messages.length) return json({ error: "bad_request" }, 400);
  const web = !!p.web;
  const tries = [];
  if (G) { tries.push(() => gemini(G, system, messages, web)); if (web) tries.push(() => gemini(G, system, messages, false)); }
  if (Q) { tries.push(() => groq(Q, system, messages, web)); if (web) tries.push(() => groq(Q, system, messages, false)); }
  const errs = [];
  for (const t of tries) { try { return json(await t()); } catch (e) { errs.push(e.message); } }
  return json({ error: "all_failed", detail: errs }, 502);
};
