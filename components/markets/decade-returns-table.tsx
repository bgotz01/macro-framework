'use client';

import { Fragment, useState } from 'react';
import type { DecadeReturn, IndexDecadeReturns } from '@/lib/decade-returns';

type Mode = 'annualized' | 'total';

function formatPct(value: number, mode: Mode) {
    const digits = mode === 'annualized' ? 1 : 0;
    const text = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    return `${value < 0 ? '−' : '+'}${text}%`;
}

function valueOf(r: DecadeReturn, mode: Mode) {
    return mode === 'annualized' ? r.annualized : r.total;
}

export function DecadeReturnsTable({ rows, decades }: { rows: IndexDecadeReturns[]; decades: number[] }) {
    const [mode, setMode] = useState<Mode>('annualized');

    // Rank only indexes with data for the whole decade, so short windows don't win.
    const ranks = new Map<string, number>();
    for (const decade of decades) {
        rows
            .filter(row => row.decades[decade] && !row.decades[decade]!.partial)
            .sort((a, b) => b.decades[decade]!.total - a.decades[decade]!.total)
            .forEach((row, i) => ranks.set(`${row.series}:${decade}`, i + 1));
    }

    const regions = [...new Set(rows.map(r => r.region))];
    const latest = rows
        .flatMap(row => Object.values(row.decades).map(d => d?.endDate ?? ''))
        .reduce((a, b) => (b > a ? b : a), '');
    const current = decades[decades.length - 1];

    return (
        <div>
            <div className="flex justify-center mb-6">
                <div className="inline-flex rounded-lg bg-muted/60 p-1">
                    {(['annualized', 'total'] as const).map(m => (
                        <button
                            key={m}
                            type="button"
                            aria-pressed={mode === m}
                            onClick={() => setMode(m)}
                            className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors ${mode === m ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                        >
                            {m === 'annualized' ? 'Annualized' : 'Total return'}
                        </button>
                    ))}
                </div>
            </div>

            <div className="rounded-xl border border-border overflow-x-auto">
                <table className="w-full min-w-[960px]">
                    <thead>
                        <tr className="border-b border-border text-xs text-muted-foreground">
                            <th className="px-4 py-3 text-left font-medium sticky left-0 bg-background">Index</th>
                            {decades.map(decade => (
                                <th key={decade} className="px-2 py-3 text-center font-medium">
                                    {decade}s
                                    {decade === current && <span className="block text-[10px] font-normal opacity-70">to date</span>}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {regions.map(region => (
                            <Fragment key={region}>
                                <tr className="bg-muted/40 border-y border-border">
                                    <td colSpan={decades.length + 1} className="px-4 py-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{region}</td>
                                </tr>
                                {rows.filter(row => row.region === region).map(row => (
                                    <tr key={row.series} className="border-b border-border/50 last:border-0 hover:bg-muted/20 transition-colors">
                                        <th scope="row" className="px-4 py-3 text-left text-sm font-medium whitespace-nowrap sticky left-0 bg-background">
                                            {row.label}
                                            {row.totalReturn && <sup className="ml-0.5 text-muted-foreground">†</sup>}
                                        </th>
                                        {decades.map(decade => {
                                            const r = row.decades[decade];
                                            if (!r) return <td key={decade} className="px-2 py-3 text-center text-xs text-muted-foreground/40">—</td>;
                                            const value = valueOf(r, mode);
                                            const rank = ranks.get(`${row.series}:${decade}`);
                                            const color = r.partial ? 'text-muted-foreground' : (value ?? 0) >= 0 ? 'text-emerald-600 dark:text-emerald-500' : 'text-red-600 dark:text-red-500';
                                            return (
                                                <td
                                                    key={decade}
                                                    title={`${r.startDate} → ${r.endDate}`}
                                                    className={`px-2 py-3 text-center ${rank === 1 ? 'bg-emerald-500/10' : ''}`}
                                                >
                                                    <span className={`font-mono text-sm font-medium tabular-nums ${color}`}>
                                                        {value === null ? '—' : formatPct(value, mode)}
                                                    </span>
                                                    <span className="block text-[10px] text-muted-foreground mt-0.5">
                                                        {r.partial ? `from ${r.startDate.slice(0, 4)}` : `#${rank}`}
                                                    </span>
                                                </td>
                                            );
                                        })}
                                    </tr>
                                ))}
                            </Fragment>
                        ))}
                    </tbody>
                </table>
            </div>

            <div className="mt-4 space-y-1 text-xs text-muted-foreground">
                <p>Price returns in local currency, measured from the last close of the previous decade to the last close of the decade. Data through {latest}. Hover a cell for its exact dates.</p>
                <p># is the rank within the decade. Cells marked “from” start partway through the decade and are not ranked.</p>
                <p>† The DAX is a total return index (dividends reinvested), so it is flattered relative to the price indexes.</p>
            </div>
        </div>
    );
}
