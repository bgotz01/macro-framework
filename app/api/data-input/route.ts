import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { PrismaClient } from '@prisma/client';
import Database from 'better-sqlite3';
import path from 'path';

// --- Multi-DB helpers ---

let _stockDataClient: PrismaClient | null = null;
function getStockDataClient(): PrismaClient | null {
    const url = process.env.STOCKDATA_DATABASE_URL;
    if (!url) return null;
    if (!_stockDataClient) {
        _stockDataClient = new PrismaClient({ datasources: { db: { url } } });
    }
    return _stockDataClient;
}

let _sqliteDb: Database.Database | null = null;
function getSqliteDb(): Database.Database | null {
    const dbPath = process.env.SQLITE_DATABASE_PATH || path.join(process.cwd(), 'data', 'macro-data.db');
    try {
        if (!_sqliteDb) {
            const fs = require('fs');
            if (!fs.existsSync(dbPath)) return null;
            _sqliteDb = new Database(dbPath);
        }
        return _sqliteDb;
    } catch {
        return null;
    }
}

/** Upsert a row into the stockdata Postgres DB (same schema as macro-framework) */
async function upsertStockData(date: string, asset_class: string, series_name: string, column_name: string, value: number) {
    const client = getStockDataClient();
    if (!client) return;
    try {
        await (client as any).macro_time_series.upsert({
            where: { date_asset_class_series_name_column_name: { date, asset_class, series_name, column_name } },
            create: { date, asset_class, series_name, column_name, value },
            update: { value },
        });
    } catch (err) {
        console.error('[stockdata] upsert error:', err);
    }
}

async function upsertStockDataPercentile(date: string, asset_class: string, series_name: string, column_name: string, value: number) {
    const client = getStockDataClient();
    if (!client) return;
    try {
        await (client as any).macro_percentile_analysis.upsert({
            where: { date_asset_class_series_name_column_name: { date, asset_class, series_name, column_name } },
            create: { date, asset_class, series_name, column_name, value, percentile_rank: null },
            update: { value },
        });
    } catch (err) {
        console.error('[stockdata] percentile upsert error:', err);
    }
}

/** Upsert a row into the SQLite DB */
function upsertSqlite(date: string, asset_class: string, series_name: string, column_name: string, value: number) {
    const db = getSqliteDb();
    if (!db) return;
    try {
        db.prepare(
            'INSERT INTO time_series (date, asset_class, series_name, column_name, value) VALUES (?, ?, ?, ?, ?) ON CONFLICT(date, asset_class, series_name, column_name) DO UPDATE SET value = excluded.value'
        ).run(date, asset_class, series_name, column_name, value);
    } catch (err) {
        console.error('[sqlite] upsert error:', err);
    }
}

const SERIES_CONFIG: Record<string, { asset_class: string; series_name: string; column_name: string; timeSeriesOnly?: boolean; quarterFill?: boolean }> = {
    'CPI-U': { asset_class: 'economic', series_name: 'CPINominal', column_name: 'Value', timeSeriesOnly: true },
    'M2': { asset_class: 'economic', series_name: 'M2SL', column_name: 'Value', timeSeriesOnly: true },
    'SP500-EPS': { asset_class: 'valuations', series_name: 'SP500-EPS', column_name: 'Value', timeSeriesOnly: true, quarterFill: true },
};

function toMonthEnd(dateStr: string): string {
    const [y, m] = dateStr.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    return `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function quarterDates(dateStr: string): string[] {
    const [y, m] = dateStr.split('-').map(Number);
    return [0, 1, 2].map(offset => {
        const totalMonth = m + offset;
        const ny = y + Math.floor((totalMonth - 1) / 12);
        const nm = ((totalMonth - 1) % 12) + 1;
        const lastDay = new Date(ny, nm, 0).getDate();
        return `${ny}-${String(nm).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    });
}

