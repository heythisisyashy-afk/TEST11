import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Copy, ExternalLink, FileText, Link2, Mail, MessageCircle, Receipt, RefreshCw, Search, Send, Smartphone,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import { Badge, Button, Card, EmptyState, Field, Input, Modal, Select, Skeleton, Table, useToast } from '../../components/ui';
import { api, openProtectedPdf } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { dateTime, money } from '../../lib/format';

interface InvoiceItem {
  id: string; invoiceNo: string; orderId: string; branchId: string; orderNo: string; customerName: string | null; customerPhone: string | null;
  tableCode: string | null; serviceType: string; paymentStatus: string;
  totals: { subtotal?: number; discount?: number; tax?: number; total?: number; [key: string]: number | undefined };
  shareToken: string | null; issuedAt: string; createdAt: string;
}
interface InvoiceList { items: InvoiceItem[]; page: number; limit: number; total: number; summary: { total: number; tax: number } }

export default function InvoicesPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { activeBranchId } = useAuth();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [sendTarget, setSendTarget] = useState<InvoiceItem | null>(null);
  const [channel, setChannel] = useState<'whatsapp' | 'sms' | 'email' | 'in_app'>('whatsapp');
  const [destination, setDestination] = useState('');
  const [sending, setSending] = useState(false);

  const params = new URLSearchParams({ page: String(page), limit: '20' });
  if (search.trim()) params.set('q', search.trim());
  const list = useQuery<InvoiceList>({
    queryKey: ['invoices-list', activeBranchId, search.trim(), page],
    queryFn: () => api(`/api/invoices?${params.toString()}`),
  });

  const data = list.data;
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  const shareUrl = (invoice: InvoiceItem) => `${window.location.origin}/i/${invoice.shareToken ?? ''}`;

  const copyLink = async (invoice: InvoiceItem) => {
    if (!invoice.shareToken) return;
    try {
      await navigator.clipboard.writeText(shareUrl(invoice));
      toast('Link copied', 'Share this link with your guest to view the invoice.');
    } catch {
      toast('Could not copy link', shareUrl(invoice), 'info');
    }
  };

  const openSend = (invoice: InvoiceItem) => {
    setSendTarget(invoice);
    setChannel(invoice.customerPhone ? 'whatsapp' : 'in_app');
    setDestination(invoice.customerPhone ?? '');
  };

  const sendInvoice = async () => {
    if (!sendTarget) return;
    setSending(true);
    try {
      const body: Record<string, string> = { channel };
      if (channel === 'whatsapp' || channel === 'sms') body.phone = destination.trim();
      if (channel === 'email') body.email = destination.trim();
      await api(`/api/invoices/${sendTarget.id}/send`, { method: 'POST', body });
      toast('Invoice queued', channel === 'in_app' ? 'Shared as an in-app notification.' : `Sending ${sendTarget.invoiceNo} via ${channel}.`);
      setSendTarget(null);
      void queryClient.invalidateQueries({ queryKey: ['invoices-list'] });
    } catch (error) {
      toast('Could not send invoice', error instanceof Error ? error.message : 'Please try again.', 'error');
    } finally { setSending(false); }
  };

  const channelOptions = [
    { id: 'whatsapp', label: 'WhatsApp', icon: <MessageCircle className="h-4 w-4" /> },
    { id: 'sms', label: 'SMS', icon: <Smartphone className="h-4 w-4" /> },
    { id: 'email', label: 'Email', icon: <Mail className="h-4 w-4" /> },
    { id: 'in_app', label: 'In-app', icon: <Send className="h-4 w-4" /> },
  ] as const;

  return (
    <>
      <PageHeader title="Invoices" subtitle="GST-ready invoices generated from your orders — view, download and share."
        actions={<Button variant="outline" icon={<RefreshCw className={cxSpin(list.isFetching)} />} onClick={() => void list.refetch()}>Refresh</Button>} />

      {data && (
        <div className="mb-4 grid gap-3 sm:grid-cols-3">
          <Card className="flex items-center justify-between gap-3 py-4">
            <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Invoices</p><p className="tabular font-display text-2xl font-extrabold">{data.total}</p></div>
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300"><Receipt className="h-5 w-5" /></span>
          </Card>
          <Card className="flex items-center justify-between gap-3 py-4">
            <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Billed value</p><p className="tabular font-display text-2xl font-extrabold">{money(data.summary.total)}</p></div>
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-mint-100 text-mint-600 dark:bg-mint-900/40 dark:text-mint-300"><FileText className="h-5 w-5" /></span>
          </Card>
          <Card className="flex items-center justify-between gap-3 py-4">
            <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Tax collected</p><p className="tabular font-display text-2xl font-extrabold">{money(data.summary.tax)}</p></div>
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300"><Link2 className="h-5 w-5" /></span>
          </Card>
        </div>
      )}

      <Card className="mb-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
          <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search invoice no, order no, customer name or phone…" className="pl-10" />
        </div>
      </Card>

      <Card className="p-0 sm:p-0">
        {list.isPending ? (
          <div className="space-y-2 p-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : list.isError ? (
          <div className="p-5"><EmptyState icon={<Receipt className="h-5 w-5" />} title="Could not load invoices" description={(list.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void list.refetch()}>Retry</Button>} /></div>
        ) : !data || data.items.length === 0 ? (
          <div className="p-5">
            <EmptyState icon={<Receipt className="h-5 w-5" />} title="No invoices yet" description="Generate an invoice from the POS after taking a payment, or from the Orders screen. It will appear here with a shareable link and PDF."
              action={<Button variant="outline" onClick={() => { setSearch(''); setPage(1); }}>Clear search</Button>} />
          </div>
        ) : (
          <>
            <Table headers={['Invoice', 'Issued', 'Order', 'Customer', 'Total', 'Tax', 'Actions']}>
              {data.items.map((invoice) => (
                <tr key={invoice.id} className="align-middle">
                  <td className="px-3 py-3">
                    <p className="font-bold text-ink-900 dark:text-white">{invoice.invoiceNo}</p>
                    <Badge tone={invoice.paymentStatus === 'paid' ? 'success' : 'warning'} className="mt-1">{invoice.paymentStatus === 'paid' ? 'Paid' : invoice.paymentStatus.replace(/_/g, ' ')}</Badge>
                  </td>
                  <td className="px-3 py-3 text-xs text-ink-500">{dateTime(invoice.issuedAt)}</td>
                  <td className="px-3 py-3 text-sm font-semibold text-ink-700 dark:text-ink-200">{invoice.orderNo}<p className="text-xs font-normal text-ink-400">{invoice.tableCode ? `Table ${invoice.tableCode}` : invoice.serviceType.replace('_', ' ')}</p></td>
                  <td className="px-3 py-3 text-sm"><p className="font-semibold text-ink-800 dark:text-ink-100">{invoice.customerName || 'Guest'}</p>{invoice.customerPhone && <p className="text-xs text-ink-400">{invoice.customerPhone}</p>}</td>
                  <td className="tabular px-3 py-3 font-extrabold text-ink-900 dark:text-white">{money(invoice.totals.total ?? 0)}</td>
                  <td className="tabular px-3 py-3 text-sm text-ink-500">{money(invoice.totals.tax ?? 0)}</td>
                  <td className="px-3 py-3">
                    <div className="flex flex-wrap gap-1.5">
                      <Button size="sm" variant="outline" icon={<ExternalLink className="h-3.5 w-3.5" />} disabled={!invoice.shareToken} onClick={() => window.open(`/i/${invoice.shareToken}`, '_blank', 'noopener,noreferrer')}>View</Button>
                      <Button size="sm" variant="outline" icon={<FileText className="h-3.5 w-3.5" />} onClick={() => void openProtectedPdf(`/api/invoices/${invoice.id}/pdf`).catch((error: Error) => toast('Could not open PDF', error.message, 'error'))}>PDF</Button>
                      <Button size="sm" variant="outline" icon={<Send className="h-3.5 w-3.5" />} onClick={() => openSend(invoice)}>Send</Button>
                      <Button size="sm" variant="ghost" icon={<Copy className="h-3.5 w-3.5" />} disabled={!invoice.shareToken} onClick={() => void copyLink(invoice)}>Link</Button>
                    </div>
                  </td>
                </tr>
              ))}
            </Table>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 px-4 py-3 text-xs text-ink-500 dark:border-ink-800">
              <span>Showing {(data.page - 1) * data.limit + 1}–{Math.min(data.page * data.limit, data.total)} of {data.total} invoices</span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
                <span className="font-semibold">Page {data.page} of {totalPages}</span>
                <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
              </div>
            </div>
          </>
        )}
      </Card>

      <Modal open={Boolean(sendTarget)} onClose={() => setSendTarget(null)} title={`Send ${sendTarget?.invoiceNo ?? 'invoice'}`}
        footer={<><Button variant="ghost" onClick={() => setSendTarget(null)}>Cancel</Button><Button loading={sending} icon={<Send className="h-4 w-4" />} onClick={() => void sendInvoice()}>Send invoice</Button></>}>
        <div className="space-y-4">
          <Field label="Delivery channel">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {channelOptions.map((option) => (
                <button key={option.id} type="button" onClick={() => {
                  setChannel(option.id);
                  if (option.id === 'email') setDestination('');
                  else if (option.id === 'whatsapp' || option.id === 'sms') setDestination(sendTarget?.customerPhone ?? '');
                }}
                  className={`flex flex-col items-center gap-1.5 rounded-xl border-2 px-2 py-3 text-xs font-bold transition ${channel === option.id ? 'border-ember-500 bg-ember-50 text-ember-700 dark:bg-ember-900/20 dark:text-ember-300' : 'border-ink-200 text-ink-500 dark:border-ink-700'}`}>
                  {option.icon}{option.label}
                </button>
              ))}
            </div>
          </Field>
          {(channel === 'whatsapp' || channel === 'sms') && (
            <Field label="Phone number" hint="We'll include a secure link to the digital invoice and PDF.">
              <Input value={destination} onChange={(e) => setDestination(e.target.value)} type="tel" inputMode="tel" placeholder="+91…" />
            </Field>
          )}
          {channel === 'email' && (
            <Field label="Email address" hint="The customer's saved email is used automatically if left blank.">
              <Input value={destination} onChange={(e) => setDestination(e.target.value)} type="email" placeholder="guest@example.com" />
            </Field>
          )}
          {channel === 'in_app' && <p className="text-sm text-ink-500">The invoice will be shared in-app with linked customers. Share the public link below for guests who didn't share contact details.</p>}
          {sendTarget?.shareToken && (
            <div className="rounded-xl bg-ink-50 p-3 text-xs dark:bg-ink-950">
              <p className="font-bold text-ink-500">Public invoice link</p>
              <p className="mt-1 select-all break-all font-mono text-ink-700 dark:text-ink-200">{shareUrl(sendTarget)}</p>
            </div>
          )}
        </div>
      </Modal>
    </>
  );
}

function cxSpin(fetching: boolean) { return fetching ? 'h-4 w-4 animate-spin' : 'h-4 w-4'; }
