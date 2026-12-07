import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Article Summarizer",
  description: "Paste a URL, get an LLM summary, stored in Supabase.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
