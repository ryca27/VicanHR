import type { AttendanceHourField, CutoffPayrollStatus } from '../../modals/upload/upload.models';

export const payrollStatusCodes: Record<CutoffPayrollStatus, number> = { ready: 1, for_approval: 2, needs_attention: 3 };

interface CutoffSummaryRow {
  [field: string]: unknown;
  status?: number;
  adjustmentHours?: Partial<Record<AttendanceHourField, number>>;
  holidayHours?: { legal?: number | null; legalOt?: number | null; special?: number | null; specialOt?: number | null };
}

export function buildCutoffSummary(
  rows: readonly CutoffSummaryRow[],
  { demoMode, hasCalculation, hasUploadedWorkbooks }: {
    demoMode: boolean;
    hasCalculation: boolean;
    hasUploadedWorkbooks: boolean;
  },
) {
  const hasAmount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
  const sumValues = (read: (row: CutoffSummaryRow) => unknown): number | null => {
    const values = rows.map(read);
    return values.length && values.every(hasAmount) ? values.reduce((total, value) => total + value, 0) : null;
  };
  const format = (value: number, currency = false) => value.toLocaleString('en-PH',
    currency ? { style: 'currency', currency: 'PHP' } : { maximumFractionDigits: 2 });
  const hourTotal = (label: string, field: AttendanceHourField, read: (row: CutoffSummaryRow) => unknown) => {
    const total = sumValues(read);
    const adjustment = rows.reduce((hours, row) => hours + (row.adjustmentHours?.[field] ?? 0), 0);
    return {
      label,
      value: total === null ? '—' : format(total),
      base: adjustment && total !== null ? format(total - adjustment) : null,
      adjustment: adjustment ? format(adjustment) : null,
    };
  };
  const hourTotals = [
    hourTotal('Regular', 'regularHours', row => row.regularHours),
    hourTotal('Regular OT', 'overtimeHours', row => demoMode ? row.oTHours : row.regularOvertime),
    hourTotal('Night differential', 'nightDifferentialHours', row => demoMode ? row.nDHours : row.nightDifferentialHours),
    hourTotal('Breaktime', 'btrHours', row => row.btrHours),
    hourTotal('Worked day off', 'wdoHours', row => row.wdoHours),
    hourTotal('Legal holiday', 'legalHolidayHours', row => row.holidayHours?.legal),
    hourTotal('Legal holiday OT', 'legalHolidayOtHours', row => demoMode ? row.lHOTHours : row.holidayHours?.legalOt),
    hourTotal('Special holiday', 'specialHolidayHours', row => row.holidayHours?.special),
    hourTotal('Special holiday OT', 'specialHolidayOtHours', row => demoMode ? row.sHOTHours : row.holidayHours?.specialOt),
  ];
  const currencyValues = (field: string): number[] => rows.map(row => row[field]).filter(hasAmount);
  const subtotal = (values: number[]) => values.length
    ? format(values.reduce((cents, value) => cents + Math.round(value * 100), 0) / 100, true) : '—';
  const completeDeductions = currencyValues('totalDeductions');
  const netPay = currencyValues('netPay');
  const grossPay = currencyValues('grossPay');
  const withholdingTax = currencyValues('withholdingTax');
  const contributionFields = ['sSSEyee', 'philHealthEyee', 'pagibigContribution'];
  const contributions = contributionFields.flatMap(currencyValues);
  const completeContributionRows = rows.filter(row => contributionFields.every(field => hasAmount(row[field])));
  const amountCoverage = (count: number) => count < rows.length
    ? `Recorded for ${count} of ${rows.length} payroll rows` : '';
  const withholdingTaxTotal = subtotal(withholdingTax);
  const withholdingTaxNote = amountCoverage(withholdingTax.length);
  const contributionsTotal = subtotal(contributions);
  const contributionsNote = [
    'SSS, PhilHealth and Pag-IBIG',
    completeContributionRows.length < rows.length
      ? `Complete for ${completeContributionRows.length} of ${rows.length} payroll rows` : '',
  ].filter(Boolean).join(' · ');
  const payrollReadyCount = rows.filter(row => row.status === payrollStatusCodes.ready).length;
  const needsAttentionCount = rows.filter(row => row.status === payrollStatusCodes.needs_attention).length;
  const grossPayTotal = subtotal(grossPay);
  const grossPayNote = hasCalculation && grossPay.length < rows.length
    ? `Calculated for ${grossPay.length} of ${rows.length} payroll rows` : '';
  const deductionsTotal = hasCalculation
    ? subtotal(currencyValues('knownDeductions')) : subtotal(completeDeductions);
  const netPayTotal = subtotal(netPay);
  const deductionsNote = hasCalculation && rows.some(row => typeof row.knownDeductions !== 'number' || typeof row.netPay !== 'number')
    ? 'Partial total · some payroll rows need calculation or review'
    : hasUploadedWorkbooks && !hasCalculation ? 'Matched expense uploads' : '';
  const netPayNote = hasCalculation && netPay.length < rows.length
    ? `Calculated for ${netPay.length} of ${rows.length} payroll rows` : '';
  return {
    employeeCount: rows.length,
    hourTotals,
    withholdingTaxTotal,
    withholdingTaxNote,
    contributionsTotal,
    contributionsNote,
    payrollReadyCount,
    needsAttentionCount,
    grossPayTotal,
    grossPayNote,
    deductionsTotal,
    netPayTotal,
    deductionsNote,
    netPayNote,
  };
}
