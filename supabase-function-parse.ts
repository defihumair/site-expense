// parse — second opinion for rows the local parser could not place.
// The app always parses locally first; this is called only for shaky rows,
// so it costs nothing on the entries that already work and never blocks offline use.

const KEY = Deno.env.get("GEMINI_API_KEY") ?? "";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

let MODEL = Deno.env.get("GEMINI_MODEL") ?? "";
async function model(): Promise<string> {
  if (MODEL) return MODEL;
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${KEY}`);
  const j = await r.json();
  const names: string[] = (j.models ?? [])
    .filter((m: any) => (m.supportedGenerationMethods ?? []).includes("generateContent"))
    .map((m: any) => String(m.name).replace(/^models\//, ""));
  MODEL =
    names.find((n) => /flash-lite/i.test(n)) ??
    names.find((n) => /flash/i.test(n)) ??
    names.find((n) => /lite|mini|small/i.test(n)) ??
    names[0] ?? "gemini-flash-latest";
  return MODEL;
}

const SCHEMA = {
  type: "object",
  properties: {
    rows: {
      type: "array",
      items: {
        type: "object",
        properties: {
          category: { type: "string" },
          item: { type: "string" },
          qty: { type: "number" },
          unit_rate: { type: "number" },
          amount: { type: "number" },
          vendor: { type: "string" },
        },
        required: ["category", "amount"],
      },
    },
  },
  required: ["rows"],
};

function prompt(text: string, cats: string[], learned: { phrase: string; code: string }[], alts: string[]) {
  const examples = learned.slice(0, 40).map((l) => `"${l.phrase}" -> ${l.code}`).join("\n");
  return `A foreman on a house construction site in Pakistan spoke this expense note.
He mixes Urdu, Roman Urdu and English, speaks in full sentences, and often reports
several expenses in one breath.

Split it into one row per expense.

Rules:
- category MUST be one of exactly these codes: ${cats.join(", ")}
- amount is the rupees actually spent. "hazaar"=1000, "lakh"=100000, "sau"=100,
  "derh"=1.5x, "dhai"=2.5x, "saarhe"=x.5
- qty is how many men, bags, trolleys, feet; unit_rate is per unit if he said one
- item: a few words of detail in his own words. vendor: the shop or supplier if named
- if an expense has no amount, still return the row with amount 0
- return ONLY rows he actually said. Never invent an expense.
${examples ? `\nThis crew's own words, learned from past corrections:\n${examples}\n` : ""}
${alts.length ? `\nSpeech recognition was unsure. Its best guess is the note below, but these are
the other things it thought it heard. A word that looks wrong in the note may be right
in one of these. Use whichever reading makes sense for a building site.
${alts.map((a, i) => `guess ${i + 2}: "${a}"`).join("\n")}\n` : ""}
Note: "${text}"`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    if (!KEY) return new Response(JSON.stringify({ rows: [], error: "no key" }), { headers: { ...CORS, "Content-Type": "application/json" } });
    const { text, cats, learned, alts } = await req.json();
    if (!text || !Array.isArray(cats) || !cats.length) {
      return new Response(JSON.stringify({ rows: [] }), { headers: { ...CORS, "Content-Type": "application/json" } });
    }
    const m = await model();
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{
            parts: [{
              text: prompt(
                String(text).slice(0, 2000),
                cats,
                learned ?? [],
                (Array.isArray(alts) ? alts : []).slice(0, 3).map((a: string) => String(a).slice(0, 2000)),
              ),
            }],
          }],
          generationConfig: { temperature: 0, responseMimeType: "application/json", responseSchema: SCHEMA },
        }),
      },
    );
    const j = await res.json();
    const raw = j?.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}";
    let rows: any[] = [];
    try { rows = JSON.parse(raw).rows ?? []; } catch { rows = []; }
    rows = rows
      .filter((r) => r && cats.includes(r.category))
      .slice(0, 20)
      .map((r) => ({
        category: r.category,
        item: typeof r.item === "string" ? r.item.slice(0, 120) : "",
        vendor: typeof r.vendor === "string" ? r.vendor.slice(0, 80) : "",
        qty: Number(r.qty) > 0 ? Number(r.qty) : null,
        unit_rate: Number(r.unit_rate) > 0 ? Math.round(Number(r.unit_rate)) : null,
        amount: Number(r.amount) > 0 ? Math.round(Number(r.amount)) : null,
      }));
    return new Response(JSON.stringify({ rows, model: m }), { headers: { ...CORS, "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ rows: [], error: String(e) }), { headers: { ...CORS, "Content-Type": "application/json" } });
  }
});
