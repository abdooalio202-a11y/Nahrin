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
    geminiModels = [...new Set([...want, ...ok.slice(0, 3), "gemini-2.5-flash"])];
  } catch {
    geminiModels = [...want, "gemini-2.5-flash", "gemini-2.5-flash-lite"];
  }
  return geminiModels;
}
// موديلات Groq تتبدل، فنسأل Groq شنو المتاح ونختار الأحسن
let groqModels = null;
async function pickGroq(key) {
  if (groqModels) return groqModels;
  const pref = ["openai/gpt-oss-120b", "moonshotai/kimi-k2", "meta-llama/llama-4-maverick", "qwen/qwen3", "meta-llama/llama-4-scout", "openai/gpt-oss-20b", "llama-3.3-70b", "llama-3.1-8b"];
  const rank = (id) => { const i = pref.findIndex((p) => id.startsWith(p)); return i < 0 ? 99 : i; };
  try {
    const r = await fetch("https://api.groq.com/openai/v1/models", { signal: AbortSignal.timeout(4000), headers: { Authorization: "Bearer " + key } });
    const j = await r.json();
    const ids = (j.data || []).map((m) => m.id).filter((id) => !/(whisper|tts|guard|compound|orpheus|playai|vision|safeguard|prompt)/i.test(id));
    ids.sort((a, b) => rank(a) - rank(b));
    groqModels = [...new Set([...(process.env.GROQ_MODEL ? [process.env.GROQ_MODEL] : []), ...ids.slice(0, 3)])];
  } catch { groqModels = [process.env.GROQ_MODEL || "openai/gpt-oss-120b"]; }
  return groqModels;
}
const groqExtra = (m) => (/gpt-oss/.test(m) ? { reasoning_effort: "low" } : {});
const GROQ_WEB_MODEL = process.env.GROQ_WEB_MODEL || "groq/compound";

// مهلة لحد ما يبدي الرد بس، مو لكل الجواب (حتى الأجوبة الطويلة ما تنگطع)
async function tfetch(url, opts, ms) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try { return await fetch(url, { ...opts, signal: c.signal }); } finally { clearTimeout(t); }
}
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
const badModel = new Set(); // موديلات Google شالتها
const restUntil = new Map(); // موديلات خلصت حصتها: نريحها دقيقتين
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
  const go = () => tfetch(url, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key }, body: JSON.stringify(gBody(model, system, messages, web)) }, web ? 9000 : 6000);
  let r = await go();
  if (r.status === 400 && !noThink.has(model)) { noThink.add(model); r = await go(); }
  if (!r.ok) { if (r.status === 404) badModel.add(model); if (r.status === 429) restUntil.set(model, Date.now() + 120000); throw new Error(`gemini ${model} ${r.status}: ${(await r.text()).slice(0, 160)}`); }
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

// بحث حقيقي بالنت عن طريق groq/compound (مجاني): يرجع الجواب ويا روابط المصادر
async function groqWeb(key, system, messages) {
  const r = await tfetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify({ model: GROQ_WEB_MODEL, temperature: 0.3, max_tokens: 2048, messages: [{ role: "system", content: system }, ...messages] }),
  }, 20000);
  if (!r.ok) throw new Error("compound " + r.status + ": " + (await r.text()).slice(0, 160));
  const j = await r.json(), msg = j.choices?.[0]?.message || {};
  const text = (msg.content || "").trim();
  if (!text) throw new Error("compound empty");
  const sources = [];
  for (const t of msg.executed_tools || []) for (const x of t?.search_results?.results || []) {
    if (String(x.url).startsWith("https://")) sources.push({ t: x.title || new URL(x.url).hostname, u: x.url });
  }
  return { text, sources: sources.slice(0, 6) };
}
const asStream = (o, engine) => new Response(o.text + "\n\u0000" + JSON.stringify(o.sources || []), { headers: { "Content-Type": "text/plain; charset=utf-8", "X-Engine": engine } });

