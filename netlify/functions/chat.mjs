// دالة Netlify: توصل نهرين بموديلات سريعة ومجانية (Gemini أو Groq)
// المفاتيح تنحط بإعدادات Netlify (Environment variables) وما تبين للزوار أبداً:
//   GEMINI_API_KEY  من aistudio.google.com   (الأفضل: عربي أدق + بحث Google)
//   GROQ_API_KEY    من console.groq.com      (احتياط: سريع كلش)
let geminiModels = null; // تنحسب مرة وحدة: الموديلات المتاحة لمفتاحك
async function pickGemini(key) {
  if (geminiModels) return geminiModels;
  const want = process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : [];
  try {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { signal: AbortSignal.timeout(4000), headers: { "x-goog-api-key": key } });
    const j = await r.json();
    const ok = (j.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => m.name.replace(/^models\//, ""))
      .filter((n) => /^gemini-[\d.]+-flash/.test(n) && !/(image|tts|audio|live|thinking|exp|embedding)/.test(n));
    const ver = (n) => parseFloat((n.match(/gemini-([\d.]+)/) || [])[1] || 0);
    ok.sort((a, b) => (/lite/.test(a) - /lite/.test(b)) || (/preview/.test(a) - /preview/.test(b)) || ver(b) - ver(a));
    geminiModels = [...new Set([...want, "gemini-2.5-flash", ...ok.slice(0, 3), "gemini-2.5-flash-lite"])];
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
// تقليل وقت "التفكير" حتى يجاوب أسرع
const noThink = new Set(); // موديلات رفضت إعداد التفكير
function gBody(model, system, messages, web) {
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: String(m.content) }] })),
    generationConfig: { temperature: 0.8, maxOutputTokens: 2048 },
  };
  if (!noThink.has(model)) body.generationConfig.thinkingConfig = /gemini-2\./.test(model) ? { thinkingBudget: 0 } : { thinkingLevel: "minimal" };
  if (web) body.tools = [{ google_search: {} }];
  return body;
}
async function gFetch(key, model, system, messages, web, stream) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`;
  const go = () => fetch(url, { signal: AbortSignal.timeout(stream ? 9000 : 8000), method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key }, body: JSON.stringify(gBody(model, system, messages, web)) });
  let r = await go();
  if (r.status === 400 && !noThink.has(model)) { noThink.add(model); r = await go(); }
  if (!r.ok) throw new Error(`gemini ${model} ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return r;
}
const srcOf = (c) => (c?.groundingMetadata?.groundingChunks || [])
  .map((g) => g.web).filter((w) => w?.uri?.startsWith("https://")).map((w) => ({ t: w.title || "مصدر", u: w.uri }));
async function geminiOne(key, GEMINI_MODEL, system, messages, web) {
  const r = await gFetch(key, GEMINI_MODEL, system, messages, web, false);
  const j = await r.json();
  const c = j.candidates?.[0];
  const text = (c?.content?.parts || []).map((p) => p.text || "").join("").trim();
  if (!text) throw new Error("gemini empty");
  const sources = (c?.groundingMetadata?.groundingChunks || [])
    .map((g) => g.web).filter((w) => w?.uri?.startsWith("https://"))
    .slice(0, 6).map((w) => ({ t: w.title || "مصدر", u: w.uri }));
  return { text, sources, engine: "gemini:" + GEMINI_MODEL };
}

// بث الجواب كلمة كلمة: نص عادي، وبالآخر سطر خاص بيه المصادر
async function geminiStream(key, system, messages, web) {
  const errs = [];
  for (const model of await pickGemini(key)) {
    let r;
    try { r = await gFetch(key, model, system, messages, web, true); } catch (e) { errs.push(e.message); continue; }
    if (geminiModels && geminiModels[0] !== model) geminiModels = [model, ...geminiModels.filter((m) => m !== model)];
    const enc = new TextEncoder(), dec = new TextDecoder();
    const reader = r.body.getReader();
    const out = new ReadableStream({
      async start(ctrl) {
        let buf = "", sources = [], any = false;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let i;
            while ((i = buf.indexOf("\n")) >= 0) {
              const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
              if (!line.startsWith("data:")) continue;
              try {
                const c = JSON.parse(line.slice(5)).candidates?.[0];
                const t = (c?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
                if (t) { any = true; ctrl.enqueue(enc.encode(t)); }
                const s = srcOf(c); if (s.length) sources = s;
              } catch {}
            }
          }
        } catch {}
        if (!any) ctrl.enqueue(enc.encode("ما وصلني جواب، عيدها."));
        ctrl.enqueue(enc.encode("\n\u0000" + JSON.stringify(sources.slice(0, 6))));
        ctrl.close();
      },
    });
    return new Response(out, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache", "X-Engine": "gemini:" + model } });
  }
  throw new Error(errs.join(" | "));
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
      info.v = 4;
      if (G) {
        const models = (await pickGemini(G)).slice(0, 5);
        info.gemini = await Promise.all(models.map(async (m) => {
          const t0 = Date.now();
          try { const r = await geminiOne(G, m, "جاوب بالعراقي", msg, false); return `${m} ✓ ${Date.now() - t0}ms ${r.text.slice(0, 40)}`; }
          catch (e) { return `${m} ✗ ${Date.now() - t0}ms ${String(e.message).slice(0, 120)}`; }
        }));
      }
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
  if (p.stream && G) {
    try { return await geminiStream(G, system, messages, web); } catch {}
    if (web) { try { return await geminiStream(G, system, messages, false); } catch {} }
  }
  const tries = [];
  if (G) { tries.push(() => gemini(G, system, messages, web)); if (web) tries.push(() => gemini(G, system, messages, false)); }
  if (Q) { tries.push(() => groq(Q, system, messages, web)); if (web) tries.push(() => groq(Q, system, messages, false)); }
  const errs = [];
  for (const t of tries) { try { return json(await t()); } catch (e) { errs.push(e.message); } }
  return json({ error: "all_failed", detail: errs }, 502);
};
