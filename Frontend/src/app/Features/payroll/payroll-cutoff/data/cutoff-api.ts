import type { AttendancePost, SavedPayrollCutoff } from '../../modals/upload/upload.models';
import type { CutoffPayrollWorkbooks, PayrollDraftSummary } from '../../payroll.model';
import { groupPayrollPeriods } from '../../payroll-periods';

export interface CutoffBatch {
  cutoffId: string;
  saved: AttendancePost;
  items: CutoffPayrollWorkbooks | null;
}

export async function loadPayrollCutoff(periodKey: string | null, id?: string) {
  let sources: SavedPayrollCutoff[] = [];
  let runs: PayrollDraftSummary[] = [];
  let runsLoadError = false;
  if (periodKey) {
    const [index, runIndex] = await Promise.all([
      fetch('/api/attendance/'),
      fetch('/api/payroll/drafts/?scope=live').catch(() => null),
    ]);
    if (!index.ok) throw new Error('Could not load payroll cutoffs. Sign in as Admin or Finance and retry.');
    const allCutoffs: SavedPayrollCutoff[] = await index.json();
    if (runIndex?.ok) runs = await runIndex.json();
    else runsLoadError = true;
    const period = groupPayrollPeriods(allCutoffs, runs, false).find(group => group.id === periodKey);
    sources = period?.cutoffs ?? [];
    runs = period?.drafts ?? [];
  }
  const sourceIds = periodKey ? sources.map(source => String(source.cutoffId)) : id ? [id] : [];
  if (!sourceIds.length) throw new Error('No attendance cutoffs were found for this period.');
  const batches = await Promise.all(sourceIds.map(async (cutoffId): Promise<CutoffBatch> => {
    const [attendance, workbooks] = await Promise.allSettled([
      fetch(`/api/attendance/${encodeURIComponent(cutoffId)}/`),
      fetch(`/api/payroll/cutoffs/${encodeURIComponent(cutoffId)}/workbooks/`),
    ]);
    if (attendance.status === 'rejected') throw new Error('Could not reach the attendance API.');
    if (!attendance.value.ok) throw new Error(attendance.value.status === 403
      ? 'Sign in as admin or finance to view this cutoff.' : 'Could not load all attendance for this cutoff.');
    const saved: AttendancePost = await attendance.value.json();
    const items: CutoffPayrollWorkbooks | null = workbooks.status === 'fulfilled' && workbooks.value.ok
      ? await workbooks.value.json() : null;
    return { cutoffId, saved, items };
  }));
  return { batches, sources, runs, runsLoadError };
}