async function upsertTimeSeries(date: string, asset_class: string, series_name: string, column_name: string, value: number) {
    await prisma.macro_time_series.upsert({
        where: { date_asset_class_series_name_column_name: { date, asset_class, series_name, column_name } },
        create: { date, asset_class, series_name, column_name, value },
        update: { value },
    });
    // Replicate to stockdata and SQLite
    await upsertStockData(date, asset_class, series_name, column_name, value);
    upsertSqlite(date, asset_class, series_name, column_name, value);
}

async function upsertPercentile(date: string, asset_class: string, series_name: string, column_name: string, value: number) {
    await prisma.macro_percentile_analysis.upsert({
        where: { date_asset_class_series_name_column_name: { date, asset_class, series_name, column_name } },
        create: { date, asset_class, series_name, column_name, value, percentile_rank: null },
        update: { value },
    });
    // Replicate to stockdata
    await upsertStockDataPercentile(date, asset_class, series_name, column_name, value);
}

/**
 * Mark or unmark a hand-entered value as an estimate. Stored as a sibling row
 * (column_name 'Estimate', 1 or 0) so no schema change is needed. Clearing writes
 * 0 instead of deleting, so an upsert-based sync can carry the change over.
 */
async function setEstimate(date: string, asset_class: string, series_name: string, estimate: boolean) {
    if (!estimate) {
        const existing = await prisma.macro_time_series.findUnique({
            where: { date_asset_class_series_name_column_name: { date, asset_class, series_name, column_name: 'Estimate' } },
            select: { id: true },
        });
        if (!existing) return;
    }
    await upsertTimeSeries(date, asset_class, series_name, 'Estimate', estimate ? 1 : 0);
}

async function estimateDates(asset_class: string, series_name: string): Promise<Set<string>> {
    const rows = await prisma.macro_time_series.findMany({
        where: { asset_class, series_name, column_name: 'Estimate', value: 1 },
        select: { date: true },
    });
    return new Set(rows.map((r: { date: string }) => r.date));
}

/**
 * Recompute Real-M2-YoY = M2-YoY - CPI for a month. Both a CPI and an M2 entry
 * change it, and nothing else in the request path produces it, so both call this.
 * percentile_rank is left for scripts/pg/calculate-real-m2.ts to fill.
 */
async function refreshRealM2(date: string): Promise<number | null> {
    const month = date.substring(0, 7);
    const [m2, cpi] = await Promise.all([
        prisma.macro_time_series.findFirst({
            where: { asset_class: 'economic', series_name: 'M2-YoY', column_name: 'Value', date: { startsWith: month } },
            select: { date: true, value: true },
        }),
        prisma.macro_time_series.findFirst({
            where: { asset_class: 'economic', series_name: 'CPI', column_name: 'Value', date: { startsWith: month } },
            select: { value: true },
        }),
    ]);

    if (!m2 || m2.value === null || !cpi || cpi.value === null) return null;

    const realM2 = m2.value - cpi.value;
    await upsertTimeSeries(m2.date, 'economic', 'Real-M2-YoY', 'Value', realM2);
    await upsertPercentile(m2.date, 'economic', 'Real-M2-YoY', 'Value', realM2);
    return realM2;
}

