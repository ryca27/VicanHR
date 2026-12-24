import { payrollCutoffEmployees } from './payroll-cutoff-constants';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';

import { PdfService } from '../../../services/pdf-service';
import { PayrollCutoff } from './payroll-cutoff';

describe('PayrollCutoff', () => {
  let fixture: ComponentFixture<PayrollCutoff>;
  let page: HTMLElement;
  let pages: string[];
  const download = vi.fn(async (element: HTMLElement, _filename: string) => {
    pages.push(element.textContent ?? '');
  });

  beforeAll(() => {
    if (typeof HTMLDialogElement.prototype.showModal === 'function') return;
    // The test DOM models dialog attributes but does not implement the top layer.
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', ''); } },
      close: { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open'); } },
    });
  });

  beforeEach(async () => {
    download.mockClear();
    pages = [];
    await TestBed.configureTestingModule({
      imports: [PayrollCutoff],
      providers: [
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'demo' })) } },
        { provide: PdfService, useValue: { download } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(PayrollCutoff);
    page = fixture.nativeElement;
    await fixture.whenStable();
  });

  function button(label: string): HTMLButtonElement {
    return Array.from(page.querySelectorAll('button')).find(item => item.textContent?.trim() === label)!;
  }

  function choose(label: string, value: string): void {
    const select = page.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    select.value = value;
    select.dispatchEvent(new Event('change'));
  }

  it('restores all rows and all three visible placeholders when resetting filters', async () => {
    const labels = Array.from(page.querySelectorAll('.wrapper.right button'), item => item.textContent?.trim());
    expect(labels.slice(0, 2)).toEqual(['Preview', 'Reset Filters']);
    expect(fixture.componentInstance.summary.employeeCount).toBe(payrollCutoffEmployees.length);
    choose('Name', 'Tabernilla, Ryan');
    choose('Detachment', 'SM Megamall');
    choose('Status', '1');
    button('Preview').click();
    await fixture.whenStable();
    expect(fixture.componentInstance.summary.employeeCount).toBe(1);

    button('Reset Filters').click();
    await fixture.whenStable();
    const filters = Array.from(page.querySelectorAll<HTMLSelectElement>('.cutoff-filter select'));
    expect(filters.map(select => select.selectedOptions[0]?.textContent?.trim())).toEqual([
      'Choose option', 'Choose option', 'Choose option',
    ]);
    expect(fixture.componentInstance.summary.employeeCount).toBe(payrollCutoffEmployees.length);
  });

  it('exports only the checked finalized employees in separate PDFs', async () => {
    expect(button('Download Selected').disabled).toBe(true);
    const checkboxes = page.querySelectorAll<HTMLInputElement>('tbody input[type="checkbox"]');
    checkboxes[0].click();
    checkboxes[1].click();
    await fixture.whenStable();

    button('Download Selected').click();
    await fixture.whenStable();
    expect(download.mock.calls.map(([, filename]) => filename)).toEqual([
      'Demo_Payslip_1_Santos_Alex_2026-09-01_to_2026-09-15.pdf',
      'Demo_Payslip_2_Reyes_Jamie_2026-09-01_to_2026-09-15.pdf',
    ]);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain('Santos, Alex');
    expect(pages[1]).toContain('Reyes, Jamie');
  });

  it('shows the reason and next action for employees filtered to Needs Attention', async () => {
    choose('Status', '3');
    button('Preview').click();
    await fixture.whenStable();
    const panel = page.querySelector<HTMLDetailsElement>('.attention-panel')!;
    expect(panel.open).toBe(false);
    expect(panel.querySelector('summary')?.textContent).toContain('3 employees');
    panel.querySelector('summary')!.click();
    expect(panel.open).toBe(true);
    const issues = page.querySelectorAll<HTMLDetailsElement>('.attention-details');
    expect(issues).toHaveLength(3);
    const duplicate = [...issues].find(issue => issue.querySelector('summary')?.textContent?.includes('Duplicate attendance name'));
    expect(duplicate?.textContent).toContain('rows 12 and 18');
    expect(duplicate?.textContent).toContain('Compare both source rows');
    expect([...issues].some(issue => issue.textContent?.includes('update the Summary'))).toBe(true);
    expect([...issues].some(issue => issue.textContent?.includes('Negative net pay'))).toBe(true);
  });

  it('includes the employee ID, name, and cutoff dates in a single payslip filename', async () => {
    page.querySelector<HTMLInputElement>('tbody input[type="checkbox"]')!.click();
    await fixture.whenStable();
    button('Download Selected').click();
    await fixture.whenStable();
    expect(download.mock.calls[0][1]).toBe('Demo_Payslip_1_Santos_Alex_2026-09-01_to_2026-09-15.pdf');
    expect(pages).toHaveLength(1);
    expect(pages[0]).toContain('Santos, Alex');
  });

  it('keeps the original pencil action and opens the selected demo employee', async () => {
    const component = fixture.componentInstance;
    const rowActions = page.querySelector('tbody tr .actions-td')!;
    const icons = rowActions.querySelectorAll('img');
    expect(icons).toHaveLength(1);
    icons[0].click();
    await fixture.whenStable();
    expect(component.isEditModalVisible).toBe(true);
    expect(component.employeeEdit.employeeNo).toBe(component.tableRowsId[0]);
  });

  it('updates only the employee selected with the payroll pencil and reloads the cutoff', async () => {
    let regularHours = 16;
    let btrHours = 1;
    const backend = vi.fn(async (path: string, options?: RequestInit) => {
      if (path === '/api/auth/csrf/') return Response.json({ csrfToken: 'test-token' });
      if (path === '/api/attendance/3/employee-hours/') {
        expect(options?.method).toBe('PATCH');
        expect(options?.body).toBe(JSON.stringify({
          employeeNo: '002', employeeName: 'Example, Second', hours: { regularHours: { before: 16, after: 18 }, btrHours: { before: 1, after: 2 } },
        }));
        regularHours = 18;
        btrHours = 2;
        return Response.json({ updated: true });
      }
      if (path.includes('/workbooks/')) return Response.json({ workbooks: [] });
      return Response.json({
        period: 'November 16–30, 2026', detachment: 'Main Office',
        employees: [
          { employeeName: 'Example, First', employeeNo: '001', regularHours: 8 },
          { employeeName: 'Example, Second', employeeNo: '002', regularHours, btrHours },
        ],
      });
    });
    vi.stubGlobal('fetch', backend);
    try {
      const component = fixture.componentInstance;
      await component.loadCutoff('3');
      fixture.detectChanges();
      page.querySelectorAll<HTMLImageElement>('tbody .actions-td img')[1].click();
      await fixture.whenStable();

      expect(component.employeeEdit.employeeNo).toBe('002');
      const input = page.querySelector<HTMLInputElement>('edit-payroll [formcontrolname="regularHours"] input')!;
      expect(input.value).toBe('16');
      input.value = '18';
      input.dispatchEvent(new Event('input'));
      const breaktimeField = [...page.querySelectorAll('edit-payroll app-textbox')]
        .find(field => field.textContent?.trim() === 'Breaktime Hours');
      const breaktime = breaktimeField?.querySelector('input')!;
      expect(breaktime.value).toBe('1');
      breaktime.value = '2';
      breaktime.dispatchEvent(new Event('input'));
      button('Update').click();
      await fixture.whenStable();

      expect(component.isEditModalVisible).toBe(false);
      expect(component.rowUpdateMessage).toBe('Attendance hours updated.');
      expect(component.tableRows.map(row => row.regularHours)).toEqual([8, 18]);
      expect(component.tableRows[1].btrHours).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('saves an approved SSS amount inside the calculated employee pencil modal', async () => {
    let netPay: string | null = null;
    const backend = vi.fn(async (path: string, options?: RequestInit) => {
      if (path === '/api/auth/csrf/') return Response.json({ csrfToken: 'test-token' });
      if (path === '/api/payroll/drafts/4/?registerRow=57') {
        return Response.json({ employees: [{
          registerRow: 57, issues: [{ code: 'staff_sss_unavailable' }],
          overrideChoices: [{ group: 'deductions', key: 'SSS contribution', label: 'SSS contribution', amount: null }],
        }] });
      }
      if (path === '/api/payroll/drafts/4/amount-overrides/') {
        expect(JSON.parse(String(options?.body))).toEqual({
          registerRow: 57, revision: 0, group: 'deductions', key: 'SSS contribution',
          amount: '50.00', note: 'Approved by payroll.',
        });
        netPay = '450.00';
        return Response.json({ employee: { registerRow: 57, netPay } });
      }
      if (path.includes('/workbooks/')) return Response.json({ workbooks: [] });
      return Response.json({
        period: 'November 16–30, 2026', detachment: 'Main Office',
        calculatedPayroll: { draftId: 4, payrollLayout: 'staff', employeesWithUnavailableNetPay: netPay ? 0 : 1 },
        employees: [{
          employeeName: 'Example Employee', employeeNo: '001', regularHours: 8,
          calculatedPay: { grossPay: '500.00', totalDeductions: netPay ? '50.00' : null, netPay, draftRegisterRows: [57] },
        }],
      });
    });
    vi.stubGlobal('fetch', backend);
    try {
      const component = fixture.componentInstance;
      await component.loadCutoff('3');
      fixture.detectChanges();
      page.querySelector<HTMLImageElement>('tbody .actions-td img')!.click();
      await fixture.whenStable();
      const modal = page.querySelector('edit-payroll')!;
      expect(modal.textContent).toContain('Corrections');
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(modal.querySelector('input[inputmode="decimal"]'), modal.textContent ?? '').toBeTruthy();
      });
      button('Expenses').click();
      fixture.detectChanges();
      const expenses = modal.querySelector('.payroll-field-grid')!;
      expect(expenses.querySelector('input[aria-label="SSS Employee Share"]')?.getAttribute('aria-label')).toBe('SSS Employee Share');
      modal.querySelector<HTMLButtonElement>('button[aria-label="Edit SSS Employee Share"]')!.click();
      fixture.detectChanges();
      const amount = modal.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
      const note = modal.querySelector<HTMLTextAreaElement>('textarea')!;
      amount.value = '50.00';
      amount.dispatchEvent(new Event('input'));
      note.value = 'Approved by payroll.';
      note.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      button('Apply override').click();
      await fixture.whenStable();

      expect(component.isEditModalVisible).toBe(false);
      expect(component.tableRows[0].netPay).toBe(450);
      expect(component.rowUpdateMessage).toContain('Override saved');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows named expense, allowance and adjustment amounts with the filtered expense total', async () => {
    const employee = { employeeName: 'Example, Employee', employeeNo: '001', regularHours: 8 };
    const matched = [
      { employeeId: '001', employeeName: employee.employeeName, category: 'Expense', label: 'CASH BOND', amount: '150.50' },
      { employeeId: '001', employeeName: employee.employeeName, category: 'Expense', label: 'SSS TRAINING', amount: '25.00' },
      { employeeId: '001', employeeName: employee.employeeName, category: 'Allowance', label: 'MEAL ALLOWANCE', amount: '75.00' },
      { employeeId: '001', employeeName: employee.employeeName, category: 'Adjustment', label: 'CASH BOND', amount: '-10.00' },
    ];
    vi.stubGlobal('fetch', vi.fn(async (path: string) => path.includes('/workbooks/')
      ? Response.json({ workbooks: [{ matched }] })
      : Response.json({ employees: [employee], period: 'November 16–30', detachment: 'Main Office' })));
    try {
      const component = fixture.componentInstance;
      await component.loadCutoff('3');
      expect(component.tableColumns).toContain('Cash Bond (Expense)');
      expect(component.tableColumns).toContain('Cash Bond (Adjustment)');
      expect(component.tableColumns).toContain('Meal Allowance');
      expect(component.tableColumns).toContain('SSS Training');
      expect(component.tableColumns).not.toContain('Uploaded expenses');
      expect(component.tableColumns).not.toContain('Uploaded allowances');
      expect(component.tableColumns).not.toContain('Uploaded adjustments');
      expect(component.tableRows[0]['expense:CASH BOND']).toBe(150.50);
      expect(component.tableRows[0]['expense:SSS TRAINING']).toBe(25);
      expect(component.tableRows[0]['allowance:MEAL ALLOWANCE']).toBe(75);
      expect(component.tableRows[0]['adjustment:CASH BOND']).toBe(-10);
      expect(component.tableRows[0].totalDeductions).toBe(175.50);
      expect(component.tableRows[0].remarks).toBe('Expenses uploaded · Allowances uploaded · Payroll adjustments uploaded');
      expect(component.summary.deductionsTotal).toBe('₱175.50');
      fixture.detectChanges();
      page.querySelector<HTMLImageElement>('tbody .actions-td img')!.click();
      await fixture.whenStable();

      for (const [tab, labels] of [
        ['Expenses', ['Cash Bond', '₱150.50', 'SSS Training', '₱25.00']],
        ['Allowances', ['Meal Allowance', '₱75.00']],
        ['Adjustments', ['Cash Bond', '₱10.00']],
      ] as const) {
        button(tab).click();
        await fixture.whenStable();
        const details = page.querySelector('edit-payroll .payroll-detail-section')!;
        const fields = [...details.querySelectorAll('input')];
        for (const label of labels) {
          expect(fields.some(field => field.value.includes(label) || field.getAttribute('aria-label') === label)).toBe(true);
        }
      }

    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows a unified period across detachments and keeps deductions with their attendance rows', async () => {
    const period = 'November 16–30, 2026';
    const cutoffs = [
      { cutoffId: 2, detachment: 'North', period, payrollWorkbooks: [] },
      { cutoffId: 3, detachment: 'South', period: 'NOVEMBER 16-30 2026', payrollWorkbooks: [] },
      { cutoffId: 4, detachment: 'West', period: 'November 1–15, 2026', payrollWorkbooks: [] },
    ];
    const employee = { employeeNo: '001', employeeName: 'Example, Employee', regularHours: 8 };
    const fetchMock = vi.fn(async (path: string) => {
      if (path === '/api/attendance/') return Response.json(cutoffs);
      if (path.startsWith('/api/payroll/drafts/')) return Response.json([]);
      if (path.includes('/workbooks/')) {
        const amount = path.includes('/2/') ? '20.00' : '30.00';
        return Response.json({ workbooks: [{ matched: [{
          employeeId: employee.employeeNo, employeeName: employee.employeeName, category: 'Expense',
          label: 'Cash Bond', amount,
        }] }] });
      }
      const source = path.endsWith('/2/') ? cutoffs[0] : cutoffs[1];
      return Response.json({ ...source, employees: [employee] });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const component = fixture.componentInstance;
      component.periodKey = '20261116-20261130';
      await component.loadCutoff();

      expect(component.tableRows.map(row => row.detachment)).toEqual(['North', 'South']);
      expect(component.tableRows.map(row => row['expense:CASH BOND'])).toEqual([20, 30]);
      expect(component.summary.deductionsTotal).toBe('₱50.00');
      expect(component.uploadCutoffs.map(cutoff => cutoff.cutoffId)).toEqual([2, 3]);
      expect(component.savedCutoffId).toBeNull();
      expect(fetchMock).not.toHaveBeenCalledWith('/api/attendance/4/');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('puts subtotal coverage inside the cards and uses the selected cutoff instead of the register header', async () => {
    const period = 'November 16–30, 2026';
    vi.stubGlobal('fetch', vi.fn(async (path: string) => path.includes('/workbooks/')
      ? Response.json({ workbooks: [] })
      : Response.json({
          period, detachment: 'Main Office',
          calculatedPayroll: {
            draftId: 4, payrollLayout: 'staff', period: 'PAY PERIOD: NOV. 13-26, 2026', dtrPeriod: period, isFinalized: false,
            unmatchedRegisterRows: 0, employeesWithUnavailableNetPay: 1,
          },
          employees: [{
            employeeName: 'Example, Employee', employeeNo: '001', regularHours: 8,
            calculatedPay: {
              grossPay: '500', knownDeductions: '50', totalDeductions: null, netPay: null,
              withholdingTax: '30', philhealth: '10', pagibig: '5', unavailableSssRegisterRows: [57], staffRegister: {
                regularDays: '1',
                earnings: { 'Basic pay': '500', 'Other earnings (AB)': '12', 'Other earnings (AC)': '15' },
                deductions: { 'Cash bond': '20' },
              },
            },
          }],
        })));
    try {
      await fixture.componentInstance.loadCutoff('3');
      fixture.detectChanges();

      const component = fixture.componentInstance;
      expect(component.tableColumns).toContain('Withholding Tax');
      expect(component.tableColumns).toContain('Basic Pay');
      expect(component.tableColumns).toContain('Other Earnings 2');
      expect(component.tableColumns).toContain('Other Earnings 3');
      expect(component.tableColumns.filter(column => column === 'Cash Bond')).toHaveLength(1);
      expect(component.tableColumns.join(' ')).not.toMatch(/\(AB\)|\(Register\)/);
      expect(component.tableRows[0]['register:earnings:Other earnings (AB)']).toBe(12);
      expect(component.tableRows[0].withholdingTax).toBe(30);
      expect(component.summary.withholdingTaxTotal).toBe('₱30.00');
      expect(component.summary.contributionsTotal).toBe('₱15.00');
      expect(component.summary.contributionsNote).toContain('Complete for 0 of 1 payroll rows');
      expect(component.summary.needsAttentionCount).toBe(1);
      expect(component.summary.payrollReadyCount).toBe(0);
      expect(component.tableRows[0].status).toBe(3);
      page.querySelector<HTMLInputElement>('tbody input[type="checkbox"]')!.click();
      await fixture.whenStable();
      expect(page.textContent).not.toContain('Set payroll status');
      expect(button('Finalize Payroll').disabled).toBe(true);
      expect(component.visibleAttentionIssues[0].reason).toBe('SSS deduction unavailable');
      expect(page.querySelector('.attention-content')?.textContent).toContain('register row 57');
      expect(page.querySelector('.attention-steps')?.textContent).toContain('AH57');
      expect(button('Enter approved SSS share')).toBeDefined();
      button('Upload corrected inputs and recalculate').click();
      fixture.detectChanges();
      expect(page.textContent).toContain('Approved staff inputs');
      button('Cancel').click();
      fixture.detectChanges();
      button('Start corrected draft').click();
      fixture.detectChanges();
      expect(fixture.componentInstance.correctionCutoffId).toBe('3');
      const staffOption = [...page.querySelectorAll<HTMLLabelElement>('.staff-option')]
        .find(label => label.textContent?.trim() === 'Staff payroll');
      expect(staffOption?.querySelector('input')?.checked).toBe(true);
      expect(button('Calculate draft')).toBeDefined();
      expect(component.tableRows[0]['register:deductions:Cash bond']).toBe(20);
      expect(page.querySelector('.statistics-container app-card .card-note')?.textContent).toContain('Partial total');
      const table = page.querySelector('app-table')!;
      const reviewSection = page.querySelector('.payroll-review')!;
      expect(table.compareDocumentPosition(reviewSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const action = reviewSection.querySelector<HTMLAnchorElement>('.review-actions a');
      expect(action?.textContent).toContain('Review calculated payroll draft');
      expect(action?.getAttribute('href')).toBe('/payroll/drafts/4');
      const review = page.querySelector<HTMLDetailsElement>('.payroll-review details')!;
      expect(review.open).toBe(false);
      expect(review.querySelector('summary')?.textContent).toContain('Review required');
      review.open = true;
      expect(review.textContent).toContain('November 16–30, 2026');
      expect(review.textContent).not.toContain('November 13–26, 2026');
      expect(review.textContent).not.toContain('staff DTR dates differ');
      expect(review.textContent).toContain('Net pay is incomplete for 1 employee');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('requires confirmation before finalizing an eligible live run', async () => {
    const period = 'November 16–30, 2026';
    let finalized = false;
    const fetchMock = vi.fn(async (path: string) => {
      if (path === '/api/auth/csrf/') return Response.json({ csrfToken: 'test-token' });
      if (path === '/api/payroll/drafts/4/finalize/') {
        finalized = true;
        return Response.json({ draftId: 4, employeeCount: 1 });
      }
      if (path.includes('/workbooks/')) return Response.json({ workbooks: [] });
      return Response.json({
        period, detachment: 'Main Office',
        employees: [{ employeeName: 'Example, Employee', employeeNo: '001', regularHours: 8 }],
        calculatedPayroll: {
          draftId: 4, period, isFinalized: finalized, hasPayrollPeriodDates: true,
          unmatchedRegisterRows: 0, employeesWithUnavailableNetPay: 0,
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await fixture.componentInstance.loadCutoff('3');
      fixture.detectChanges();
      const finalize = button('Finalize Payroll');
      expect(finalize.disabled).toBe(false);
      finalize.click();
      fixture.detectChanges();
      expect(finalized).toBe(false);
      button('Confirm finalization').click();
      await fixture.whenStable();
      expect(fetchMock).toHaveBeenCalledWith('/api/payroll/drafts/4/finalize/', expect.objectContaining({ method: 'POST' }));
      expect(button('Finalize Payroll').disabled).toBe(true);
      expect(page.querySelector('dialog [role=status]')?.textContent).toContain('1 employee finalized in run #4.');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('exports a live payslip only for a selected employee with finalized amounts', async () => {
    const period = 'November 16–30, 2026';
    vi.stubGlobal('fetch', vi.fn(async (path: string) => path.includes('/workbooks/')
      ? Response.json({ workbooks: [] })
      : Response.json({
          period, detachment: 'Main Office',
          employees: [{
            employeeName: 'Example, Employee', employeeNo: '001', regularHours: 8,
            calculatedPay: { grossPay: '5000', totalDeductions: '100', netPay: '4900', finalizedPayslip: {
              employeeId: '001', employeeName: 'Example, Employee', detachment: 'Main Office',
              periodStart: '2026-11-16', periodEnd: '2026-11-30', payDate: '',
              earnings: [{ label: 'Basic pay', amount: '5000.00' }],
              deductions: [{ label: 'Withholding tax', amount: '100.00' }],
            } },
          }, {
            employeeName: 'Second, Example', employeeNo: '002', regularHours: 8,
            calculatedPay: { grossPay: '5000', totalDeductions: '100', netPay: '4900' },
          }],
        })));
    try {
      const component = fixture.componentInstance;
      await component.loadCutoff('3');
      fixture.detectChanges();
      const checkboxes = page.querySelectorAll<HTMLInputElement>('tbody input[type="checkbox"]');
      checkboxes[0].click();
      checkboxes[1].click();
      await fixture.whenStable();
      expect(button('Download Selected').disabled).toBe(true);

      checkboxes[1].click();
      await fixture.whenStable();
      expect(component.selectedRows).toEqual([component.tableRowsId[0]]);
      expect(button('Download Selected').disabled).toBe(false);
      await component.onDownload();

      expect(download.mock.calls[0][1]).toBe('Payslip_001_Example_Employee_2026-11-16_to_2026-11-30.pdf');
      expect(pages[0]).toContain('Withholding tax');
      expect(pages[0]).toContain('4,900.00');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('finalizes and undoes only the selected employees in a live cutoff', async () => {
    const period = 'November 16–30, 2026';
    let postingId: number | undefined;
    let failFirstAttempt = true;
    const requests: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
      if (path === '/api/auth/csrf/') return Response.json({ csrfToken: 'test-token' });
      if (path === '/api/payroll/employee-postings/') {
        const body = JSON.parse(String(init?.body));
        requests.push(body);
        if (failFirstAttempt) {
          failFirstAttempt = false;
          return Response.json({ detail: 'The loan balance changed.' }, { status: 409 });
        }
        postingId = body.action === 'finalize' ? 75 : undefined;
        return Response.json({ employees: [{ postingId: 75 }] });
      }
      if (path.includes('/workbooks/')) return Response.json({ workbooks: [] });
      return Response.json({
        period, detachment: 'Main Office',
        calculatedPayroll: { draftId: 4, period, isFinalized: false, employeesWithUnavailableNetPay: 1 },
        employees: [{
          employeeName: 'Example, Employee', employeeNo: '001', regularHours: 8,
          payrollStatus: postingId ? 'ready' : 'for_approval',
          calculatedPay: { grossPay: '500', totalDeductions: '50', netPay: '450',
            employeePosting: { draftId: 4, employeeId: '001', postingId },
          },
        }, {
          employeeName: 'Blocked, Employee', employeeNo: '002', regularHours: 8,
          calculatedPay: { grossPay: '500', totalDeductions: null, netPay: null,
            employeePosting: { draftId: 4, employeeId: '002', blocker: 'Complete net pay.' },
          },
        }],
      });
    }));
    try {
      const component = fixture.componentInstance;
      const selectFirstEmployee = () => page.querySelector<HTMLInputElement>('tbody input[type="checkbox"]')!.click();
      await component.loadCutoff('3');
      fixture.detectChanges();
      selectFirstEmployee();
      await fixture.whenStable();
      button('Finalize Payroll').click();
      await fixture.whenStable();
      expect(requests).toHaveLength(0);
      expect(page.querySelector('dialog[open]')).not.toBeNull();
      button('Confirm finalization').click();
      await fixture.whenStable();
      expect(page.querySelector('dialog [role=alert]')?.textContent).toContain('The loan balance changed.');
      button('Retry').click();
      await fixture.whenStable();
      expect(requests[1]).toEqual({ action: 'finalize', employees: [{ draftId: 4, employeeId: '001' }] });
      expect(page.querySelector('dialog [role=status]')?.textContent).toContain('Payroll finalized for 1 employee.');
      button('Close').click();
      await fixture.whenStable();
      expect(page.querySelector('dialog')).toBeNull();

      selectFirstEmployee();
      await fixture.whenStable();
      button('Unfinalize Payroll').click();
      await fixture.whenStable();
      button('Confirm undo').click();
      await fixture.whenStable();
      expect(requests[2]).toEqual({ action: 'reverse', employees: [{ draftId: 4, employeeId: '001', postingId: 75 }] });
      expect(page.querySelector('dialog [role=status]')?.textContent).toContain('Payroll reversed for 1 employee.');
    } finally {
      vi.unstubAllGlobals();
    }
  });

});
