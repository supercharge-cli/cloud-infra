'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Braces,
  FolderOpen,
  PanelTop,
  Bot,
  Cloud,
  Cpu,
  MessageCircle,
  Shield,
  Sparkles,
  Terminal,
  Zap,
} from 'lucide-react';
import { BRAND } from '@/lib/brand';
import { SiteHeader } from '@/components/site-header';
import styles from './home.module.css';

const features = [
  {
    icon: Cpu,
    title: 'Four sandbox sizes',
    desc: '2 vCPU / 4 GB through 16 vCPU / 16 GB. The first workspace is free and uses the base size.',
  },
  {
    icon: Bot,
    title: 'AI + Telegram in one flow',
    desc: 'Paste your LLM key and bot token. We write config into the sandbox and start the daemon.',
  },
  {
    icon: Shield,
    title: 'Pairing by default',
    desc: 'Users DM the bot, get a code, you approve in the dashboard. Or open access if you prefer.',
  },
  {
    icon: MessageCircle,
    title: 'Chat from anywhere',
    desc: 'Your agent keeps running in the cloud. Talk over Telegram while it edits code on the sandbox.',
  },
  {
    icon: Zap,
    title: 'Lifecycle managed',
    desc: 'Gateway auto-pause / cycle so idle sandboxes do not burn budget forever.',
  },
  {
    icon: Terminal,
    title: 'Supercharge inside',
    desc: 'The Supercharge agent — modes, tools, memory, and a shared group of bots — hosted for you.',
  },
];

const previews = [
  { label: 'Agent', icon: Bot, title: 'Turn a prompt into working code', lines: ['You · Add a health check and test the API.', 'Vectra · Added GET /health and a regression test.', 'Result · 12 tests passed'] },
  { label: 'Terminal', icon: Terminal, title: 'Work directly in the sandbox', lines: ['$ pwd', '/home/user/workspace', '$ npm test', 'PASS  12 tests passed'] },
  { label: 'Files', icon: FolderOpen, title: 'See what your agent changed', lines: ['workspace/', '  src/routes/health.ts', '  tests/health.test.ts', '  package.json'] },
] as const;

