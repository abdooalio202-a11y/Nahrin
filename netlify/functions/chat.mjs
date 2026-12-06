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
let groqVision = null;
async function pickGroqVision(key) {
  if (groqVision) return groqVision;
  const env = process.env.GROQ_VISION_MODEL ? [process.env.GROQ_VISION_MODEL] : [];
  try {
    const r = await fetch("https://api.groq.com/openai/v1/models", { signal: AbortSignal.timeout(3000), headers: { Authorization: "Bearer " + key } });
    const ids = ((await r.json()).data || []).map((m) => m.id).filter((id) => /(llama-4|vision|scout|maverick|-vl)/i.test(id) && !/guard/i.test(id));
    ids.sort((a, b) => (/maverick/.test(b) - /maverick/.test(a)) || (/scout/.test(b) - /scout/.test(a)));
    groqVision = [...new Set([...env, ...ids.slice(0, 2), "meta-llama/llama-4-scout-17b-16e-instruct"])];
  } catch { groqVision = [...env, "meta-llama/llama-4-scout-17b-16e-instruct"]; }
  return groqVision;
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
let geminiDownUntil = 0; // إذا Gemini علگ، نتركه 5 دقايق ونروح لـ Groq فوراً
const geminiDown = () => Date.now() < geminiDownUntil;
const markGeminiDown = () => { geminiDownUntil = Date.now() + 300000; };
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
  const go = () => tfetch(url, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key }, body: JSON.stringify(gBody(model, system, messages, web)) }, web ? 7000 : 4000);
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
  let tried = 0;
  for (const model of await pickGemini(key)) {
    if (tried >= 2) break;
    if (badModel.has(model) || (restUntil.get(model) || 0) > Date.now()) continue;
    tried++;
    let r;
    try { r = await gFetch(key, model, system, messages, web, true); } catch (e) { errs.push(e.message); continue; }
    if (geminiModels && geminiModels[0] !== model) geminiModels = [model, ...geminiModels.filter((m) => m !== model)];
    geminiDownUntil = 0;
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
  markGeminiDown();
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

// قراءة الصور والملفات: Gemini يشوف المرفق ويوصفه ويطلع عبارة بحث، وGroq احتياط للصور
async function describe(p, G, Q) {
  const f = p.file || {};
  const mime = String(f.mime || ""), data = String(f.data || "");
  if (!data || !/^(image\/(jpeg|png|webp|gif)|application\/pdf)$/.test(mime)) return json({ error: "bad_file" }, 400);
  if (data.length > 5_000_000) return json({ error: "too_big" }, 413);
  const question = String(p.question || "").slice(0, 500);
  const prompt = `حلل هذا المرفق بدقة، لأن وصفك راح يُستعمل حتى ندور بالنت ونجاوب المستخدم.
اكتب بالعربي:
1) وصف مفصل لكل شي بيه: الأشياء، الأماكن، المعالم، الماركات، الموديلات، الألوان، وأي كتابة أو أرقام انقلها حرفياً مثل ما مكتوبة.
2) إذا مستند أو PDF: لخص محتواه بالتفصيل وانقل العناوين والأسماء والتواريخ والأرقام المهمة.
3) لا تحاول تعرف هوية شخص حقيقي من ملامح وجهه. إذا اسمه مكتوب بالصورة انقله بس.
بالسطر الأخير اكتب بالضبط: QUERY: وبعدها أحسن عبارة بحث قصيرة (3 إلى 8 كلمات) حتى ندور عنها بالنت، مرتبطة بسؤال المستخدم.
سؤال المستخدم: «${question || "شنو هذا؟"}»`;
  const errs = [];
  const gem = async () => {
    if (!G || geminiDown()) throw new Error("gemini skipped");
    const models = (await pickGemini(G)).filter((m) => !badModel.has(m) && (restUntil.get(m) || 0) <= Date.now()).slice(0, 2);
    for (const model of models) {
      try {
        const r = await tfetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": G },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ inlineData: { mimeType: mime, data } }, { text: prompt }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 1500 } }),
        }, 8000);
        if (!r.ok) { if (r.status === 404) badModel.add(model); if (r.status === 429) restUntil.set(model, Date.now() + 120000); errs.push(model + " " + r.status); continue; }
        const j = await r.json();
        const text = (j.candidates?.[0]?.content?.parts || []).filter((x) => !x.thought).map((x) => x.text || "").join("").trim();
        if (text) return { text, engine: "gemini:" + model };
      } catch (e) { errs.push(model + " " + e.message); if (/abort/i.test(e.message)) markGeminiDown(); }
    }
    throw new Error("gemini failed");
  };
  const grq = async () => {
    if (!Q || !mime.startsWith("image/")) throw new Error("groq skipped");
    for (const vm of await pickGroqVision(Q)) {
      try {
        const r = await tfetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + Q },
          body: JSON.stringify({ model: vm, temperature: 0.2, max_tokens: 1500, messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: `data:${mime};base64,${data}` } }] }] }),
        }, 8000);
        if (!r.ok) { errs.push(vm + " " + r.status + ": " + (await r.text()).slice(0, 100)); continue; }
        const j = await r.json(); const text = j.choices?.[0]?.message?.content?.trim();
        if (text) return { text, engine: "groq:" + vm };
      } catch (e) { errs.push(vm + " " + e.message); }
    }
    throw new Error("groq failed");
  };
  // الاثنين سوه، وأول واحد يخلص هو اللي ناخذه؛ وبكل الأحوال ما نتجاوز 9 ثواني
  const cap = new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 9000));
  try { return json(await Promise.race([Promise.any([gem(), grq()]), cap])); } catch {}
  return json({ error: "describe_failed", detail: errs }, 502);
}

