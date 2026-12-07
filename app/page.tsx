import { Suspense } from "react";
import { connection } from "next/server";
import { listSummaries } from "@/lib/supabase";
import { SummarizeForm } from "./summarize-form";

export default function Home() {
  return (
    <main>
      <h1>Article Summarizer</h1>
      <SummarizeForm />
      <h2>Saved summaries</h2>
      <Suspense fallback={<p>Loading…</p>}>
        <SummaryList />
      </Suspense>
    </main>
  );
}

async function SummaryList() {
  await connection(); // always read fresh from Supabase at request time
  const summaries = await listSummaries();
  if (summaries.length === 0) return <p>No summaries yet.</p>;
  return (
    <ul>
      {summaries.map((s) => (
        <li key={s.id}>
          <a href={s.url} target="_blank" rel="noreferrer">
            {s.title || s.url}
          </a>
          <p>{s.summary}</p>
          <small>{new Date(s.created_at).toLocaleString()}</small>
        </li>
      ))}
    </ul>
  );
}
