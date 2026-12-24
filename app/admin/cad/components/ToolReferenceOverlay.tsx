'use client';
// app/admin/cad/components/ToolReferenceOverlay.tsx
//
// Starr Forge — the in-app tool reference (design doc §9, step G). A searchable
// cheat-sheet of every tool: what it does, how you click it, its hotkey, and what
// happens after one use (the sequencing answer A2 made real). The content is GENERATED
// from the Tool Spec registry via lib/cad/tools/command-reference.ts, so it can never
// drift from the tools themselves or leave one out.
//
// Same lifecycle as KeyboardShortcutOverlay: opened by the `cad:openToolReference`
// window event (dispatched from the `view.toolReference` action / command palette),
// renders nothing when closed so idle cost is zero, Esc or the backdrop closes it.

import { useEffect, useMemo, useState } from 'react';
import ModalFrame from '@/app/admin/components/ui/ModalFrame';
import {
  buildCommandReferenceByGroup,
  type CommandReferenceEntry,
} from '@/lib/cad/tools/command-reference';
import type { ToolSpec } from '@/lib/cad/tools/registry';

type ToolGroup = ToolSpec['group'];

// The order a surveyor scans for a tool, and the words they'd look for.
const GROUP_ORDER: ToolGroup[] = ['draw', 'transform', 'modify', 'annotate', 'measure', 'select'];
const GROUP_LABEL: Record<ToolGroup, string> = {
  draw: 'Draw',
  transform: 'Transform',
  modify: 'Modify',
  annotate: 'Annotate',
  measure: 'Measure',
  select: 'Select & Navigate',
};

export default function ToolReferenceOverlay() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener('cad:openToolReference', onOpen);
    return () => window.removeEventListener('cad:openToolReference', onOpen);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const byGroup = useMemo(() => buildCommandReferenceByGroup(), []);

  // Case-insensitive match on label, summary, or steps so a surveyor can type
  // "offset", "bearing", or part of a prompt and narrow the list live.
  const q = query.trim().toLowerCase();
  const matches = (e: CommandReferenceEntry): boolean => {
    if (!q) return true;
    if (e.label.toLowerCase().includes(q)) return true;
    if (e.summary.toLowerCase().includes(q)) return true;
    if ((e.hotkey ?? '').toLowerCase().includes(q)) return true;
    return e.steps.some((s) => s.toLowerCase().includes(q));
  };

  if (!open) return null;

  const total = GROUP_ORDER.reduce((n, g) => n + (byGroup[g]?.length ?? 0), 0);

  return (
    <ModalFrame
      open
      onClose={() => setOpen(false)}
      scrollBody={false}
      title="Tool Reference"
      initialWidth={900}
      initialHeight={640}
      minWidth={520}
      minHeight={380}
    >
      <div className="flex flex-col h-full min-h-0">
        <div className="px-4 py-2.5 border-b border-gray-700 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h2 className="text-sm text-white font-semibold">Tool Reference</h2>
            <span className="text-[10px] uppercase tracking-wider text-gray-500">{total} tools</span>
          </div>
          <div className="flex items-center gap-2 text-[11px] text-gray-500">
            <kbd className="bg-gray-800 border border-gray-700 rounded px-1.5 py-0.5 font-mono">Esc</kbd>
            <span>close</span>
          </div>
        </div>

        <div className="px-4 py-2 border-b border-gray-800">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tools, steps, or hotkeys…"
            className="w-full bg-gray-900 border border-gray-700 rounded px-2.5 py-1.5 text-[12px] text-gray-200 placeholder-gray-600 focus:outline-none focus:border-gray-500"
            aria-label="Search tools"
          />
        </div>

        <div className="overflow-y-auto p-4 space-y-5">
          {GROUP_ORDER.map((group) => {
            const entries = (byGroup[group] ?? []).filter(matches);
            if (entries.length === 0) return null;
            return (
              <section key={group}>
                <div className="text-[10px] uppercase tracking-wider text-gray-500 mb-2 font-semibold">
                  {GROUP_LABEL[group]}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-3">
                  {entries.map((e) => (
                    <article key={e.id} className="rounded border border-gray-800 bg-gray-900/40 p-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[12px] text-gray-100 font-semibold">{e.label}</span>
                        {e.hotkey && (
                          <kbd className="shrink-0 bg-gray-800 border border-gray-700 rounded px-1.5 py-0.5 text-[10px] font-mono text-gray-400">
                            {e.hotkey}
                          </kbd>
                        )}
                      </div>
                      <p className="text-[11px] text-gray-400 mt-1">{e.summary}</p>
                      {e.steps.length > 0 && (
                        <ol className="mt-1.5 ml-4 list-decimal text-[11px] text-gray-300 space-y-0.5">
                          {e.steps.map((s, i) => (
                            <li key={i}>{s}</li>
                          ))}
                        </ol>
                      )}
                      <div className="mt-1.5 text-[10px] text-gray-500 space-y-0.5">
                        <div>{e.howToUse}</div>
                        <div className="italic">{e.afterUse}</div>
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            );
          })}
          {total > 0 && GROUP_ORDER.every((g) => (byGroup[g] ?? []).filter(matches).length === 0) && (
            <div className="text-[12px] text-gray-500 text-center py-8">No tool matches “{query}”.</div>
          )}
        </div>

        <div className="px-4 py-2 border-t border-gray-700 text-[10px] text-gray-500">
          Tip: every tool here is generated from the tool registry — the hotkey shown is the one that fires.
        </div>
      </div>
    </ModalFrame>
  );
}
