import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check, Copy, Download, Edit3, ExternalLink, Link2, Plus, Printer, QrCode, RefreshCw, Search,
  Table2, Trash2, Users,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import { Badge, Button, Card, EmptyState, Field, IconButton, Input, Modal, Select, Skeleton, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx } from '../../lib/format';

interface TableRow {
  id: string; code: string; label: string | null; seats: number; section: string | null; status: string;
  qr_version: number; is_active: boolean; active_order_id: string | null; active_order_no: string | null;
  active_order_total: number | null; active_order_status: string | null;
}
interface QrData { tableId: string; tableCode: string; branchId: string; token: string; url: string; dataUrl: string; expiresInHours: number }

const STATUSES = ['available', 'occupied', 'reserved', 'cleaning', 'disabled'] as const;
const STATUS_TONE: Record<string, 'success' | 'ember' | 'info' | 'warning' | 'neutral'> = { available: 'success', occupied: 'ember', reserved: 'info', cleaning: 'warning', disabled: 'neutral' };

function escapeHtml(value: string) { return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c)); }

export default function TablesPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { activeBranchId, branches, hasPerm } = useAuth();
  const canManage = hasPerm('table.manage');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [editModal, setEditModal] = useState(false);
  const [draft, setDraft] = useState<{ id?: string; code: string; label: string; seats: number; section: string }>({ code: '', label: '', seats: 2, section: '' });
  const [saving, setSaving] = useState(false);
  const [qrOpen, setQrOpen] = useState<TableRow | null>(null);
  const [qr, setQr] = useState<QrData | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);
  const bulkResults = useRef<{ table: TableRow; qr: QrData }[]>([]);

  const branchName = branches.find((b) => b.id === activeBranchId)?.name ?? 'Outlet';

  const tables = useQuery<TableRow[]>({
    queryKey: ['admin-tables', activeBranchId],
    enabled: Boolean(activeBranchId),
    queryFn: () => api('/api/restaurant/tables'),
  });

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['admin-tables'] });
  const list = tables.data ?? [];
  const sections = Array.from(new Set(list.map((t) => t.section).filter((s): s is string => Boolean(s))));
  const filtered = list.filter((t) =>
    (statusFilter === 'all' || t.status === statusFilter) &&
    (!search.trim() || t.code.toLowerCase().includes(search.trim().toLowerCase()) || (t.label ?? '').toLowerCase().includes(search.trim().toLowerCase()) || (t.section ?? '').toLowerCase().includes(search.trim().toLowerCase())),
  );
  const stats = useMemo(() => ({
    total: list.length, occupied: list.filter((t) => t.status === 'occupied').length, available: list.filter((t) => t.status === 'available').length,
    seats: list.reduce((sum, t) => sum + Number(t.seats ?? 0), 0),
  }), [list]);

  /* ------------------------------- add / edit ------------------------------ */
  const openNew = () => {
    const nextNumber = list.reduce((max, t) => { const n = Number.parseInt(t.code.replace(/\D/g, ''), 10); return Number.isFinite(n) && n > max ? n : max; }, 0) + 1;
    setDraft({ code: String(nextNumber), label: `Table ${nextNumber}`, seats: 4, section: sections[0] ?? 'Main floor' });
    setEditModal(true);
  };
  const openEdit = (table: TableRow) => { setDraft({ id: table.id, code: table.code, label: table.label ?? '', seats: table.seats, section: table.section ?? '' }); setEditModal(true); };
  const saveTable = async () => {
    const code = draft.code.trim().toUpperCase();
    if (!/^[A-Z0-9-]{1,12}$/.test(code)) { toast('Invalid table code', 'Use up to 12 letters, numbers or hyphens — e.g. T12 or A-4.', 'error'); return; }
    if (!draft.label.trim()) { toast('Label is required', 'e.g. Table 12 or Terrace 2', 'error'); return; }
    setSaving(true);
    try {
      const body = { code, label: draft.label.trim(), seats: Math.max(1, Math.min(50, Number(draft.seats) || 1)), section: draft.section.trim() || undefined };
      if (draft.id) await api(`/api/restaurant/tables/${draft.id}`, { method: 'PATCH', body });
      else await api('/api/restaurant/tables', { method: 'POST', body });
      toast(draft.id ? 'Table updated' : 'Table added', `${draft.label.trim()} is ready for guests.`);
      setEditModal(false); invalidate();
    } catch (error) { toast('Could not save table', error instanceof Error ? error.message : 'A table with this code may already exist.', 'error'); }
    finally { setSaving(false); }
  };
  const changeStatus = async (table: TableRow, status: string) => {
    try {
      await api(`/api/restaurant/tables/${table.id}/status`, { method: 'PATCH', body: { status } });
      toast('Table status updated', `${table.label ?? `Table ${table.code}`} is now ${status}.`);
      invalidate();
    } catch (error) { toast('Could not update status', error instanceof Error ? error.message : 'Try again.', 'error'); }
  };
  const removeTable = async (table: TableRow) => {
    if (!window.confirm(`Remove ${table.label ?? `Table ${table.code}`}? Its QR codes will stop working.`)) return;
    try {
      await api(`/api/restaurant/tables/${table.id}`, { method: 'DELETE' });
      toast('Table removed', `${table.label ?? `Table ${table.code}`} is no longer active.`);
      invalidate();
    } catch (error) { toast('Could not remove table', error instanceof Error ? error.message : 'Try again.', 'error'); }
  };

  /* ---------------------------------- QR ----------------------------------- */
  const openQr = async (table: TableRow) => {
    setQrOpen(table); setQr(null); setQrLoading(true);
    try {
      const data = await api<QrData>(`/api/restaurant/tables/${table.id}/qr`);
      setQr(data);
    } catch (error) { toast('Could not generate QR', error instanceof Error ? error.message : 'Try again.', 'error'); setQrOpen(null); }
    finally { setQrLoading(false); }
  };
  const friendlyUrl = (table: TableRow) => `${window.location.origin}/t/${encodeURIComponent(table.code)}${activeBranchId ? `?branch=${encodeURIComponent(branches.find((b) => b.id === activeBranchId)?.code ?? '')}` : ''}`;
  const copy = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); toast('Copied', label); }
    catch { toast('Copy failed', text, 'info'); }
  };
  const downloadQr = () => {
    if (!qr || !qrOpen) return;
    const link = document.createElement('a');
    link.href = qr.dataUrl; link.download = `qr-${branchName.toLowerCase().replace(/\s+/g, '-')}-table-${qr.tableCode}.png`;
    document.body.appendChild(link); link.click(); link.remove();
  };
  const printCards = (cards: { table: TableRow; qr: QrData }[]) => {
    if (cards.length === 0) { toast('No QR codes to print', 'Try again in a moment.', 'error'); return; }
    const win = window.open('', '_blank', 'width=900,height=700');
    if (!win) { toast('Pop-up blocked', 'Allow pop-ups for this site to print QR cards.', 'error'); return; }
    const html = `<!doctype html><html><head><title>${escapeHtml(branchName)} · Table QR codes</title><style>
      *{box-sizing:border-box}body{font-family:ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;padding:24px;background:#fff;color:#0f172a}
      .grid{display:grid;grid-template-columns:repeat(2,1fr);gap:18px}
      .card{border:2px dashed #cbd5e1;border-radius:20px;padding:22px;text-align:center;page-break-inside:avoid;break-inside:avoid}
      .brand{display:inline-block;background:#f97316;color:#fff;border-radius:10px;padding:4px 12px;font-weight:800;font-size:13px;letter-spacing:.04em}
      h1{font-size:24px;margin:12px 0 2px;font-weight:800}.sub{color:#64748b;font-size:13px;margin:0 0 12px}
      img{width:230px;height:230px;border-radius:16px;border:1px solid #e2e8f0}
      .scan{margin-top:10px;font-weight:800;font-size:16px}.url{color:#64748b;font-size:10px;word-break:break-all;margin-top:4px}
      @media print{body{padding:8mm}.grid{grid-template-columns:repeat(2,1fr)}}
    </style></head><body><div class="grid">${cards.map(({ table, qr: code }) => `
      <div class="card"><span class="brand">${escapeHtml(branchName)}</span><h1>${escapeHtml(table.label ?? `Table ${table.code}`)}</h1>
      <p class="sub">${escapeHtml(table.section ?? '')}${table.section ? ' · ' : ''}Seats ${table.seats}</p>
      <img src="${code.dataUrl}" alt="QR code for ${escapeHtml(table.label ?? table.code)}" />
      <p class="scan">Scan to view menu &amp; order</p><p class="url">${escapeHtml(code.url)}</p></div>`).join('')}</div>
      <script>window.onload=function(){setTimeout(function(){window.print()},350)}</script></body></html>`;
    win.document.write(html); win.document.close();
  };
  const generateAll = async () => {
    if (list.length === 0) return;
    setBulkOpen(true); setBulkProgress({ done: 0, total: list.length }); bulkResults.current = [];
    try {
      for (const table of list) {
        try {
          const data = await api<QrData>(`/api/restaurant/tables/${table.id}/qr`);
          bulkResults.current.push({ table, qr: data });
        } catch { /* skip individual failures */ }
        setBulkProgress({ done: bulkResults.current.length, total: list.length });
      }
      setBulkOpen(false); setBulkProgress(null);
      printCards(bulkResults.current);
    } catch (error) {
      setBulkOpen(false); setBulkProgress(null);
      toast('Could not prepare QR sheet', error instanceof Error ? error.message : 'Try again.', 'error');
    }
  };

  return (
    <>
      <PageHeader title="Tables & QR codes" subtitle={`${branchName} · ${stats.total} tables · ${stats.seats} seats · tap any table to view its live order and QR menu`}
        actions={<div className="flex flex-wrap gap-2">
          <Button variant="outline" icon={<Printer className="h-4 w-4" />} disabled={list.length === 0 || bulkProgress !== null} onClick={() => void generateAll()}>Print all QR cards</Button>
          {canManage && <Button icon={<Plus className="h-4 w-4" />} onClick={openNew}>Add table</Button>}
        </div>} />

      {/* stats */}
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: 'Total tables', value: stats.total, icon: <Table2 className="h-4 w-4" />, tone: 'bg-ink-100 text-ink-500 dark:bg-ink-800 dark:text-ink-300' },
          { label: 'Occupied now', value: stats.occupied, icon: <Users className="h-4 w-4" />, tone: 'bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300' },
          { label: 'Available', value: stats.available, icon: <Check className="h-4 w-4" />, tone: 'bg-mint-100 text-mint-600 dark:bg-mint-900/40 dark:text-mint-300' },
          { label: 'Seats on floor', value: stats.seats, icon: <Table2 className="h-4 w-4" />, tone: 'bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300' },
        ].map((s) => (
          <Card key={s.label} className="flex items-center gap-3 py-3.5">
            <span className={cx('grid h-10 w-10 place-items-center rounded-xl', s.tone)}>{s.icon}</span>
            <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">{s.label}</p><p className="tabular font-display text-xl font-extrabold">{s.value}</p></div>
          </Card>
        ))}
      </div>

      {/* filters */}
      <Card className="mb-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by table code, label or section…" className="pl-10" />
          </div>
          <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
            {['all', ...STATUSES].map((s) => (
              <button key={s} onClick={() => setStatusFilter(s)} className={cx('shrink-0 rounded-full px-3.5 py-1.5 text-xs font-bold capitalize transition', statusFilter === s ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'bg-ink-100 text-ink-500 hover:bg-ink-200 dark:bg-ink-800 dark:text-ink-300')}>{s === 'all' ? 'All statuses' : s}</button>
            ))}
          </div>
          <Button variant="outline" icon={<RefreshCw className={cx('h-4 w-4', tables.isFetching && 'animate-spin')} />} onClick={invalidate}>Refresh</Button>
        </div>
      </Card>

      {tables.isPending ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">{[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <Skeleton key={i} className="h-44 w-full" />)}</div>
      ) : tables.isError ? (
        <Card><EmptyState icon={<Table2 className="h-5 w-5" />} title="Could not load tables" description={(tables.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={invalidate}>Retry</Button>} /></Card>
      ) : filtered.length === 0 ? (
        <Card><EmptyState icon={<Table2 className="h-5 w-5" />} title={list.length === 0 ? 'No tables yet' : 'No tables match this view'}
          description={list.length === 0 ? 'Add your dining tables to generate QR codes and start accepting table orders.' : 'Try another search term or status.'}
          action={list.length === 0 ? (canManage ? <Button icon={<Plus className="h-4 w-4" />} onClick={openNew}>Add your first table</Button> : undefined) : <Button variant="outline" onClick={() => { setSearch(''); setStatusFilter('all'); }}>Clear filters</Button>} /></Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {filtered.map((table) => (
            <Card key={table.id} className="flex flex-col p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="truncate font-display text-xl font-extrabold leading-tight text-ink-900 dark:text-white">{table.label ?? `Table ${table.code}`}</h3>
                  <p className="mt-0.5 text-[11px] font-bold uppercase tracking-wide text-ink-400">Code {table.code}{table.section ? ` · ${table.section}` : ''} · {table.seats} seats</p>
                </div>
                <Badge tone={STATUS_TONE[table.status] ?? 'neutral'}>{table.status}</Badge>
              </div>

              {table.active_order_id ? (
                <div className="mt-3 rounded-xl bg-ember-50 px-3 py-2 text-xs dark:bg-ember-900/20">
                  <p className="font-bold text-ember-700 dark:text-ember-300">Active order {table.active_order_no}</p>
                  <p className="text-ember-600/80 dark:text-ember-300/70">{table.active_order_status} {table.active_order_total ? '' : ''}</p>
                </div>
              ) : (
                <div className="mt-3 rounded-xl bg-ink-50 px-3 py-2 text-xs font-medium text-ink-400 dark:bg-ink-950">No active order right now</div>
              )}

              {canManage && (
                <div className="mt-2">
                  <Select value={table.status} onChange={(e) => void changeStatus(table, e.target.value)} aria-label={`Status for ${table.label ?? table.code}`} className="py-1.5 text-xs">
                    {STATUSES.map((s) => <option key={s} value={s}>Status: {s}</option>)}
                  </Select>
                </div>
              )}

              <div className="mt-3 flex flex-wrap gap-1.5 border-t border-ink-100 pt-3 dark:border-ink-800">
                <Button size="sm" icon={<QrCode className="h-3.5 w-3.5" />} onClick={() => void openQr(table)}>QR code</Button>
                <a href={friendlyUrl(table)} target="_blank" rel="noreferrer"><Button size="sm" variant="outline" icon={<ExternalLink className="h-3.5 w-3.5" />}>Open menu</Button></a>
                {canManage && <IconButton label="Edit table" onClick={() => openEdit(table)}><Edit3 className="h-4 w-4" /></IconButton>}
                {canManage && <IconButton label="Remove table" className="text-rose-500 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-900/20" onClick={() => void removeTable(table)}><Trash2 className="h-4 w-4" /></IconButton>}
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* ------------------------------ edit modal ---------------------------- */}
      <Modal open={editModal} onClose={() => setEditModal(false)} title={draft.id ? 'Edit table' : 'Add a table'} size="md"
        footer={<><Button variant="ghost" onClick={() => setEditModal(false)}>Cancel</Button><Button loading={saving} onClick={() => void saveTable()}>{draft.id ? 'Save table' : 'Add table'}</Button></>}>
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Table number / code" hint="Unique per outlet, e.g. 12, T-12, A4."><Input value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value.toUpperCase() })} className="font-mono font-bold uppercase" maxLength={12} placeholder="12" /></Field>
            <Field label="Display label" hint="Shown to guests, e.g. Table 12 or Terrace 2."><Input value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} maxLength={60} placeholder="Table 12" /></Field>
            <Field label="Seats"><Input type="number" min={1} max={50} value={draft.seats} onChange={(e) => setDraft({ ...draft, seats: Number(e.target.value) || 1 })} /></Field>
            <Field label="Section" hint="e.g. Main floor, Terrace, Rooftop, Private dining."><Input value={draft.section} onChange={(e) => setDraft({ ...draft, section: e.target.value })} maxLength={60} placeholder="Main floor" list="table-sections" /><datalist id="table-sections">{sections.map((s) => <option key={s} value={s} />)}</datalist></Field>
          </div>
          <p className="rounded-xl bg-ink-50 px-3 py-2 text-xs text-ink-500 dark:bg-ink-950">QR codes for a table stay valid across guests: each scan starts a fresh, secure 12-hour menu session.</p>
        </div>
      </Modal>

      {/* ------------------------------- QR modal ----------------------------- */}
      <Modal open={Boolean(qrOpen)} onClose={() => { setQrOpen(null); setQr(null); }} title={qrOpen ? `QR menu · ${qrOpen.label ?? `Table ${qrOpen.code}`}` : 'QR menu'} size="md"
        footer={<><Button variant="ghost" onClick={() => { setQrOpen(null); setQr(null); }}>Close</Button>{qr && qrOpen && <>
          <Button variant="outline" icon={<Copy className="h-4 w-4" />} onClick={() => void copy(qr.url, 'QR menu link copied')}>Copy link</Button>
          <Button variant="outline" icon={<Printer className="h-4 w-4" />} onClick={() => printCards([{ table: qrOpen, qr }])}>Print card</Button>
          <Button icon={<Download className="h-4 w-4" />} onClick={downloadQr}>Download PNG</Button>
        </>}</>}>
        {qrLoading || !qr || !qrOpen ? (
          <div className="space-y-3"><Skeleton className="mx-auto h-64 w-64 rounded-3xl" /><Skeleton className="h-10 w-full" /><Skeleton className="h-8 w-2/3 mx-auto" /></div>
        ) : (
          <div className="space-y-4 text-center">
            <div className="inline-block rounded-3xl border border-ink-200 bg-white p-3 shadow-soft dark:border-ink-700">
              <img src={qr.dataUrl} alt={`QR code for ${qrOpen.label ?? `Table ${qrOpen.code}`}`} className="h-60 w-60 rounded-2xl" />
            </div>
            <div>
              <p className="font-display text-xl font-extrabold text-ink-900 dark:text-white">{qrOpen.label ?? `Table ${qrOpen.code}`}</p>
              <p className="text-xs font-semibold text-ink-400">{branchName}{qrOpen.section ? ` · ${qrOpen.section}` : ''} · Seats {qrOpen.seats}</p>
              <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-mint-100 px-3 py-1 text-[11px] font-bold text-mint-700 dark:bg-mint-900/40 dark:text-mint-300"><Check className="h-3.5 w-3.5" />Ready to scan · valid {qr.expiresInHours} hours per session</p>
            </div>
            <div className="rounded-2xl bg-ink-50 p-3 text-left dark:bg-ink-950">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-ink-400"><Link2 className="h-3.5 w-3.5" />Direct menu link</p>
              <p className="mt-1 select-all break-all font-mono text-xs text-ink-700 dark:text-ink-200">{qr.url}</p>
              <p className="mt-2 text-[11px] text-ink-400">Short table link (always opens a fresh session): <span className="select-all font-mono text-ink-500">{friendlyUrl(qrOpen)}</span></p>
            </div>
            <p className="text-xs text-ink-400">Place the printed QR on the table. Guests scan it to browse the menu in their language and order — no app needed.</p>
          </div>
        )}
      </Modal>

      {/* --------------------------- bulk print modal ------------------------- */}
      <Modal open={bulkOpen} onClose={() => undefined} title="Preparing QR cards…" size="sm">
        <div className="space-y-3 text-center">
          <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300"><QrCode className="h-7 w-7" /></div>
          <p className="text-sm font-semibold text-ink-700 dark:text-ink-200">{bulkProgress ? `${bulkProgress.done} of ${bulkProgress.total} QR codes generated` : 'Generating…'}</p>
          <div className="h-2 w-full overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800"><div className="h-full rounded-full bg-ember-500 transition-all" style={{ width: `${bulkProgress && bulkProgress.total ? Math.round((bulkProgress.done / bulkProgress.total) * 100) : 5}%` }} /></div>
          <p className="text-xs text-ink-400">A print preview opens when all cards are ready.</p>
        </div>
      </Modal>
    </>
  );
}
