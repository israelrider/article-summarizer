// POST /api/summarize  { url: string }
// validate URL (SSRF guard) → fetch page → extract text (Readability + linkedom)
// → Gemini summary → insert into Supabase → return the saved row.
import { fetchArticle, UserFacingError } from "@/lib/fetch-article";
import { summarize } from "@/lib/summarize";
import { supabaseAdmin, type Summary } from "@/lib/supabase";
import { env } from "@/lib/env";

export const maxDuration = 60;

// Global abuse cap: the app is public with no auth, so limit LLM spend per day.
const DAILY_LIMIT = Number(process.env.DAILY_SUMMARY_LIMIT) || 100;

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as { url?: unknown } | null;
    if (!body || typeof body.url !== "string" || !body.url.trim()) {
      throw new UserFacingError('Send JSON like { "url": "https://…" }.');
    }
    if (body.url.length > 2048) throw new UserFacingError("URL is too long.");

    const db = supabaseAdmin();
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { count, error: countError } = await db
      .from("summaries")
      .select("id", { count: "exact", head: true })
      .gte("created_at", since);
    if (countError) throw countError;
    if ((count ?? 0) >= DAILY_LIMIT) {
      throw new UserFacingError("Daily summary limit reached. Try again tomorrow.", 429);
    }

    const article = await fetchArticle(body.url);
    const summary = await summarize(article.text, article.title);

    const { data, error } = await db
      .from("summaries")
      .insert({ url: article.url, title: article.title, summary, model: env.geminiModel })
      .select("id, url, title, summary, model, created_at")
      .single<Summary>();
    if (error) throw error;

    return Response.json(data, { status: 201 });
  } catch (err) {
    if (err instanceof UserFacingError) {
      return Response.json({ error: err.message }, { status: err.status });
    }
    console.error("POST /api/summarize failed:", err);
    return Response.json({ error: "Something went wrong. Check the server logs." }, { status: 500 });
  }
}
