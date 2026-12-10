import Link from 'next/link';
import { Logo } from '@/components/Logo';
import { SignedInRedirect } from '@/components/SignedInRedirect';

const promises = [
  {
    title: 'Answers you can check',
    body: 'Every answer quotes the exact passage and page it came from. If a quote can’t be matched to your document, you get “not found” instead of a guess.',
  },
  {
    title: 'Private to you',
    body: 'Your documents, and everything derived from them, are visible only to your account. Postgres enforces it on every query.',
  },
  {
    title: 'Always the latest version',
    body: 'Upload a new version and it replaces the old one the moment it is fully indexed. Answers never mix versions.',
  },
  {
    title: 'Built for real files',
    body: 'Long PDFs, tables and Word files. Table rows keep their column headers, so numbers keep their meaning.',
  },
  {
    title: 'Documents can’t give orders',
    body: 'Text inside a document is treated as content, never as instructions. Suspicious passages are flagged.',
  },
  {
    title: 'Delete means gone',
    body: 'Deleting a document removes its text, index and embeddings. Deleting your account removes everything.',
  },
];

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-6 py-10">
      <SignedInRedirect />
      <header className="flex items-center justify-between">
        <Logo className="text-lg" />
        <nav className="flex items-center gap-3 text-sm">
          <Link href="/login" className="rounded-lg px-3 py-2 font-medium text-slate-700 hover:bg-slate-100">
            Sign in
          </Link>
          <Link href="/signup" className="rounded-lg bg-slate-900 px-3 py-2 font-medium text-white hover:bg-slate-700">
            Create account
          </Link>
        </nav>
      </header>

      <section className="mt-20 max-w-2xl">
        <h1 className="text-4xl font-semibold tracking-tight text-slate-900 sm:text-5xl">
          Ask your documents. Get answers you can check.
        </h1>
        <p className="mt-5 text-lg leading-relaxed text-slate-600">
          Upload contracts, policies, manuals and reports, then ask questions in plain language. Each answer shows
          where it came from, or says plainly that your documents don’t cover it.
        </p>
        <div className="mt-8 flex gap-3">
          <Link
            href="/signup"
            className="rounded-lg bg-emerald-600 px-5 py-3 font-medium text-white shadow-sm hover:bg-emerald-700"
          >
            Get started
          </Link>
          <Link href="/login" className="rounded-lg px-5 py-3 font-medium text-slate-700 ring-1 ring-slate-300 hover:bg-white">
            I have an account
          </Link>
        </div>
      </section>

      <section className="mt-20 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {promises.map((item) => (
          <div key={item.title} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="font-medium text-slate-900">{item.title}</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">{item.body}</p>
          </div>
        ))}
      </section>

      <footer className="mt-auto pt-16 text-xs text-slate-500">
        Demo build on Gemini’s free tier: Google may use submitted content to improve its products, so please
        don’t upload confidential documents. Supported files: PDF, Word (.docx), TXT, Markdown, CSV, up to 20 MB.
      </footer>
    </main>
  );
}
