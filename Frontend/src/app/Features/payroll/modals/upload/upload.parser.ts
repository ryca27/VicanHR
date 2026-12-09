import * as XLSX from 'xlsx';
import {Expenses, ParsedExpenseFile, ParsedExpenseWorkbook} from './upload.models'
import {SHEET_TO_EXPENSE} from './upload-constants'

function normalize(value: unknown): string {
    return String(value ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
  }
  
  function parseAmount(value: unknown, sheet: string, excelRow: number): number {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
      const raw = value.trim().replace(/,/g, '');
      if (raw !== '' && /^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) {
        const result = Number(raw);
        if (Number.isFinite(result)) return result;
      }
    }
    throw new Error(`${sheet}!C${excelRow}: invalid amount (${String(value)}).`);
  }

export async function parseExpenseWorkbook(file: File): Promise<ParsedExpenseWorkbook> {
    const input = await file.arrayBuffer();
    const workbook = XLSX.read(input, { type: 'array' });
    const employeeMap = new Map<string, Expenses>();
    const employeeNames = new Map<string, string>();
    const unmappedSheets: string[] = [];
    const warnings: string[] = [];
  
    for (const name of workbook.SheetNames) {
      const key = SHEET_TO_EXPENSE[normalize(name)];
      if (!key) {
        unmappedSheets.push(name);
        continue;
      }
  
      const sheet = workbook.Sheets[name];
      const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
        header: 1,
        raw: true,
        defval: null,
        blankrows: true
      });
  
      if (rows.length === 0) {
        warnings.push(`${name}: empty worksheet.`);
        continue;
      }
  
      const header = rows[0];
      if (
        normalize(header[0]) !== 'EMPLOYEE ID' ||
        normalize(header[1]) !== 'EMPLOYEE NAME' ||
        normalize(header[2]) !== 'AMOUNT'
      ) {
        throw new Error(`${name}: expected EMPLOYEE ID, EMPLOYEE NAME, AMOUNT in columns A-C.`);
      }
  
      for (let index = 1; index < rows.length; index++) {
        const row = rows[index];
        const excelRow = index + 1;
        const employeeNo = String(row[0] ?? '').trim();
        const employeeName = String(row[1] ?? '').trim();
        const amountCell = row[2];
  
        // Ignore empty separators and summary/formula rows without employee details.
        if (!employeeNo && !employeeName) continue;
        if (!employeeNo || !employeeName) {
          throw new Error(`${name}!A${excelRow}: employee ID and name are both required.`);
        }
  
        const amount = parseAmount(amountCell, name, excelRow);
        const existingName = employeeNames.get(employeeNo);
        if (existingName && normalize(existingName) !== normalize(employeeName)) {
          warnings.push(`${name}!A${excelRow}: name differs for employee ${employeeNo}.`);
        }
        employeeNames.set(employeeNo, existingName ?? employeeName);
  
        const employee = employeeMap.get(employeeNo) ?? {};
        if (employee[key]) {
          throw new Error(`${name}!A${excelRow}: duplicate expense entry for ${employeeNo}.`);
        }
        employee[key] = { employeeNo, employeeName, amount };
        employeeMap.set(employeeNo, employee);
      }
    }
  
    return {
      employees: Array.from(employeeMap.values()),
      unmappedSheets,
      warnings
    };
}