export async function POST(request: NextRequest) {
    try {
        const body = await request.json();
        const { series, date, value } = body as { series: string; date: string; value: number };
        const estimate = body.estimate === true;

        if (!series || !date || value === undefined || value === null) {
            return NextResponse.json({ error: 'Missing required fields: series, date, value' }, { status: 400 });
        }

        const config = SERIES_CONFIG[series];
        if (!config) {
            return NextResponse.json({ error: `Unknown series: ${series}` }, { status: 400 });
        }

        const dates = config.quarterFill ? quarterDates(date) : [toMonthEnd(date)];

        // SP500-EPS: save to quarterly, compute TTM from last 4 quarters, fill 3 months
        if (series === 'SP500-EPS') {
            const quarterDate = toMonthEnd(date);
            // Save quarterly actual
            await upsertTimeSeries(quarterDate, 'valuations', 'SP500-EPS-Quarterly', 'Value', value);

            await setEstimate(quarterDate, 'valuations', 'SP500-EPS-Quarterly', estimate);

            // This quarter feeds its own TTM and that of the next 3, so recompute
            // every one of those that exists (matters when replacing an estimate
            // after later quarters have already been entered).
            const affected = await prisma.macro_time_series.findMany({
                where: { asset_class: 'valuations', series_name: 'SP500-EPS-Quarterly', column_name: 'Value', date: { gte: quarterDate } },
                orderBy: { date: 'asc' },
                take: 4,
                select: { date: true },
            });

            let ttm: number | null = null;
            for (const q of affected) {
                const last4 = await prisma.macro_time_series.findMany({
                    where: { asset_class: 'valuations', series_name: 'SP500-EPS-Quarterly', column_name: 'Value', date: { lte: q.date } },
                    orderBy: { date: 'desc' },
                    take: 4,
                    select: { value: true },
                });
                if (last4.length < 4) continue;
                const qTtm = last4.reduce((s: number, r: { value: number | null }) => s + (r.value ?? 0), 0);
                if (q.date === quarterDate) ttm = qTtm;
                // Fill TTM across the 3 months of the quarter
                for (const d of quarterDates(q.date.substring(0, 7))) {
                    await upsertTimeSeries(d, 'valuations', 'SP500-EPS', 'Value', qTtm);
                }
            }

            const extra = ttm !== null ? ` → TTM: ${ttm.toFixed(2)}` : ' (need 4 quarters for TTM)';
            return NextResponse.json({ success: true, date: quarterDate, dates: [quarterDate], series, value, extra });
        }

        for (const d of dates) {
            await upsertTimeSeries(d, config.asset_class, config.series_name, config.column_name, value);
            await setEstimate(d, config.asset_class, config.series_name, estimate);
            if (!config.timeSeriesOnly) {
                await upsertPercentile(d, config.asset_class, config.series_name, config.column_name, value);
            }
        }

        // Compute YoY for CPI-U and save both nominal and YoY
        let computedYoY: number | null = null;
        let realM2: number | null = null;
        if (series === 'CPI-U') {
            const entryDate = dates[0];
            const [y, m] = entryDate.split('-').map(Number);
            const prevYear = y - 1;
            const prevMonthEnd = new Date(prevYear, m, 0).getDate();
            const prevDate = `${prevYear}-${String(m).padStart(2, '0')}-${String(prevMonthEnd).padStart(2, '0')}`;

            const prevRow = await prisma.macro_time_series.findUnique({
                where: { date_asset_class_series_name_column_name: { date: prevDate, asset_class: 'economic', series_name: 'CPINominal', column_name: 'Value' } },
                select: { value: true },
            });

            if (prevRow?.value) {
                computedYoY = ((value - prevRow.value) / prevRow.value) * 100;
                // Save YoY to CPINominal-YoY and to CPI (the series used by the regime model)
                await upsertTimeSeries(entryDate, 'economic', 'CPINominal-YoY', 'Value', computedYoY);
                await upsertTimeSeries(entryDate, 'economic', 'CPI', 'Value', computedYoY);
                await upsertPercentile(entryDate, 'economic', 'CPI', 'Value', computedYoY);
                realM2 = await refreshRealM2(entryDate);
            }
        }

        // If M2, compute M2-YoY
        if (series === 'M2') {
            const entryDate = dates[0];
            const [y, m] = entryDate.split('-').map(Number);
            const prevYear = y - 1;
            const prevMonthEnd = new Date(prevYear, m, 0).getDate();
            const prevDate = `${prevYear}-${String(m).padStart(2, '0')}-${String(prevMonthEnd).padStart(2, '0')}`;

            const prevRow = await prisma.macro_time_series.findUnique({
                where: { date_asset_class_series_name_column_name: { date: prevDate, asset_class: 'economic', series_name: 'M2SL', column_name: 'Value' } },
                select: { value: true },
            });

            if (prevRow?.value) {
                computedYoY = ((value - prevRow.value) / prevRow.value) * 100;
                await upsertTimeSeries(entryDate, 'economic', 'M2-YoY', 'Value', computedYoY);
                await upsertPercentile(entryDate, 'economic', 'M2-YoY', 'Value', computedYoY);
                realM2 = await refreshRealM2(entryDate);
            }
        }

        const extra = computedYoY !== null
            ? ` → YoY: ${computedYoY.toFixed(2)}%${realM2 !== null ? ` · Real M2: ${realM2.toFixed(2)}%` : ''}`
            : (series === 'CPI-U' ? ' (no prior year data for YoY)' : series === 'M2' ? ' (no prior year data for YoY)' : '');
        return NextResponse.json({ success: true, date: dates[0], dates, series, value, extra });
    } catch (error) {
        console.error('Error inserting data:', error);
        return NextResponse.json({ error: 'Failed to insert data' }, { status: 500 });
    }
}

