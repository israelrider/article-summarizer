// POST /api/summarize  { url: string }
// Pipeline (next step): validate URL (SSRF guard) → fetch page → extract text
// (Readability + linkedom) → Gemini summary → insert into Supabase.

export const maxDuration = 60;

export async function POST() {
  return Response.json({ error: "Not implemented yet" }, { status: 501 });
}