// بث الجواب كلمة كلمة: نص عادي، وبالآخر سطر خاص بيه المصادر
async function geminiStream(key, system, messages, web) {
  const errs = [];
  for (const model of await pickGemini(key)) {
    if (badModel.has(model) || (restUntil.get(model) || 0) > Date.now()) continue;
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

// Groq: أسرع شي، يبث الجواب بنفس طريقة Gemini
async function groqStream(key, system, messages) {
  let r, GROQ_MODEL, errs = [];
  for (const m of await pickGroq(key)) {
    try {
      r = await tfetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body: JSON.stringify({ model: m, temperature: 0.8, max_tokens: 2048, stream: true, ...groqExtra(m), messages: [{ role: "system", content: system }, ...messages] }),
      }, 6000);
    } catch (e) { errs.push(m + " " + e.message); continue; }
    if (r.ok) { GROQ_MODEL = m; if (groqModels[0] !== m) groqModels = [m, ...groqModels.filter((x) => x !== m)]; break; }
    errs.push(m + " " + r.status + ": " + (await r.text()).slice(0, 120)); r = null;
  }
  if (!r) throw new Error("groq " + errs.join(" | "));
  const enc = new TextEncoder(), dec = new TextDecoder(), reader = r.body.getReader();
  const out = new ReadableStream({
    async start(ctrl) {
      let buf = "", any = false;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
            if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
            try { const t = JSON.parse(line.slice(5)).choices?.[0]?.delta?.content; if (t) { any = true; ctrl.enqueue(enc.encode(t)); } } catch {}
          }
        }
      } catch {}
      if (!any) ctrl.enqueue(enc.encode("ما وصلني جواب، عيدها."));
      ctrl.enqueue(enc.encode("\n\u0000[]"));
      ctrl.close();
    },
  });
  return new Response(out, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache", "X-Engine": "groq:" + GROQ_MODEL } });
}

async function groq(key, system, messages, web) {
  const errs = [];
  for (const m of web ? [GROQ_WEB_MODEL, ...(await pickGroq(key))] : await pickGroq(key)) {
    try {
      const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST", signal: AbortSignal.timeout(9000),
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body: JSON.stringify({ model: m, temperature: 0.8, max_tokens: 2048, ...groqExtra(m), messages: [{ role: "system", content: system }, ...messages] }),
      });
      if (!r.ok) { errs.push(m + " " + r.status + ": " + (await r.text()).slice(0, 120)); continue; }
      const j = await r.json();
      const text = j.choices?.[0]?.message?.content?.trim();
      if (text) return { text, sources: [], engine: "groq:" + m };
      errs.push(m + " empty");
    } catch (e) { errs.push(m + " " + e.message); }
  }
  throw new Error("groq " + errs.join(" | "));
}

export default async (req) => {
  const G = process.env.GEMINI_API_KEY, Q = process.env.GROQ_API_KEY;
  if (req.method === "GET") {
    const info = { ready: !!(G || Q), gemini: !!G, groq: !!Q };
    // افتح الرابط ويا ?test=1 حتى تجرب رسالة حقيقية وتشوف شنو يرد
    if (new URL(req.url).searchParams.get("test")) {
      const msg = [{ role: "user", content: "گول هلا بجملة وحدة بالعراقي" }];
      info.v = 8;
      if (G) { const t0 = Date.now(); try { const r = await gemini(G, "جاوب بالعراقي", msg, false); info.gemini_test = `${r.engine} ✓ ${Date.now() - t0}ms ${r.text.slice(0, 40)}`; } catch (e) { info.gemini_error = String(e.message).slice(0, 400); } }
      if (Q) { const t0 = Date.now(); try { const r = await groq(Q, "جاوب بالعراقي", msg, false); info.groq_test = `${r.engine} ✓ ${Date.now() - t0}ms ${r.text.slice(0, 40)}`; } catch (e) { info.groq_error = String(e.message).slice(0, 400); } try { info.groq_models = await pickGroq(Q); } catch {} }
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
  if (p.stream) {
    if (web && Q) { try { return asStream(await groqWeb(Q, system, messages), "groq:compound"); } catch {} }
    if (G) {
      try { return await geminiStream(G, system, messages, web); } catch {}
      if (web) { try { return await geminiStream(G, system, messages, false); } catch {} }
    }
    if (Q) { try { return await groqStream(Q, system, messages); } catch {} }
  }
  const tries = [];
  if (G) { tries.push(() => gemini(G, system, messages, web)); if (web) tries.push(() => gemini(G, system, messages, false)); }
  if (Q) { tries.push(() => groq(Q, system, messages, web)); if (web) tries.push(() => groq(Q, system, messages, false)); }
  const errs = [];
  for (const t of tries) { try { return json(await t()); } catch (e) { errs.push(e.message); } }
  return json({ error: "all_failed", detail: errs }, 502);
};
