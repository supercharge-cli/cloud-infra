'use client';

import Link from 'next/link';
import Image from 'next/image';
import { useEffect, useState } from 'react';
import { BRAND } from '@/lib/brand';

type Me = { id: string; email: string; role?: 'admin' | 'user' } | null;

export function SiteHeader({ initialUser }: { initialUser?: Me } = {}) {
  const [user, setUser] = useState<Me>(initialUser ?? null);
  const [loaded, setLoaded] = useState(initialUser !== undefined);

  useEffect(() => {
    if (initialUser !== undefined) return;
    fetch('/api/me')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setUser(d?.user ?? null))
      .catch(() => setUser(null))
      .finally(() => setLoaded(true));
  }, [initialUser]);

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
    window.location.href = '/';
  }

  return (
    <header className="sticky top-0 z-50 w-full border-b border-zinc-800/80 bg-black/80 backdrop-blur-md">
      <div className="mx-auto flex min-h-14 max-w-7xl flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2">
        <Link href="/" className="flex shrink-0 items-center gap-2 font-bold tracking-tight text-white" aria-label="Vektail Cloud home">
          <Image src="/logo.png" alt="" width={36} height={36} className="h-9 w-9 rounded-lg object-cover" priority />
          <span className="hidden sm:inline">Vektail<span className="text-orange-500">Cloud</span></span>
        </Link>
        <nav aria-label="Main navigation" className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-0.5 text-xs sm:gap-1 sm:text-sm">
          <Link
            href="/docs"
            className="inline-flex min-h-10 items-center rounded-md px-2 sm:px-3 text-zinc-400 transition hover:bg-zinc-900 hover:text-white"
          >
            Docs
          </Link>
          {loaded && user ? (
            <>
              <Link
                href={BRAND.dashboard}
                className="inline-flex min-h-10 items-center rounded-md px-2 sm:px-3 text-zinc-400 transition hover:bg-zinc-900 hover:text-white"
              >
                Dashboard
              </Link>
              <Link
                href="/dashboard/marketplace"
                className="inline-flex min-h-10 items-center rounded-md px-2 sm:px-3 text-zinc-400 transition hover:bg-zinc-900 hover:text-white"
              >
                Marketplace
              </Link>
              <Link
                href="/pollinations"
                className="inline-flex min-h-10 items-center rounded-md px-2 sm:px-3 text-zinc-400 transition hover:bg-zinc-900 hover:text-white"
              >
                Pollinations
              </Link>
              {user.role === 'admin' ? (
                <Link
                  href={BRAND.admin}
                  className="inline-flex min-h-10 items-center rounded-md px-2 sm:px-3 text-orange-400 transition hover:bg-zinc-900 hover:text-orange-300"
                >
                  Admin
                </Link>
              ) : null}
              <span className="hidden max-w-48 truncate px-2 text-zinc-400 lg:inline">{user.email}</span>
              <button
                type="button"
                onClick={logout}
                className="inline-flex min-h-10 items-center rounded-md px-2 sm:px-3 text-zinc-400 transition hover:bg-zinc-900 hover:text-white"
              >
                Log out
              </button>
            </>
          ) : loaded ? (
            <>
              <Link
                href={BRAND.login}
                className="inline-flex min-h-10 items-center rounded-md px-2 sm:px-3 text-zinc-400 transition hover:bg-zinc-900 hover:text-white"
              >
                Log in
              </Link>
              <Link
                href={BRAND.signup}
                className="ml-1 inline-flex min-h-10 items-center rounded-full bg-orange-600 px-3 sm:px-4 font-medium text-white transition hover:bg-orange-500"
              >
                Sign up
              </Link>
            </>
          ) : null}
        </nav>
      </div>
    </header>
  );
}
