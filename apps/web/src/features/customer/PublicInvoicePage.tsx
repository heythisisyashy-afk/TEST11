import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { AlertCircle, Download, Printer, Receipt } from 'lucide-react';
import type { OrderView } from '@restro/shared';
import { Button, EmptyState, Skeleton } from '../../components/ui';
import { api } from '../../lib/api';
import { dateTime, money } from '../../lib/format';

interface PublicInvoice {
  invoice: { id: string; invoiceNo: string; totals: Record<string, number>; taxBreakdown: { name: string; rateBps: number; amount: number }[]; issuedAt: string };
  order: OrderView | null;
  orderNo: string;
  customerName: string | null;
  tableCode: string | null;
  restaurant: { name: string; logoUrl: string | null; gstin: string | null; phone: string | null; address: { line1?: string; city?: string; state?: string; pincode?: string }; currency: string };
  branch: { name: string; address: Record<string, unknown>; phone: string | null };
  pdfUrl: string;
}

export default function PublicInvoicePage() {
  const { token } = useParams<{ token: string }>();
  const query = useQuery<PublicInvoice>({
    queryKey: ['public-invoice', token],
    enabled: Boolean(token),
    retry: false,
    queryFn: () => api(`/api/invoices/share/${encodeURIComponent(token ?? '')}`, { auth: false }),
  });

  if (query.isPending) {
    return <div className="mx-auto max-w-3xl space-y-4 px-4 py-10"><Skeleton className="h-44 w-full" /><Skeleton className="h-72 w-full" /></div>;
  }
  if (query.isError || !query.data) {
    return (
      <div className="mx-auto min-h-screen max-w-lg px-4 py-16">
        <EmptyState icon={<Receipt className="h-5 w-5" />} title="Invoice not available"
          description={(query.error as Error)?.message ?? 'This invoice link may have expired or is incorrect.'}
          action={<Link to="/"><Button>Go to homepage</Button></Link>} />
      </div>
    );
  }

  const data = query.data;
  const totals = data.invoice.totals ?? {};
  const address = [data.restaurant.address?.line1, data.restaurant.address?.city, data.restaurant.address?.state, data.restaurant.address?.pincode].filter(Boolean).join(', ');

  return (
    <div className="min-h-screen bg-ink-100 px-4 py-6 dark:bg-ink-950 sm:py-10 print:bg-white print:p-0">
      <div className="mx-auto max-w-3xl">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 print:hidden">
          <Link to="/" className="text-sm font-bold text-ink-500 hover:text-ember-600">← RestroOS</Link>
          <div className="flex gap-2">
            <Button variant="outline" icon={<Printer className="h-4 w-4" />} onClick={() => window.print()}>Print</Button>
            <a href={data.pdfUrl} target="_blank" rel="noreferrer"><Button icon={<Download className="h-4 w-4" />}>Download PDF</Button></a>
          </div>
        </div>

        <div className="overflow-hidden rounded-3xl border border-ink-200 bg-white shadow-soft dark:border-ink-800 dark:bg-ink-900 print:border-0 print:shadow-none">
          <div className="flex flex-col gap-4 border-b border-ink-100 bg-gradient-to-r from-ink-900 to-ember-900 p-6 text-white sm:flex-row sm:items-start sm:justify-between print:bg-white print:text-black">
            <div className="flex items-start gap-3">
              {data.restaurant.logoUrl
                ? <img src={data.restaurant.logoUrl} alt="" className="h-12 w-12 rounded-xl object-cover" />
                : <span className="grid h-12 w-12 place-items-center rounded-xl bg-ember-500 font-display text-xl font-black text-white">{data.restaurant.name.slice(0, 1)}</span>}
              <div>
                <h1 className="font-display text-xl font-extrabold">{data.restaurant.name}</h1>
                <p className="text-xs text-white/65 print:text-black/60">{data.branch.name}</p>
                {address && <p className="mt-1 text-xs text-white/55 print:text-black/60">{address}</p>}
                {data.restaurant.gstin && <p className="text-xs text-white/55 print:text-black/60">GSTIN: {data.restaurant.gstin}</p>}
                {data.restaurant.phone && <p className="text-xs text-white/55 print:text-black/60">Phone: {data.restaurant.phone}</p>}
              </div>
            </div>
            <div className="sm:text-right">
              <p className="text-[11px] font-bold uppercase tracking-[.2em] text-ember-200 print:text-black/50">Tax invoice</p>
              <p className="font-display text-2xl font-extrabold">{data.invoice.invoiceNo}</p>
              <p className="mt-1 text-xs text-white/60 print:text-black/60">Issued {dateTime(data.invoice.issuedAt)}</p>
            </div>
          </div>

          <div className="grid gap-4 border-b border-ink-100 p-6 dark:border-ink-800 sm:grid-cols-3 print:border-ink-200">
            <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Billed to</p><p className="mt-1 text-sm font-bold text-ink-900 dark:text-white">{data.customerName || 'Guest'}</p></div>
            <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Order</p><p className="mt-1 text-sm font-bold text-ink-900 dark:text-white">{data.orderNo}</p></div>
            <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Table</p><p className="mt-1 text-sm font-bold text-ink-900 dark:text-white">{data.tableCode ? `Table ${data.tableCode}` : '—'}</p></div>
          </div>

          <div className="p-6">
            {data.order?.lines?.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[480px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-ink-200 text-[11px] font-bold uppercase tracking-wide text-ink-400 dark:border-ink-700">
                      <th className="pb-2 pr-3">Item</th><th className="pb-2 pr-3 text-center">Qty</th><th className="pb-2 pr-3 text-right">Rate</th><th className="pb-2 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ink-100 dark:divide-ink-800">
                    {data.order.lines.map((line) => (
                      <tr key={line.id}>
                        <td className="py-2.5 pr-3">
                          <p className="font-semibold text-ink-800 dark:text-ink-100">{line.name}{line.variantName ? ` · ${line.variantName}` : ''}</p>
                          {line.options && line.options.length > 0 && <p className="text-xs text-ink-400">{line.options.map((o) => o.name).join(', ')}</p>}
                        </td>
                        <td className="tabular py-2.5 pr-3 text-center text-ink-600 dark:text-ink-300">{line.quantity}</td>
                        <td className="tabular py-2.5 pr-3 text-right text-ink-600 dark:text-ink-300">{money(line.unitPrice)}</td>
                        <td className="tabular py-2.5 text-right font-semibold text-ink-900 dark:text-white">{money(line.lineTotal)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="text-sm text-ink-500">Line items are not available for this invoice.</p>}

            <div className="mt-5 ml-auto max-w-xs space-y-1.5 text-sm">
              <div className="flex justify-between text-ink-500"><span>Subtotal</span><span className="tabular text-ink-800 dark:text-ink-100">{money(totals.subtotal ?? 0)}</span></div>
              {Number(totals.discount ?? 0) > 0 && <div className="flex justify-between text-mint-700 dark:text-mint-300"><span>Discount</span><span className="tabular">− {money(totals.discount ?? 0)}</span></div>}
              <div className="flex justify-between text-ink-500"><span>Taxable value</span><span className="tabular text-ink-800 dark:text-ink-100">{money(totals.taxable ?? 0)}</span></div>
              {(data.invoice.taxBreakdown ?? []).map((tax) => (
                <div key={tax.name} className="flex justify-between text-ink-500"><span>{tax.name} ({(tax.rateBps / 100).toFixed(2)}%)</span><span className="tabular text-ink-800 dark:text-ink-100">{money(tax.amount)}</span></div>
              ))}
              {Number(totals.serviceCharge ?? 0) > 0 && <div className="flex justify-between text-ink-500"><span>Service charge</span><span className="tabular text-ink-800 dark:text-ink-100">{money(totals.serviceCharge ?? 0)}</span></div>}
              {Number(totals.rounding ?? 0) !== 0 && <div className="flex justify-between text-ink-500"><span>Round off</span><span className="tabular text-ink-800 dark:text-ink-100">{money(totals.rounding ?? 0)}</span></div>}
              <div className="mt-2 flex items-center justify-between border-t-2 border-ink-900 pt-3 dark:border-white print:border-black">
                <span className="font-display text-base font-extrabold text-ink-900 dark:text-white">Grand total</span>
                <span className="tabular font-display text-2xl font-black text-ink-900 dark:text-white">{money(totals.total ?? 0)}</span>
              </div>
            </div>

            <p className="mt-6 flex items-center gap-1.5 text-[11px] text-ink-400"><AlertCircle className="h-3.5 w-3.5" />This is a computer-generated invoice. Thank you for dining with us!</p>
          </div>
        </div>
      </div>
    </div>
  );
}
