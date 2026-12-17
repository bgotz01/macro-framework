import { prisma } from '@/lib/prisma';

const INDEXES = [
    { series: 'US/DJI', label: 'Dow Jones', region: 'North America' },
    { series: 'US/GSPC', label: 'S&P 500', region: 'North America' },
    { series: 'US/IXIC', label: 'Nasdaq Composite', region: 'North America' },
    { series: 'NDX', label: 'Nasdaq 100', region: 'North America' },
    { series: 'US/RUT', label: 'Russell 2000', region: 'North America' },
    { series: 'GSPTSE', label: 'S&P/TSX', region: 'North America' },
    { series: 'FTSE', label: 'FTSE 100', region: 'Europe' },
    { series: 'GDAXI', label: 'DAX', region: 'Europe', totalReturn: true },
    { series: 'N225', label: 'Nikkei 225', region: 'Asia' },
    { series: 'HSI', label: 'Hang Seng', region: 'Asia' },
];

export const DECADES = [1960, 1970, 1980, 1990, 2000, 2010, 2020];

export interface DecadeReturn {
    startDate: string;
    endDate: string;
    total: number; // %
    annualized: number | null; // %, null when the span is under a year
    partial: boolean; // data begins after the decade did
}

export interface IndexDecadeReturns {
    series: string;
    label: string;
    region: string;
    totalReturn: boolean;
    decades: Record<number, DecadeReturn | null>;
}

interface Bound {
    series: string;
    decade: number;
    first_date: string;
    first_value: number;
    last_date: string;
    last_value: number;
}

export async function getDecadeReturns(): Promise<IndexDecadeReturns[]> {
    // Some index updates since Apr 2026 were stored under asset_class 'bonds',
    // so read both and prefer the 'equities' row where a date exists in each.
    const bounds = await prisma.$queryRaw<Bound[]>`
        WITH daily AS (
            SELECT DISTINCT ON (series_name, date)
                   series_name AS series, date::text AS date, value::float8 AS value
            FROM macro_time_series
            WHERE asset_class IN ('equities', 'bonds')
              AND series_name = ANY(${INDEXES.map(i => i.series)})
              AND column_name = 'Value'
              AND value > 0
              AND date::text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
            ORDER BY series_name, date, (asset_class = 'equities') DESC
        )
        SELECT series,
               (substring(date, 1, 4)::int / 10 * 10) AS decade,
               min(date) AS first_date,
               (array_agg(value ORDER BY date ASC))[1] AS first_value,
               max(date) AS last_date,
               (array_agg(value ORDER BY date DESC))[1] AS last_value
        FROM daily
        GROUP BY 1, 2
    `;

    const byKey = new Map(bounds.map(b => [`${b.series}:${b.decade}`, b]));

    return INDEXES.map(index => {
        const decades: Record<number, DecadeReturn | null> = {};
        for (const decade of DECADES) {
            const cur = byKey.get(`${index.series}:${decade}`);
            if (!cur) {
                decades[decade] = null;
                continue;
            }
            // Measure from the previous decade's last close. Without one, use the first
            // close available, which counts as a full decade only if it's in early January.
            const prev = byKey.get(`${index.series}:${decade - 10}`);
            const startDate = prev ? prev.last_date : cur.first_date;
            const startValue = prev ? prev.last_value : cur.first_value;
            const multiple = cur.last_value / startValue;
            const years = (Date.parse(cur.last_date) - Date.parse(startDate)) / (365.25 * 864e5);
            decades[decade] = {
                startDate,
                endDate: cur.last_date,
                total: (multiple - 1) * 100,
                annualized: years >= 0.99 ? (multiple ** (1 / years) - 1) * 100 : null,
                partial: !prev && cur.first_date > `${decade}-01-10`,
            };
        }
        return { ...index, totalReturn: index.totalReturn ?? false, decades };
    });
}
