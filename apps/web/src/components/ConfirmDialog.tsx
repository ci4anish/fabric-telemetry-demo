import { useMutation } from '@tanstack/react-query';
import type { JobProgressDto } from '@steelview/shared';
import { useEffect, useRef, useState } from 'react';
import { HttpError, postJson } from '../api';
import { Button } from './ui';

export interface ConfirmPrefill {
  operationId: string | null;
  sessionId: string | null;
  goodPcs: number;
  context: string;
}

/**
 * The only human write of the demo (PRD 4.3, 8.2): an additive operation confirmation, prefilled
 * from a reconciliation item. The person adjusts the number (what is really in the bin) and saves.
 */
export function ConfirmDialog({
  siteId,
  jobs,
  prefill,
  onClose,
}: {
  siteId: string;
  jobs: JobProgressDto[];
  prefill: ConfirmPrefill;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [operationId, setOperationId] = useState(prefill.operationId ?? '');
  const [good, setGood] = useState(String(prefill.goodPcs));
  const [rejected, setRejected] = useState('0');
  const [reason, setReason] = useState('');
  const [by, setBy] = useState('supervisor');

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const save = useMutation({
    mutationFn: () =>
      postJson('/v1/operation-confirmations', {
        site_id: siteId,
        operation_id: operationId,
        good_pcs: Number(good),
        rejected_pcs: Number(rejected),
        session_id: operationId === prefill.operationId ? prefill.sessionId : null,
        reason: reason.trim() || null,
        confirmed_by: by.trim(),
      }),
    onSuccess: onClose,
  });

  const error =
    save.error instanceof HttpError ? save.error.message : save.error ? String(save.error) : null;
  const ops = jobs.flatMap((j) =>
    j.operations.map((o) => ({ id: o.operation_id, label: `${j.job_id} · ${o.op_no} ${o.name}` })),
  );
  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      aria-labelledby="confirm-title"
      className="m-auto w-[min(440px,calc(100vw-32px))] rounded-xl border border-line p-0 text-ink backdrop:bg-ink/40"
    >
      <form
        className="flex flex-col gap-3 p-5 font-sans"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <h2 id="confirm-title" className="m-0 text-lg font-semibold">
          Confirm operation
        </h2>
        <p className="m-0 text-xs text-muted">
          From {prefill.context}. Telemetry is never corrected: this adds what a person confirms.
        </p>
        <label className="flex flex-col gap-1 text-[13px] font-semibold">
          Operation
          <select
            required
            value={operationId}
            onChange={(e) => setOperationId(e.target.value)}
            className="min-h-10 rounded-lg border border-line px-2 font-normal"
          >
            <option value="" disabled>
              Choose the operation these parts belong to
            </option>
            {ops.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-[13px] font-semibold">
            Good pcs
            <input
              type="number"
              required
              step={1}
              value={good}
              onChange={(e) => setGood(e.target.value)}
              className="min-h-10 rounded-lg border border-line px-2 font-mono font-normal"
            />
          </label>
          <label className="flex flex-col gap-1 text-[13px] font-semibold">
            Rejected pcs
            <input
              type="number"
              required
              step={1}
              min={0}
              value={rejected}
              onChange={(e) => setRejected(e.target.value)}
              className="min-h-10 rounded-lg border border-line px-2 font-mono font-normal"
            />
          </label>
        </div>
        <label className="flex flex-col gap-1 text-[13px] font-semibold">
          Reason{' '}
          <span className="font-normal text-muted">(required for a negative correction)</span>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="min-h-10 rounded-lg border border-line px-2 font-normal"
          />
        </label>
        <label className="flex flex-col gap-1 text-[13px] font-semibold">
          Confirmed by
          <input
            required
            value={by}
            onChange={(e) => setBy(e.target.value)}
            className="min-h-10 rounded-lg border border-line px-2 font-mono font-normal"
          />
        </label>
        {error && (
          <p role="alert" className="m-0 rounded-lg bg-reject-bg p-2 text-xs text-reject-ink">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="dark" disabled={save.isPending || !operationId}>
            {save.isPending ? 'Saving…' : 'Confirm'}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
