// دالة Netlify: توصل نهرين بموديلات سريعة ومجانية (Gemini أو Groq)
// المفاتيح تنحط بإعدادات Netlify (Environment variables) وما تبين للزوار أبداً:
//   GEMINI_API_KEY  من aistudio.google.com   (الأفضل: عربي أدق + بحث Google)
//   GROQ_API_KEY    من console.groq.com      (احتياط: سريع كلش)
let geminiModels = null, geminiAll = null; // تنحسب مرة وحدة: الموديلات المتاحة لمفتاحك
async function listGemini(key) {
  if (geminiAll) return geminiAll;
  try {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=300", { signal: AbortSignal.timeout(4000), headers: { "x-goog-api-key": key } });
    const j = await r.json();
    geminiAll = (j.models || []).filter((m) => (m.supportedGenerationMethods || []).includes("generateContent")).map((m) => m.name.replace(/^models\//, ""));
  } catch { geminiAll = []; }
  return geminiAll;
}
const ver = (n) => parseFloat((n.match(/-(\d+(?:\.\d+)?)/) || [])[1] || 0);
async function pickGemini(key) {
  if (geminiModels) return geminiModels;
  const want = process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : [];
  const all = await listGemini(key);
  const ok = all.filter((n) => /^gemini-[\d.]+-flash/.test(n) && !/(image|tts|audio|live|thinking|exp|embedding)/.test(n));
  ok.sort((a, b) => (/lite/.test(a) - /lite/.test(b)) || (/preview/.test(a) - /preview/.test(b)) || ver(b) - ver(a));
  geminiModels = [...new Set([...want, ...ok.slice(0, 3), "gemini-2.5-flash"])];
  return geminiModels;
}
// للصور: كل موديل إله حصة مجانية منفصلة، فنجرب flash ثم lite ثم Gemma (حصته كبيرة)
async function visionCandidates(key) {
  const all = await listGemini(key);
  const flash = all.filter((n) => /^gemini-[\d.]+-flash/.test(n) && !/(image|tts|audio|live|embedding)/.test(n)).sort((a, b) => (/lite/.test(a) - /lite/.test(b)) || ver(b) - ver(a));
  const gemma = all.filter((n) => /^gemma-\d/.test(n) && /-it$/.test(n) && !/(1b|2b|e2b|e4b)/.test(n)).sort((a, b) => ver(b) - ver(a) || (parseInt(b.match(/(\d+)b/)?.[1] || 0) - parseInt(a.match(/(\d+)b/)?.[1] || 0)));
  return [...new Set([...flash.filter((m) => !/lite/.test(m)).slice(0, 2), ...flash.filter((m) => /lite/.test(m)).slice(0, 2), ...gemma.slice(0, 2)])]
    .filter((m) => !badModel.has(m) && (restUntil.get(m) || 0) <= Date.now());
}
const GROQ_WEB_MODEL = process.env.GROQ_WEB_MODEL || "groq/compound";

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

// مهلة لحد ما يبدي الرد بس، مو لكل الجواب (حتى الأجوبة الطويلة ما تنگطع)
async function tfetch(url, opts, ms) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try { return await fetch(url, { ...opts, signal: c.signal }); } finally { clearTimeout(t); }
}
const TEST_PNG = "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";
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

async function gemini(key, system, messages, web) {
  const errs = [];
  for (const model of await pickGemini(key)) {
    if (badModel.has(model) || (restUntil.get(model) || 0) > Date.now()) continue;
    try {
      const r = await geminiOne(key, model, system, messages, web);
      if (geminiModels && geminiModels[0] !== model) geminiModels = [model, ...geminiModels.filter((m) => m !== model)];
      return r;
    } catch (e) { errs.push(e.message); }
  }
  throw new Error(errs.join(" | ") || "no gemini model");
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

// بحث مثل ChatGPT: Tavily يجيب صفحات حقيقية، وGroq يكتب جواب مرتب بيه أرقام المصادر [1] [2]
async function tavilyAnswer(T, Q, system, messages, query) {
  const r = await tfetch("https://api.tavily.com/search", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + T },
    body: JSON.stringify({ query: String(query).slice(0, 380), search_depth: "basic", max_results: 6, include_answer: false, include_raw_content: false }),
  }, 7000);
  if (!r.ok) throw new Error("tavily " + r.status);
  const res = ((await r.json()).results || []).filter((x) => String(x.url).startsWith("https://")).slice(0, 6);
  if (!res.length) throw new Error("tavily empty");
  const ctx = res.map((x, i) => `[${i + 1}] ${x.title}\n${x.published_date ? "التاريخ: " + x.published_date + "\n" : ""}${String(x.content || "").slice(0, 900)}`).join("\n\n");
  const sys = system + `\n\n## نتائج البحث (هسه من النت)\n${ctx}\n\n## شلون تكتب الجواب
- اعتمد على نتائج البحث بس. لا تكتب اسم أو تاريخ أو رقم أو منصب مو موجود بيها.
- بعد كل معلومة حط رقم مصدرها بين قوسين مربعين، مثل [1] أو [2][3].
- الترتيب: سطر أو سطرين جواب مباشر، بعدين نقاط مرقمة، كل نقطة تبدي بالتاريخ أو العنوان بالعريض (**...**)، وبالآخر **الخلاصة:** بسطر أو سطرين.
- إذا النتائج ما تجاوب السؤال گول بصراحة.`;
  const d = await groq(Q, sys, messages, false);
  return { text: d.text, sources: res.map((x) => ({ t: x.title || new URL(x.url).hostname, u: x.url })) };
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

// محرر اللهجة: ياخذ جواب Groq ويعيد كتابته بعراقي بغدادي بحت، ويبثه للمستخدم
const IRAQI_EDITOR = `انت محرر لهجة عراقية. وظيفتك: تعيد كتابة النص اللي يجيك باللهجة العراقية البغدادية المحكية البحتة، مثل ما يحچي شاب بغدادي ويا صديقه.
- حافظ على نفس المعنى والمعلومات والأرقام والأسماء والروابط والترتيب والنقاط والكلمات العريضة (**...**). لا تضيف ولا تحذف معلومات.
- لا تكتب أي مقدمة أو تعليق. اكتب النص المعدّل بس.
- خلي أرقام المصادر مثل [1] و[2] بنفس مكانها بالضبط.
- حوّل كل فصحى: سوف←راح، لا يوجد←ماكو، يوجد←اكو، يمكنك←تگدر، يجب←لازم، لماذا←ليش، ماذا←شنو، كيف←شلون، الذي/التي←اللي، الآن←هسه، جداً←كلش، كثير←هواية، قليل←شوية، هذه←هاي، هؤلاء←ذولة، أريد←أريد، لكن←بس، أيضاً←هم، حسناً←زين، غداً←باچر، أمس←البارحة، متى←شوكت، كم←شگد، أين←وين، من (للسؤال)←منو، هل←(احذفها)، ليس←مو، أنا←آني، نحن←إحنا، أنتم←إنتو، هم←همه، مع←ويّا، لدي←عندي، أعطني←انطيني، انظر←شوف، اذهب←روح، تعال←تعال، أصبح←صار، يقول←يگول، قال←گال.
- استعمل گ وچ: گال، يگدر، باچر، چان، هيچ.
- إذا النص بيه شي رسمي طلبه المستخدم (كتاب رسمي أو رسالة رسمية)، خلي الكتاب نفسه مثل ما هو، وعدّل بس الكلام اللي حواليه.
- لا تستعمل لهجات ثانية (مصري، خليجي، شامي): ممنوع وايد، زي، عشان، كدا، هلق، شو، ليه، إيش، دحين.`;
async function iraqiStream(key, draft, sources) {
  const enc = new TextEncoder();
  const tail = "\n\u0000" + JSON.stringify(sources || []);
  try {
    const r = await groqStream(key, IRAQI_EDITOR, [{ role: "user", content: draft }]);
    const reader = r.body.getReader(), dec = new TextDecoder();
    const out = new ReadableStream({
      async start(ctrl) {
        let buf = "";
        for (;;) {
          const { done, value } = await reader.read(); if (done) break;
          buf += dec.decode(value, { stream: true });
          const cut = buf.indexOf("\u0000");
          if (cut >= 0) { ctrl.enqueue(enc.encode(buf.slice(0, cut))); buf = ""; break; }
          ctrl.enqueue(enc.encode(buf)); buf = "";
        }
        ctrl.enqueue(enc.encode(tail)); ctrl.close();
      },
    });
    return new Response(out, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache", "X-Engine": (r.headers.get("X-Engine") || "groq") + "+iraqi" } });
  } catch {
    return new Response(draft + tail, { headers: { "Content-Type": "text/plain; charset=utf-8", "X-Engine": "draft" } });
  }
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
    if (!G) throw new Error("no gemini");
    for (const model of (await visionCandidates(G)).slice(0, 4)) {
      try {
        const r = await tfetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": G },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ inlineData: { mimeType: mime, data } }, { text: prompt }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 1500 } }),
        }, 4500);
        if (!r.ok) { if (r.status === 404) badModel.add(model); if (r.status === 429) restUntil.set(model, Date.now() + 600000); errs.push(model + " " + r.status); continue; }
        const j = await r.json();
        const text = (j.candidates?.[0]?.content?.parts || []).filter((x) => !x.thought).map((x) => x.text || "").join("").trim();
        if (text) return { text, engine: "gemini:" + model };
        errs.push(model + " empty");
      } catch (e) { errs.push(model + " " + e.message); }
    }
    throw new Error("gemini failed");
  };
  const pol = async () => {
    if (!mime.startsWith("image/")) throw new Error("pollinations skipped");
    const r = await tfetch("https://text.pollinations.ai/openai", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "openai-fast", private: true, messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: `data:${mime};base64,${data}` } }] }] }),
    }, 8500);
    if (!r.ok) { errs.push("pollinations " + r.status); throw new Error("pollinations failed"); }
    const text = (await r.json()).choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error("pollinations empty");
    return { text, engine: "pollinations" };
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
  try { return json(await Promise.race([Promise.any([gem(), grq(), pol()]), cap])); } catch {}
  return json({ error: "describe_failed", detail: errs.slice(0, 8) }, 502);
}

