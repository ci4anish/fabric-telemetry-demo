import { SIGNALS, type Signal } from '@steelview/shared';

const signals: readonly Signal[] = SIGNALS;

/** Walking skeleton: the real Machines page arrives in phase 8. */
export function App() {
  return (
    <main className="min-h-screen bg-white p-8 font-sans text-slate-900">
      <h1 className="text-2xl font-semibold">Steelview</h1>
      <p className="mt-2 text-sm text-slate-600">Known signals: {signals.join(', ')}</p>
    </main>
  );
}