/** Delete every row for these series on these dates, from all three databases. */
async function deleteRows(asset_class: string, series: string[], dates: string[]) {
    const where = { asset_class, series_name: { in: series }, date: { in: dates } };
    await prisma.$transaction([
        prisma.macro_time_series.deleteMany({ where }),
        prisma.macro_percentile_analysis.deleteMany({ where }),
    ]);

    const client = getStockDataClient();
    if (client) {
        try {
            await client.macro_time_series.deleteMany({ where });
            await client.macro_percentile_analysis.deleteMany({ where });
        } catch (err) {
            console.error('[stockdata] delete error:', err);
        }
    }

    const db = getSqliteDb();
    if (db) {
        try {
            const marks = (xs: string[]) => xs.map(() => '?').join(', ');
            db.prepare(
                `DELETE FROM time_series WHERE asset_class = ? AND series_name IN (${marks(series)}) AND date IN (${marks(dates)})`
            ).run(asset_class, ...series, ...dates);
        } catch (err) {
            console.error('[sqlite] delete error:', err);
        }
    }
}

/**
 * Delete the most recent entry for a series, plus what was computed from it on save.
 * The caller names the date it expects to delete; anything but the latest is refused,
 * so a stale page or a double click can't eat into history.
 */
export async function DELETE(request: NextRequest) {
    const series = request.nextUrl.searchParams.get('series') || '';
    const date = request.nextUrl.searchParams.get('date') || '';

    try {
        const config = SERIES_CONFIG[series];
        if (!config || !date) {
            return NextResponse.json({ error: 'Missing or unknown series / date' }, { status: 400 });
        }

        const inputSeries = series === 'SP500-EPS' ? 'SP500-EPS-Quarterly' : config.series_name;
        const latest = await prisma.macro_time_series.findFirst({
            where: { asset_class: config.asset_class, series_name: inputSeries, column_name: 'Value' },
            orderBy: { date: 'desc' },
            select: { date: true },
        });
        if (latest?.date !== date) {
            return NextResponse.json({ error: `${date} is not the latest entry (latest is ${latest?.date ?? 'none'}). Nothing deleted.` }, { status: 409 });
        }

        if (series === 'SP500-EPS') {
            await deleteRows('valuations', ['SP500-EPS', 'SP500-EPS-2yr', 'SP500-EPS-5yr'], quarterDates(date.substring(0, 7)));
            await deleteRows('valuations', ['SP500-EPS-Quarterly'], [date]);
        } else {
            const derived = series === 'M2' ? ['M2-YoY', 'Real-M2-YoY'] : ['CPINominal-YoY', 'CPI', 'Real-M2-YoY'];
            await deleteRows('economic', [config.series_name, ...derived], [date]);
        }

        return NextResponse.json({ success: true, series, date });
    } catch (error) {
        console.error('Error deleting data:', error);
        return NextResponse.json({ error: 'Failed to delete data' }, { status: 500 });
    }
}

