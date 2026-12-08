import type { PayrollDraftSummary } from './payroll.model';
import type { SavedPayrollCutoff } from './modals/upload/upload.models';
import { monthMap } from './modals/upload/upload-constants';

const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];

interface CalendarPeriod {
  id: string;
  label: string;
  through: number;
}

export function calendarPeriod(label: string): CalendarPeriod {
  const source = label.trim().replace(/^(?:PAYROLL PERIOD|PAY PERIOD)\s*:\s*/i, '')
    .replace(/\s*\(fictional ledger test\)$/i, '').replace(/[–—]/g, '-');
  const monthFirst = /^([a-z]+)\.?\s+(\d{1,2})\s*-\s*(\d{1,2})[\s,]+(\d{4})$/i.exec(source);
  const yearFirst = /^(\d{4})\s+([a-z]+)\.?\s+(\d{1,2})\s*-\s*(\d{1,2})$/i.exec(source);
  const iso = /^(\d{4})-(\d{2})-(\d{2})\s+(?:to|-)\s+(\d{4})-(\d{2})-(\d{2})$/i.exec(source);
  let start: number[] | undefined;
  let end: number[] | undefined;
  if (iso) {
    start = iso.slice(1, 4).map(Number);
    end = iso.slice(4).map(Number);
  } else if (monthFirst || yearFirst) {
    const [month, firstDay, lastDay, year] = monthFirst?.slice(1) ??
      (yearFirst ? [yearFirst[2], yearFirst[3], yearFirst[4], yearFirst[1]] : []);
    const monthIndex = monthMap[month.toLowerCase()];
    if (monthIndex !== undefined) {
      start = [Number(year), monthIndex + 1, Number(firstDay)];
      end = [Number(year), monthIndex + 1, Number(lastDay)];
    }
  }
  if (start && end) {
    const key = (date: number[]) => date[0] * 10000 + date[1] * 100 + date[2];
    const sameMonth = start[0] === end[0] && start[1] === end[1];
    return {
      id: `${key(start)}-${key(end)}`,
      label: sameMonth
        ? `${months[start[1] - 1]} ${start[2]}–${end[2]}, ${end[0]}`
        : `${months[start[1] - 1]} ${start[2]}, ${start[0]} – ${months[end[1] - 1]} ${end[2]}, ${end[0]}`,
      through: key(end),
    };
  }
  return { id: source.toLowerCase().replace(/\s+/g, ' '), label: source, through: 0 };
}

export interface PayrollPeriodGroup extends CalendarPeriod {
  status: string;
  cutoffs: SavedPayrollCutoff[];
  drafts: PayrollDraftSummary[];
}

export function groupPayrollPeriods(
  cutoffs: SavedPayrollCutoff[], drafts: PayrollDraftSummary[], testing: boolean,
): PayrollPeriodGroup[] {
  const groups = new Map<string, PayrollPeriodGroup>();
  const cutoffPeriods = new Map<number, PayrollPeriodGroup>();
  const groupFor = (label: string): PayrollPeriodGroup => {
    const period = calendarPeriod(label);
    const group = groups.get(period.id) ?? { ...period, status: '', cutoffs: [], drafts: [] };
    groups.set(period.id, group);
    return group;
  };

  for (const cutoff of cutoffs) {
    if (testing && !cutoff.payrollWorkbooks?.length) continue;
    const group = groupFor(cutoff.period);
    group.cutoffs.push(cutoff);
    cutoffPeriods.set(cutoff.cutoffId, group);
  }
  for (const draft of drafts) {
    const group = cutoffPeriods.get(draft.sourceCutoffId ?? -1) ?? groupFor(draft.period);
    group.drafts.push(draft);
  }
  for (const group of groups.values()) {
    const calculated = new Set(group.drafts.map(draft => draft.sourceCutoffId));
    const statuses = new Set([
      ...group.drafts.map(draft => draft.isFinalized ? 'Finalized' : 'Draft'),
      ...group.cutoffs.filter(cutoff => !calculated.has(cutoff.cutoffId)).map(cutoff =>
        cutoff.payrollWorkbooks?.length ? 'Inputs saved' : 'Attendance saved',
      ),
    ]);
    group.status = [...statuses].join(' · ');
  }
  return [...groups.values()].sort((left, right) => right.through - left.through);
}

export function payrollPeriodTableRow(period: PayrollPeriodGroup) {
  const inputs = new Set(period.cutoffs.flatMap(cutoff =>
    cutoff.payrollWorkbooks?.map(workbook => workbook.documentType) ?? [],
  ));
  const adjustments = period.cutoffs.reduce((total, cutoff) => total + (cutoff.adjustments?.length ?? 0), 0);
  const attendance = period.cutoffs.length > 0 && period.cutoffs.every(cutoff => cutoff.attendanceRows !== undefined)
    ? period.cutoffs.reduce((total, cutoff) => total + (cutoff.attendanceRows ?? 0), 0) : '—';
  return {
    period: period.label,
    status: period.status,
    attendance,
    inputs: [
      adjustments ? 'Attendance adjustments' : '',
      inputs.has('expenses') ? 'Expenses' : '',
      inputs.has('allowances') ? 'Allowances' : '',
    ].filter(Boolean).join(' · ') || '—',
    drafts: period.drafts.filter(draft => !draft.isFinalized).length,
    finalized: period.drafts.filter(draft => draft.isFinalized).length,
  };
}