export default function HomePage() {
  const [preview, setPreview] = useState(0);
  const [plans, setPlans] = useState<Array<{ id: string; name: string; priceInr: number; priceUsd: number; periodDays: number }> | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/billing/config', { signal: controller.signal })
      .then((res) => res.ok ? res.json() : null)
      .then((data) => {
        if (!controller.signal.aborted) setPlans(Array.isArray(data?.plans) ? data.plans : []);
      })
      .catch(() => {
        if (!controller.signal.aborted) setPlans([]);
      });
    return () => controller.abort();
  }, []);

  return (
    <div className="min-h-screen overflow-hidden bg-black text-zinc-100">
      <SiteHeader />

      <section className={styles.hero} aria-labelledby="vectra-hero">
        <div className={styles.grid} aria-hidden="true" />
        <div className={styles.heroContent}>
          <div className={styles.intro}>
            <p className={styles.eyebrow}><Cloud aria-hidden="true" size={16} /> VECTRA CLOUD</p>
            <h1 id="vectra-hero" className={styles.title}>A cloud workspace<br className="hidden xl:block" /> for <em>AI agents.</em></h1>
            <p className={styles.lead}>Give your coding agent a sandbox with a real terminal, files, and browser. Start from the web and come back to the same workspace when you’re ready.</p>
            <div className={styles.actions}>
              <Link href={BRAND.signup} className={styles.primary}>Start for free <ArrowRight aria-hidden="true" size={17} /></Link>
              <Link href={BRAND.docsHome} className={styles.secondary}>Read the docs</Link>
            </div>
            <p className={styles.note}>First workspace free <span aria-hidden="true">·</span> 2 vCPU / 4 GB</p>
          </div>

          <div className={styles.preview}>
            <div className={styles.previewHeader}>
              <span><PanelTop aria-hidden="true" size={16} /> Vectra workspace</span>
              <span className={styles.demoLabel}><i aria-hidden="true" /> Interactive demo</span>
            </div>
            <div className={styles.previewNav} role="group" aria-label="Choose a workspace preview">
              {previews.map(({ label, icon: Icon }, index) => (
                <button key={label} type="button" aria-pressed={index === preview} onClick={() => setPreview(index)}>
                  <Icon aria-hidden="true" size={16} /> {label}
                </button>
              ))}
            </div>
            <div key={preview} className={styles.previewBody} aria-live="polite">
              <h2>{previews[preview].title}</h2>
              <div className={styles.codeBox}>
                <span className={styles.codeLabel}><Braces aria-hidden="true" size={14} /> demo-workspace</span>
                <pre>{previews[preview].lines.join('\n')}</pre>
              </div>
            </div>
            <div className={styles.previewFooter}><span>Powered by Supercharge</span><span>Sample output</span></div>
          </div>
        </div>
      </section>

      <section className="border-t border-zinc-900 bg-zinc-950/40 py-20">
        <div className="mx-auto max-w-7xl px-4">
          <div className="mb-12 text-center">
            <span className="mb-3 inline-flex items-center gap-2 rounded-full border border-orange-500/20 bg-orange-500/10 px-3 py-1 text-sm text-orange-400">
              <Sparkles className="h-4 w-4" />
              Product
            </span>
            <h2 className="text-3xl font-bold text-white md:text-4xl">
              Everything in the dashboard
            </h2>
          </div>
          <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
            {features.map((f) => (
              <div
                key={f.title}
                className="rounded-2xl border border-zinc-800 bg-zinc-950/80 p-6 motion-safe:transition hover:border-orange-500/40 motion-safe:hover:-translate-y-0.5"
              >
                <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-orange-500/10">
                  <f.icon className="h-6 w-6 text-orange-400" />
                </div>
                <h3 className="mb-2 text-lg font-semibold text-white">{f.title}</h3>
                <p className="text-sm leading-relaxed text-zinc-400">{f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="border-t border-zinc-900 py-16">
        <div className="mx-auto max-w-3xl px-4 text-center">
          <h2 className="mb-3 text-3xl font-bold text-white">Pricing</h2>
          <p className="mb-8 text-zinc-300">
            Choose a sandbox size for your workspace. Your first workspace uses the free base size.
          </p>
          {plans === null ? (
            <p role="status" className="text-sm text-zinc-400">Loading current prices…</p>
          ) : plans.length ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {plans.map(({ id, name, priceInr, priceUsd, periodDays }) => (
                <div key={id} className="rounded-2xl border border-zinc-800 bg-zinc-950 p-6 text-left">
                  <p className="text-sm text-orange-300">{name}</p>
                  <p className="mt-2 text-2xl font-bold text-white">₹{priceInr.toLocaleString('en-IN')}<span className="ml-2 text-lg text-zinc-300">${priceUsd.toFixed(2)}</span></p>
                  <p className="mt-1 text-xs text-zinc-400">Per {periodDays} days</p>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-zinc-400">Prices couldn’t load. See the <Link href="/docs/billing" className="text-orange-300 underline">billing docs</Link> for plan details.</p>
          )}
          <p className="mt-4 text-sm text-zinc-500">The first workspace on an account is free and uses the base size, 2 vCPU · 4 GB.</p>
          <Link
            href={BRAND.signup}
            className="mt-6 inline-flex rounded-full bg-orange-600 px-6 py-3 font-semibold text-white hover:bg-orange-500"
          >
            Create a workspace
          </Link>
        </div>
      </section>

      <section className="border-t border-zinc-900 py-16">
        <div className="mx-auto max-w-3xl px-4 text-center">
          <h2 className="mb-4 text-2xl font-bold text-white">How it works</h2>
          <ol className="space-y-4 text-left text-zinc-400">
            <li className="rounded-xl border border-zinc-800 bg-zinc-950 px-5 py-4">
              <strong className="text-orange-400">1.</strong> Sign up with email → open dashboard
            </li>
            <li className="rounded-xl border border-zinc-800 bg-zinc-950 px-5 py-4">
              <strong className="text-orange-400">2.</strong> Create instance → sandbox boots via
              gateway
            </li>
            <li className="rounded-xl border border-zinc-800 bg-zinc-950 px-5 py-4">
              <strong className="text-orange-400">3.</strong> Save API key + Telegram token →
              restart daemon
            </li>
            <li className="rounded-xl border border-zinc-800 bg-zinc-950 px-5 py-4">
              <strong className="text-orange-400">4.</strong> Approve pairing codes from Telegram
              DMs
            </li>
          </ol>
          <div className="mt-10 flex flex-wrap justify-center gap-4">
            <Link
              href={BRAND.signup}
              className="rounded-full bg-orange-600 px-6 py-3 font-semibold text-white hover:bg-orange-500"
            >
              Create account
            </Link>
            <Link
              href={BRAND.docsHome}
              className="inline-flex items-center gap-2 rounded-full border border-zinc-700 px-6 py-3 font-semibold text-zinc-300 hover:border-orange-500/40"
            >
              Read the docs
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