export default async (req) => {
  const G = process.env.GEMINI_API_KEY, Q = process.env.GROQ_API_KEY;
  if (req.method === "GET") {
    const info = { ready: !!(G || Q), gemini: !!G, groq: !!Q };
    // افتح الرابط ويا ?test=1 حتى تجرب رسالة حقيقية وتشوف شنو يرد
    if (new URL(req.url).searchParams.get("test")) {
      const msg = [{ role: "user", content: "گول هلا بجملة وحدة بالعراقي" }];
      info.v = 11; info.gemini_down = geminiDown();
      const cap = (pr, ms) => Promise.race([pr, new Promise((_, no) => setTimeout(() => no(new Error("أبطأ من " + ms + "ms")), ms))]);
      const t = async (name, fn) => { const t0 = Date.now(); try { const r = await cap(fn(), 7000); info[name] = `${r.engine} ✓ ${Date.now() - t0}ms ${r.text.slice(0, 40)}`; } catch (e) { info[name] = `✗ ${Date.now() - t0}ms ${String(e.message).slice(0, 200)}`; } };
      await Promise.all([
        G ? t("gemini_test", () => gemini(G, "جاوب بالعراقي", msg, false)) : null,
        Q ? t("groq_test", () => groq(Q, "جاوب بالعراقي", msg, false)) : null,
      ]);
    }
    return json(info);
  }
  if (!G && !Q) return json({ error: "no_keys" }, 503);
  let p;
  try { p = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
  if (p.mode === "describe") return describe(p, G, Q);
  const system = String(p.system || "").slice(0, 12000);
  const messages = (Array.isArray(p.messages) ? p.messages : []).slice(-12)
    .filter((m) => m && (m.role === "user" || m.role === "assistant"))
    .map((m) => ({ role: m.role, content: String(m.content).slice(0, 8000) }));
  if (!messages.length) return json({ error: "bad_request" }, 400);
  const web = !!p.web;
  if (p.stream) {
    if (web && Q) { try { return asStream(await groqWeb(Q, system, messages), "groq:compound"); } catch {} }
    // سباق: Gemini (عراقيّه أحسن) ياخذ سبق ثانيتين ونص، وإذا تأخر يدخل Groq، والأسرع يجاوب
    const wait = (ms) => new Promise((ok) => setTimeout(() => ok(null), ms));
    const useG = G && !(Q && geminiDown());
    const gem = useG ? geminiStream(G, system, messages, web).catch(() => null) : Promise.resolve(null);
    let first = await Promise.race([gem, wait(useG ? 1000 : 0)]);
    if (first) return first;
    if (Q) {
      const grq = groqStream(Q, system, messages).catch(() => null);
      first = await Promise.race([gem.then((r) => r || grq), grq.then((r) => r || gem)]);
      if (first) return first;
    } else {
      first = await gem; if (first) return first;
    }
  }
  const tries = [];
  if (G) { tries.push(() => gemini(G, system, messages, web)); if (web) tries.push(() => gemini(G, system, messages, false)); }
  if (Q) { tries.push(() => groq(Q, system, messages, web)); if (web) tries.push(() => groq(Q, system, messages, false)); }
  const errs = [];
  for (const t of tries) { try { return json(await t()); } catch (e) { errs.push(e.message); } }
  return json({ error: "all_failed", detail: errs }, 502);
};
