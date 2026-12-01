import { LayoutGroup, MotionGlobalConfig } from 'motion/react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ApiStrip } from '../components/ApiStrip';
import { PacketLayer } from '../components/PacketLayer';
import { ProductColumn } from '../components/ProductColumn';
import { SimulatorColumn } from '../components/SimulatorColumn';
import { Button, cx } from '../components/ui';
import { useRows } from '../live';
import { NowContext } from '../time';
import { MotionScale } from '../motion';
import { ALL_BEATS, BEATS, Player } from './player';

/**
 * /dev/storyboard (dev builds only, plan 10.1): each motion beat in isolation, from a seeded
 * simulation on a controllable clock. ?beat=<id>&autoplay=1&speed=0.25 for the capture script.
 */
export default function Storyboard() {
  const params = new URLSearchParams(window.location.search);
  const player = useMemo(() => new Player(), []);
  useSyncExternalStore(player.subscribe, player.getVersion);
  const [beatId, setBeatId] = useState(params.get('beat') ?? BEATS[0]!.id);
  const [expanded, setExpanded] = useState<{ machine: string; height: number } | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const beat = ALL_BEATS.find((b) => b.id === beatId) ?? BEATS[0]!;
  (window as unknown as { __beats: unknown }).__beats = BEATS.map(({ id, title, durationMs }) => ({
    id,
    title,
    durationMs,
  }));

  useEffect(() => {
    // baselines: no animation, so the end state is the same on every run
    if (params.get('still') === '1') MotionGlobalConfig.skipAnimations = true;
    const speed = Number(params.get('speed') ?? 1);
    player.setSpeed(speed);
    void player.load(beat).then(() => {
      if (params.get('autoplay') === '1') player.play();
    });
    return () => player.pause();
  }, [beat, player]);

  const rows = useRows(player.live);
  const loading = player.status === 'loading';
  const now = () => player.clock.now().getTime();
  return (
    <NowContext.Provider value={now}>
      <MotionScale.Provider value={player.speed}>
        <div
          className="flex min-h-screen flex-col gap-3 bg-page p-4 font-sans text-ink"
          data-storyboard-status={player.status}
        >
          <header className="flex flex-wrap items-center gap-2" data-capture-hide>
            <h1 className="m-0 mr-3 text-lg font-bold">Motion storyboard</h1>
            {BEATS.map((b) => (
              <Button
                key={b.id}
                variant={b.id === beat.id ? 'dark' : 'plain'}
                onClick={() => {
                  setBeatId(b.id);
                  window.history.replaceState(null, '', `?beat=${b.id}`);
                }}
              >
                {b.title}
              </Button>
            ))}
          </header>
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs" data-capture-hide>
            <Button
              variant="dark"
              onClick={() => (player.playing ? player.pause() : player.play())}
              disabled={loading}
            >
              {player.playing ? 'Pause' : 'Play'}
            </Button>
            <Button onClick={() => void player.step(100)} disabled={loading}>
              Step +100 ms
            </Button>
            <Button
              onClick={() => player.setSpeed(player.speed === 1 ? 0.25 : 1)}
              pressed={player.speed !== 1}
            >
              {player.speed === 1 ? '1×' : '0.25×'}
            </Button>
            <Button onClick={() => void player.load(beat)}>Restart</Button>
            <span className={cx('rounded px-2 py-1', loading ? 'bg-stale-bg' : 'bg-white')}>
              {beat.title} · {player.status} · t = {(player.t / 1000).toFixed(1)} s /{' '}
              {(beat.durationMs / 1000).toFixed(1)} s
            </span>
          </div>
          {!loading && player.sim && (
            <LayoutGroup>
              <div ref={stage} className="relative flex items-stretch" data-stage>
                <SimulatorColumn sim={player} state={player.sim.getState()} expanded={expanded} />
                <ApiStrip state={player.sim.getState()} expanded={expanded} />
                <ProductColumn
                  siteId="run-storyboard"
                  live={player.live}
                  rows={rows}
                  joined
                  onExpandedChange={setExpanded}
                />
                <PacketLayer state={player.sim.getState()} container={stage} />
              </div>
            </LayoutGroup>
          )}
        </div>
      </MotionScale.Provider>
    </NowContext.Provider>
  );
}