export default async (req) => {
  const G = process.env.GEMINI_API_KEY, Q = process.env.GROQ_API_KEY;
  if (req.method === "GET") {
    const info = { ready: !!(G || Q), gemini: !!G, groq: !!Q, tavily: !!process.env.TAVILY_API_KEY };
    // افتح الرابط ويا ?test=1 حتى تجرب رسالة حقيقية وتشوف شنو يرد
    if (new URL(req.url).searchParams.get("test") === "vision") {
      const t0 = Date.now();
      const r = await describe({ file: { mime: "image/png", data: TEST_PNG }, question: "شنو مكتوب؟" }, G, Q);
      return json({ v: 12, ms: Date.now() - t0, status: r.status, result: await r.json(), vision: G ? await visionCandidates(G) : [] });
    }
    if (new URL(req.url).searchParams.get("test")) {
      const msg = [{ role: "user", content: "گول هلا بجملة وحدة بالعراقي" }];
      info.v = 13; info.gemini_down = geminiDown();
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
    const T = process.env.TAVILY_API_KEY;
    if (web && Q && T) { try { const w = await tavilyAnswer(T, Q, system, messages, p.query || messages.at(-1).content); return await iraqiStream(Q, w.text, w.sources); } catch {} }
    if (web && Q) { try { const w = await groqWeb(Q, system, messages); return await iraqiStream(Q, w.text, w.sources); } catch {} }
    // سباق: Gemini (عراقيّه أحسن) ياخذ سبق ثانيتين ونص، وإذا تأخر يدخل Groq، والأسرع يجاوب
    const wait = (ms) => new Promise((ok) => setTimeout(() => ok(null), ms));
    const useG = G && !(Q && geminiDown());
    const gem = useG ? geminiStream(G, system, messages, web).catch(() => null) : Promise.resolve(null);
    let first = await Promise.race([gem, wait(useG ? 1000 : 0)]);
    if (first) return first;
    if (Q) {
      const grq = (async () => iraqiStream(Q, (await groq(Q, system, messages, false)).text, []))().catch(() => null);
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
