// دالة Netlify: تجيب آخر الأخبار من Google News بالعربي (العراق) وترجعها JSON لموقع نهرين
export default async (req) => {
  const q = (new URL(req.url).searchParams.get("q") || "").trim().slice(0, 120);
  // بدون كلمات بحث: أهم أخبار العراق هسه. ويا كلمات: أخبار آخر أسبوع عن الموضوع
  const url = q
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(q + " when:7d")}&hl=ar&gl=IQ&ceid=IQ:ar`
    : `https://news.google.com/rss?hl=ar&gl=IQ&ceid=IQ:ar`;
  try {
    const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 NahrainBot" } });
    const xml = await r.text();
    const pick = (s, tag) => (s.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`)) || [])[1] || "";
    const clean = (s) => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
    const items = (xml.match(/<item>[\s\S]*?<\/item>/g) || []).slice(0, 8).map((it) => ({
      title: clean(pick(it, "title")),
      url: clean(pick(it, "link")),
      date: clean(pick(it, "pubDate")),
      source: clean(pick(it, "source")),
    }));
    return new Response(JSON.stringify({ items }), {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=600" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ items: [], error: "fetch_failed" }), { status: 502, headers: { "Content-Type": "application/json" } });
  }
};
