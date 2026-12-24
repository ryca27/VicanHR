import { groupPayrollPeriods, payrollPeriodTableRow } from './payroll-periods';
import type { SavedPayrollCutoff } from './modals/upload/upload.models';

describe('payroll dashboard periods', () => {
  const cutoffs: SavedPayrollCutoff[] = [
    { cutoffId: 3, detachment: 'Main Office', period: 'NOVEMBER 16-30 2026', payrollWorkbooks: [] },
    { cutoffId: 2, detachment: 'Other Office', period: 'November 16–30, 2026', payrollWorkbooks: [] },
    { cutoffId: 1, detachment: 'Main Office', period: 'September 1-15, 2026', payrollWorkbooks: [] },
  ];

  it('shows one period across detachments and keeps an attached draft under its cutoff period', () => {
    const groups = groupPayrollPeriods(cutoffs, [
      { draftId: 4, sourceCutoffId: 3, period: 'PAY PERIOD: NOV. 13-26, 2026', isFinalized: false },
    ], false);
    expect(groups.map(group => group.label)).toEqual(['November 16–30, 2026', 'September 1–15, 2026']);
    expect(groups[0].cutoffs.map(cutoff => cutoff.cutoffId)).toEqual([3, 2]);
    expect(groups[0].drafts.map(draft => draft.draftId)).toEqual([4]);
    expect(groups[0].status).toBe('Draft · Attendance saved');
  });

  it('puts an unlinked run in its own period when the dates differ', () => {
    const groups = groupPayrollPeriods(cutoffs, [
      { draftId: 4, period: 'PAY PERIOD: NOV. 13-26, 2026', isFinalized: false },
    ], false);
    expect(groups.map(group => group.label)).toEqual([
      'November 16–30, 2026', 'November 13–26, 2026', 'September 1–15, 2026',
    ]);
  });

  it('summarizes attendance, saved inputs and run states for a period', () => {
    const [period] = groupPayrollPeriods([
      { ...cutoffs[0], attendanceRows: 30, adjustments: [{ period: 'November 1–15', filename: 'adjustment.xlsx' }] },
      { ...cutoffs[1], attendanceRows: 8 },
    ], [
      { draftId: 4, sourceCutoffId: 3, period: cutoffs[0].period, isFinalized: false },
      { draftId: 5, sourceCutoffId: 3, period: cutoffs[0].period, isFinalized: true },
    ], false);

    expect(payrollPeriodTableRow(period)).toMatchObject({
      attendance: 38, inputs: 'Attendance adjustments', drafts: 1, finalized: 1,
    });
  });

});
