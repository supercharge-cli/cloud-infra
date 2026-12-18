"use client";

import { useCallback, useEffect, useState } from 'react';
import { Play, Plus, RefreshCw, Trash2 } from 'lucide-react';

type Bot = { id: string; name: string };
type Routine = {
  id: string;
  name: string;
  prompt: string;
  botId: string;
  enabled: boolean;
  nextRunAt?: number;
  schedule?: { type?: string; time?: string; everyMinutes?: number; at?: number };
};

async function json(path: string, init?: RequestInit) {
  const response = await fetch(path, { ...init, headers: { 'content-type': 'application/json', ...init?.headers } });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
  return result;
}

export function RoutinesPanel({ base, bots }: { base: string; bots: Bot[] }) {
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [botId, setBotId] = useState(bots.find((bot) => bot.id === 'main')?.id || bots[0]?.id || 'main');
  const [everyMinutes, setEveryMinutes] = useState(60);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try {
      const data = await json(`${base}/routines`);
      setRoutines(Array.isArray(data.routines) ? data.routines : []);
      setError('');
    } catch (err) { setError((err as Error).message); }
    finally { setLoading(false); }
  }, [base]);

  useEffect(() => { const timer = setTimeout(() => { void load(); }, 0); return () => clearTimeout(timer); }, [load]);

  async function createRoutine() {
    if (!name.trim() || !prompt.trim() || busy) return;
    setBusy('create'); setError('');
    try {
      await json(`${base}/routines`, {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(), prompt: prompt.trim(), botId, enabled: true,
          schedule: { type: 'interval', everyMinutes: Math.min(10080, Math.max(5, everyMinutes)) },
        }),
      });
      setName(''); setPrompt('');
      await load();
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(''); }
  }

  async function toggle(routine: Routine) {
    setBusy(routine.id);
    try {
      await json(`${base}/routines/${encodeURIComponent(routine.id)}`, { method: 'PATCH', body: JSON.stringify({ enabled: !routine.enabled }) });
      await load();
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(''); }
  }

  async function run(routine: Routine) {
    setBusy(routine.id);
    try { await json(`${base}/routines/${encodeURIComponent(routine.id)}/run`, { method: 'POST', body: '{}' }); await load(); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(''); }
  }

  async function remove(routine: Routine) {
    setBusy(routine.id);
    try { await json(`${base}/routines/${encodeURIComponent(routine.id)}`, { method: 'DELETE' }); await load(); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(''); }
  }

  return <div className="agent-routines">
    <div className="agent-routines-head"><div><h3>Routines</h3><p>Scheduled prompts for any agent. They run in that agent&apos;s routine thread, including after the workspace wakes.</p></div><button type="button" aria-label="Refresh routines" onClick={() => void load()}><RefreshCw size={16} /></button></div>
    {error && <p className="agent-routines-error" role="alert">{error}</p>}
    {loading ? <p className="agent-empty">Loading routines…</p> : routines.length === 0 ? <p className="agent-empty">No routines yet.</p> : <ul className="agent-routine-list">{routines.map((routine) => <li key={routine.id}>
      <div><strong>{routine.name}</strong><small>{bots.find((bot) => bot.id === routine.botId)?.name || routine.botId} · {routine.enabled ? 'On' : 'Off'}{routine.schedule?.everyMinutes ? ` · every ${routine.schedule.everyMinutes} min` : routine.schedule?.time ? ` · daily ${routine.schedule.time}` : ''}</small><p>{routine.prompt}</p></div>
      <div className="agent-routine-actions">
        <button type="button" onClick={() => void toggle(routine)} disabled={busy === routine.id}>{routine.enabled ? 'Pause' : 'Enable'}</button>
        <button type="button" aria-label={`Run ${routine.name}`} onClick={() => void run(routine)} disabled={busy === routine.id}><Play size={14} /></button>
        <button type="button" aria-label={`Delete ${routine.name}`} onClick={() => void remove(routine)} disabled={busy === routine.id}><Trash2 size={14} /></button>
      </div>
    </li>)}</ul>}
    <form onSubmit={(event) => { event.preventDefault(); void createRoutine(); }}>
      <label>Name<input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} required /></label>
      <label>Agent<select value={botId} onChange={(event) => setBotId(event.target.value)}>{bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</select></label>
      <label>Every minutes<input type="number" min={5} max={10080} value={everyMinutes} onChange={(event) => setEveryMinutes(Number(event.target.value) || 60)} /></label>
      <label>Prompt<textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={3} maxLength={8000} required /></label>
      <button type="submit" disabled={busy === 'create' || !name.trim() || !prompt.trim()}><Plus size={16} />Add routine</button>
    </form>
  </div>;
}
