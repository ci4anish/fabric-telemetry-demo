import type { BatchReport, SimulationState } from '@steelview/simulator';
import { useAnimate, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useSprings } from '../motion';
import { cx } from './ui';

/** At most this many packets in flight; extra ones merge into a flying packet's count (PRD 9.2). */
export const MAX_IN_FLIGHT = 6;

type Kind = 'accepted' | 'duplicate' | 'parked' | 'lost';
interface Packet {
  id: number;
  machine: string;
  kind: Kind;
  count: number;
  from: { x: number; y: number };
  to: { x: number; y: number };
  /** Position within its batch: later ones leave later. */
  order: number;
}

const STYLE: Record<Kind, string> = {
  accepted: 'bg-live-bg text-live-ink border-live-soft',
  duplicate: 'bg-dup-bg text-ink-2 border-[#c9ced6]',
  parked: 'bg-reject-bg text-reject-ink border-[#f3b9b3]',
  lost: 'bg-stale-bg text-stale-ink border-stale-soft',
};
const label = (p: Packet) =>
  p.kind === 'duplicate'
    ? `×${p.count} dup`
    : p.kind === 'parked'
      ? `×${p.count} ✕`
      : p.kind === 'lost'
        ? `⟳ ${p.count}`
        : `×${p.count}`;

/** What a batch becomes on screen: heartbeat-only batches blink the gateway instead of flying. */
function kindsOf(b: BatchReport): [Kind, number][] {
  if (!b.counts) return [['lost', b.size]];
  const parked = b.counts.quarantined + b.counts.rejected;
  const out: [Kind, number][] = [];
  const onlyHeartbeats = b.heartbeats === b.size && b.counts.duplicate === 0;
  if (b.counts.accepted > 0 && !onlyHeartbeats) out.push(['accepted', b.counts.accepted]);
  if (b.counts.duplicate > 0) out.push(['duplicate', b.counts.duplicate]);
  if (parked > 0) out.push(['parked', parked]);
  return out;
}

/**
 * One packet per gateway batch (PRD 9.2), from the gateway badge on the floor across the API
 * strip into the machine's row in the product. It shows a batch crossing the boundary; the row
 * itself changes only when the server pushes (rubric 5). Nothing flies with reduced motion, nor
 * when the columns are stacked (no strip to cross).
 */
export function PacketLayer({
  state,
  container,
}: {
  state: SimulationState;
  container: RefObject<HTMLElement | null>;
}) {
  const reduced = useReducedMotion();
  const [packets, setPackets] = useState<Packet[]>([]);
  const seen = useRef(new Map<string, number>());
  const nextId = useRef(0);

  useEffect(() => {
    const root = container.current;
    for (const m of state.machines) {
      const prev = seen.current.get(m.machine_id);
      seen.current.set(m.machine_id, m.batches_sent);
      if (prev === undefined || m.batches_sent <= prev || !m.last_batch || reduced || !root)
        continue;
      const strip = root.querySelector<HTMLElement>('[aria-label="API boundary"]');
      const gw = root.querySelector<HTMLElement>(`[data-gw="${m.machine_id}"]`);
      const row = root.querySelector<HTMLElement>(`[data-row="${m.machine_id}"]`);
      if (!strip || strip.offsetParent === null || !gw || !row) continue;
      const c = root.getBoundingClientRect();
      const g = gw.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      // from just right of the gateway badge to just left of the product row: never over text
      const from = { x: g.right - c.left + 2, y: g.top + g.height / 2 - c.top - 9 };
      const to = { x: r.left - c.left - 2, y: r.top + r.height / 2 - c.top - 9 };
      const kinds = kindsOf(m.last_batch);
      if (kinds.length === 0) continue;
      setPackets((list) => {
        let next = [...list];
        for (const [kind, count] of kinds) {
          if (next.length >= MAX_IN_FLIGHT) {
            // merge into a packet already flying: same machine and kind first, else the same kind
            const host =
              next.find((p) => p.machine === m.machine_id && p.kind === kind) ??
              next.find((p) => p.kind === kind);
            if (host) next = next.map((p) => (p === host ? { ...p, count: p.count + count } : p));
            continue;
          }
          // packets of one batch leave one after another, never on top of each other
          const order = kinds.findIndex(([k]) => k === kind);
          next = [
            ...next,
            { id: nextId.current++, machine: m.machine_id, kind, count, from, to, order },
          ];
        }
        return next;
      });
    }
  }, [state, container, reduced]);

  return (
    <div className="pointer-events-none absolute inset-0 z-10 overflow-visible" aria-hidden="true">
      {packets.map((p) => (
        <FlyingPacket
          key={p.id}
          p={p}
          delay={0.18 * p.order}
          onDone={() => setPackets((list) => list.filter((x) => x.id !== p.id))}
        />
      ))}
    </div>
  );
}

function FlyingPacket({ p, delay, onDone }: { p: Packet; delay: number; onDone: () => void }) {
  const [scope, animate] = useAnimate<HTMLSpanElement>();
  const springs = useSprings();
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const el = scope.current;
      await animate(el, { x: p.from.x, y: p.from.y, scale: 0.7, opacity: 0 }, { duration: 0 });
      // the landing point is the packet's right edge at the row's left edge
      const land = p.to.x - el.offsetWidth;
      // appear while leaving the gateway, cross the strip, then fade at the row's edge
      if (p.kind === 'lost') {
        await Promise.all([
          animate(el, { opacity: 1, scale: 1 }, { ...springs.enter, delay }),
          animate(el, { x: (p.from.x + land) / 2 }, { ...springs.travel, delay }),
        ]);
        await animate(el, { opacity: 0 }, springs.enter);
      } else {
        await Promise.all([
          animate(el, { opacity: 1, scale: 1 }, { ...springs.enter, delay }),
          animate(el, { x: land, y: p.to.y }, { ...springs.travel, delay }),
        ]);
        await animate(el, { opacity: 0, scale: 0.85 }, springs.enter);
      }
      if (!cancelled) done.current();
    })();
    return () => {
      cancelled = true;
    };
    // the flight is fixed at launch
  }, []);
  return (
    <span
      ref={scope}
      style={{ transform: `translate(${p.from.x}px, ${p.from.y}px) scale(0.7)`, opacity: 0 }}
      className={cx(
        'absolute top-0 left-0 inline-flex rounded-md border px-1.5 py-[2px] font-mono text-[10px] font-bold whitespace-nowrap shadow-sm will-change-transform',
        STYLE[p.kind],
      )}
    >
      {label(p)}
    </span>
  );
}