export async function GET(request: NextRequest) {
    const series = request.nextUrl.searchParams.get('series') || 'CPI';

    try {
        const config = SERIES_CONFIG[series];
        if (!config) {
            return NextResponse.json({ error: `Unknown series: ${series}` }, { status: 400 });
        }

        const where = { asset_class: config.asset_class, series_name: config.series_name, column_name: config.column_name };

        const take = series === 'CPI-U' ? 42 : 30;
        const rowsDesc = config.timeSeriesOnly
            ? await prisma.macro_time_series.findMany({ where, orderBy: { date: 'desc' }, take, select: { date: true, value: true } })
            : await prisma.macro_percentile_analysis.findMany({ where, orderBy: { date: 'desc' }, take, select: { date: true, value: true } });

        const rows = [...rowsDesc].reverse();

        // For M2 or CPI-U, fetch YoY values
        let yoyMap: Record<string, number> = {};
        if (series === 'M2') {
            const yoyRows = await prisma.macro_time_series.findMany({
                where: { asset_class: 'economic', series_name: 'M2-YoY', column_name: 'Value' },
                orderBy: { date: 'desc' },
                take: 30,
                select: { date: true, value: true },
            });
            for (const r of yoyRows) if (r.value !== null) yoyMap[r.date] = r.value;
        }
        if (series === 'CPI-U') {
            // Calculate YoY from the fetched rows directly
            const valueByDate: Record<string, number> = {};
            for (const r of rows) if (r.value !== null) valueByDate[r.date] = r.value!;
            for (const r of rows) {
                if (r.value === null) continue;
                const [y, m] = r.date.split('-').map(Number);
                const prevYear = y - 1;
                const prevMonthEnd = new Date(prevYear, m, 0).getDate();
                const prevDate = `${prevYear}-${String(m).padStart(2, '0')}-${String(prevMonthEnd).padStart(2, '0')}`;
                const prevVal = valueByDate[prevDate];
                if (prevVal) yoyMap[r.date] = ((r.value - prevVal) / prevVal) * 100;
            }
        }

        const QUARTER_MONTHS = new Set([3, 6, 9, 12]);
        let data: { date: string; value: number | null; isFilled: boolean }[];
        const estimates = await estimateDates(config.asset_class, config.series_name);

        if (config.quarterFill) {
            let start = 0;
            while (start < rows.length && !QUARTER_MONTHS.has(parseInt(rows[start].date.split('-')[1]))) start++;
            const aligned = rows.slice(start);

            const chunks: { date: string; value: number | null; isFilled: boolean }[][] = [];
            let chunk: { date: string; value: number | null; isFilled: boolean }[] = [];
            for (const row of aligned) {
                const m = parseInt(row.date.split('-')[1]);
                const isAnchor = QUARTER_MONTHS.has(m);
                if (isAnchor && chunk.length > 0) { chunks.push(chunk); chunk = []; }
                chunk.push({ ...row, isFilled: !isAnchor });
            }
            if (chunk.length > 0) chunks.push(chunk);
            data = chunks.filter(c => c.length === 3).reverse().slice(0, 8).flat();
        } else {
            data = rows.reverse().map(row => ({ ...row, isFilled: false, yoy: yoyMap[row.date] ?? null, estimate: estimates.has(row.date) }));
        }

        // For SP500-EPS, also load quarterly actuals from DB
        let quarterly: { date: string; eps: number; estimate: boolean }[] = [];
        if (series === 'SP500-EPS') {
            const quarterlyEstimates = await estimateDates('valuations', 'SP500-EPS-Quarterly');
            const qRows = await prisma.macro_time_series.findMany({
                where: { asset_class: 'valuations', series_name: 'SP500-EPS-Quarterly', column_name: 'Value' },
                orderBy: { date: 'desc' },
                take: 32,
                select: { date: true, value: true },
            });
            quarterly = qRows.filter((r: { date: string; value: number | null }) => r.value !== null).map((r: { date: string; value: number | null }) => ({ date: r.date, eps: r.value!, estimate: quarterlyEstimates.has(r.date) }));
        }

        return NextResponse.json({ series, data, quarterly });
    } catch (error) {
        return NextResponse.json({ error: 'Failed to fetch data' }, { status: 500 });
    }
}