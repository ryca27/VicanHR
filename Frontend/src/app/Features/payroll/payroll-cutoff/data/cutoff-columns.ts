import type { CutoffWorkbookItem } from '../../payroll.model';
import { deductionSourceKeys, expenseDeductionKeys, payrollDeductionColumns } from '../payroll-cutoff-constants';
import type { CutoffBatch } from './cutoff-api';

const payrollAcronyms = new Set(['SSS', 'PHIC', 'HMO', 'SOGCC', 'SMERT', 'CMPP', 'RLM', 'RF', 'DP', 'CA', 'OT', 'DTR', 'AA', 'AB', 'AC', 'AD']);

function payrollColumnLabel(label: string): string {
  return label.replace(/[\p{L}]+/gu, (word, offset: number, source: string) => {
    const upper = word.toUpperCase();
    if (upper === 'BENLIFE') return 'BenLife';
    if (upper === 'PAGIBIG') return 'Pag-IBIG';
    if (upper === 'IBIG' && /pag-$/i.test(source.slice(0, offset))) return 'IBIG';
    if (payrollAcronyms.has(upper)) return upper;
    return word[0].toUpperCase() + word.slice(1).toLowerCase();
  });
}

export const cutoffEmployeeKey = (cutoffId: string, employeeId: string | null | undefined, employeeName: string) =>
  `${cutoffId}|${employeeId?.trim().toUpperCase() ?? ''}|${employeeName.trim().toUpperCase()}`;

export function buildCutoffColumns(baseColumns: readonly string[], batches: readonly CutoffBatch[]) {
  const employeeAmounts = new Map<string, { items: Map<string, number>; expenseTotal: number }>();
  const columnsByCategory = new Map<CutoffWorkbookItem['category'], Map<string, string>>([
    ['Expense', new Map()], ['Allowance', new Map()], ['Adjustment', new Map()],
  ]);
  const workbooks = batches.flatMap(batch =>
    (batch.items?.workbooks ?? []).map(workbook => ({ ...workbook, cutoffId: batch.cutoffId })),
  );
  for (const workbook of workbooks) {
    for (const item of workbook.matched) {
      const key = cutoffEmployeeKey(workbook.cutoffId, item.employeeId, item.employeeName);
      const totals = employeeAmounts.get(key) ?? { items: new Map<string, number>(), expenseTotal: 0 };
      const cents = Math.round(Number(item.amount) * 100);
      const columnKey = `${item.category.toLowerCase()}:${item.label.trim().toUpperCase()}`;
      columnsByCategory.get(item.category)?.set(columnKey, item.label);
      totals.items.set(columnKey, (totals.items.get(columnKey) ?? 0) + cents);
      if (item.category === 'Expense') totals.expenseTotal += cents;
      employeeAmounts.set(key, totals);
    }
  }
  const expenseNamesPresent = !!columnsByCategory.get('Expense')?.size;
  const worksheetColumns = [...columnsByCategory].flatMap(([category, columns]) =>
    [...columns].map(([key, label]) => ({ key, label, category, heading: payrollColumnLabel(label) })),
  );
  const headerCounts = new Map<string, number>();
  for (const column of worksheetColumns) {
    const label = column.label.trim().toUpperCase();
    headerCounts.set(label, (headerCounts.get(label) ?? 0) + 1);
  }
  const staffRegisters = batches.flatMap(({ saved }) =>
    saved.employees.flatMap(row => row.calculatedPay?.staffRegister ? [row.calculatedPay.staffRegister] : []),
  );
  const registerColumns = (category: 'earnings' | 'deductions') =>
    [...new Set(staffRegisters.flatMap(register => Object.keys(register[category])))]
      .sort((left, right) => left.localeCompare(right))
      .map(label => ({
        label,
        heading: payrollColumnLabel(label.replace(/^Other earnings \(A([A-D])\)$/i,
          (_, letter: string) => `Other Earnings ${'ABCD'.indexOf(letter.toUpperCase()) + 1}`)),
        key: `register:${category}:${label}`,
      }));
  const registerEarnings = registerColumns('earnings');
  const registerDeductions = registerColumns('deductions');
  const registerHeaders = new Set([...registerEarnings, ...registerDeductions].map(column => column.heading.toUpperCase()));
  const legacyExpenseHeaders = new Set(payrollDeductionColumns.filter((label, index) =>
    expenseDeductionKeys.has(deductionSourceKeys[index])
    && (expenseNamesPresent || registerHeaders.has(label.toUpperCase())),
  ));
  const visibleDeductions = deductionSourceKeys.filter((_, index) =>
    !legacyExpenseHeaders.has(payrollDeductionColumns[index]),
  );
  const columns = baseColumns.filter(column => !legacyExpenseHeaders.has(column));
  columns.splice(columns.indexOf('Gross Pay'), 0,
    ...(staffRegisters.length ? ['Register Days', 'Legal Holiday OT Hours', 'Special Holiday OT Hours'] : []),
    ...registerEarnings.map(column => column.heading),
    ...worksheetColumns.map(({ label, category, heading }) => {
      return (headerCounts.get(label.trim().toUpperCase()) ?? 0) > 1 ? `${heading} (${category})` : heading;
    }),
  );
  columns.splice(columns.indexOf('Total Deductions'), 0,
    ...registerDeductions.map(column => column.heading),
  );
  return {
    columns, employeeAmounts, worksheetColumns, registerEarnings, registerDeductions, visibleDeductions,
    hasStaffRegister: staffRegisters.length > 0,
  };
}
