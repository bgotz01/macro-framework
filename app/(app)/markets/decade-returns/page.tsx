import PageHeader from '@/components/page-header';
import { DecadeReturnsTable } from '@/components/markets/decade-returns-table';
import { DECADES, getDecadeReturns } from '@/lib/decade-returns';

export const dynamic = 'force-dynamic';

export default async function DecadeReturnsPage() {
    const rows = await getDecadeReturns();

    return (
        <div className="max-w-7xl mx-auto px-4 py-8">
            <PageHeader title="Returns by Decade" subtitle="Major equity indexes compared, decade by decade, in local currency" />
            <DecadeReturnsTable rows={rows} decades={DECADES} />
        </div>
    );
}
