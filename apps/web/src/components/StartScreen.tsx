import { SCENARIOS, type ScenarioName } from '@steelview/simulator';
import { useState } from 'react';
import { navigate } from '../router';
import { startSimulation } from '../simulation-store';
import { cx } from './ui';

/** No site in the URL (PRD 10.3): pick a scenario, Start creates a factory of its own. */
export function StartScreen() {
  const [scenario, setScenario] = useState<ScenarioName>('normal_shift');
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      navigate(`/sites/${await startSimulation(scenario)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStarting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col gap-10 bg-page px-4 pt-6 pb-10 font-sans text-ink sm:px-8">
      <header className="flex flex-col gap-1">
        <span className="text-[13px] font-semibold tracking-[.08em] text-muted uppercase">
          Steelview
        </span>
        <h1 className="m-0 text-[28px] font-bold tracking-[-.01em]">Machines</h1>
      </header>
      <section className="flex w-full max-w-[760px] flex-col gap-5 self-center rounded-[14px] border border-floor-line bg-white p-5 sm:p-7">
        <div className="flex flex-col gap-2">
          <h2 className="m-0 text-[22px] font-bold">Start a simulated factory</h2>
          <p className="m-0 text-[15px] leading-normal text-ink-2">
            The simulator plays the shop floor in this tab: orders, operators, machines and their
            gateways. Steelview receives its events through the real API and shows what it knows.
            Each start is a factory of its own, so nobody else's simulation mixes with yours.
          </p>
        </div>
        <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
          <legend className="mb-2.5 text-[13px] font-semibold">Scenario</legend>
          {(Object.keys(SCENARIOS) as ScenarioName[]).map((id) => (
            <label
              key={id}
              className={cx(
                'flex cursor-pointer items-start gap-3 rounded-[10px] p-3.5',
                scenario === id
                  ? 'border-2 border-ink bg-floor'
                  : 'border border-floor-btn bg-white',
              )}
            >
              <input
                type="radio"
                name="scenario"
                checked={scenario === id}
                onChange={() => setScenario(id)}
                className="mt-0.5 h-5 w-5 shrink-0"
              />
              <span className="flex flex-col gap-1">
                <span className="text-[15px] font-semibold">{SCENARIOS[id].title}</span>
                <span className="text-[13px] leading-[1.45] text-muted">
                  {SCENARIOS[id].description}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={start}
            disabled={starting}
            className="inline-flex min-h-12 cursor-pointer items-center gap-2 rounded-lg border border-ink bg-ink px-5.5 text-[15px] font-semibold text-white disabled:opacity-60"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M7 4l13 8-13 8z" />
            </svg>
            {starting ? 'Starting…' : 'Start'}
          </button>
          <span className="text-[13px] text-muted">
            Closing or reloading the tab ends the simulation; the factory and its data stay.
          </span>
        </div>
        {error && (
          <p role="alert" className="m-0 rounded-lg bg-reject-bg p-3 text-[13px] text-reject-ink">
            Could not start: {error}
          </p>
        )}
      </section>
    </div>
  );
}
