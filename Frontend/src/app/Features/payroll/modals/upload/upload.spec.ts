import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { UploadModal } from './upload';
import { PayrollDraftForm } from './payroll-draft-form/payroll-draft-form';

describe('UploadModal', () => {
  it('validates expense and attendance adjustment files together before previewing them', async () => {
    await TestBed.configureTestingModule({
      imports: [UploadModal],
      providers: [provideRouter([])],
    }).compileComponents();

    const fixture = TestBed.createComponent(UploadModal);
    fixture.componentRef.setInput('allowPayrollDraft', true);
    fixture.detectChanges();
    const modal = fixture.componentInstance;

    modal.uploadFileArray.at(0).patchValue({
      fileType: 'attendance_adjustment',
      fileContent: {
        file: new File([], 'adjustment.xlsx'),
        preview: {
          agency: null, branch: 'Example', address: null, period: 'November 1–15',
          totalEmployees: 1, employees: [], errors: [], validationError: '',
        },
      },
    });
    modal.addUploadFileGroup();
    modal.uploadFileArray.at(1).patchValue({
      fileType: 'expenses',
      payrollWorkbook: {
        file: new File([], 'deductions.xlsx'),
        documentType: 'expenses',
        preview: { layout: 'staff', worksheets: [{ name: 'Training', category: 'Expense', itemCount: 1 }] },
      },
    });

    modal.validateInput();
    expect(modal.uploadValidationList.map(result => result.isAccepted)).toEqual([true, true]);
    expect(modal.submitError).toBe('');

    await modal.submitForm();
    expect(modal.uploadPreview?.attendance[0].documentType).toBe('attendance_adjustment');
    expect(modal.uploadPreview?.payrollWorkbooks.length).toBe(1);
    expect(modal.uploadValidationList.map(result => result.isAccepted)).toEqual([true, true]);
  });

  it('previews validated payroll workbooks before opening the calculation form', async () => {
    await TestBed.configureTestingModule({
      imports: [UploadModal],
      providers: [provideRouter([])],
    }).compileComponents();

    const fixture = TestBed.createComponent(UploadModal);
    fixture.componentRef.setInput('allowPayrollDraft', true);
    fixture.detectChanges();
    const modal = fixture.componentInstance;
    const file = new File([], 'deductions.xlsx');
    modal.uploadFileArray.at(0).patchValue({
      fileType: 'expenses',
      payrollWorkbook: {
        file, documentType: 'expenses',
        preview: { layout: 'staff', worksheets: [{ name: 'Training', category: 'Expense', itemCount: 1 }] },
      },
    });

    await modal.submitForm();
    expect(modal.uploadPreview?.payrollWorkbooks[0].file).toBe(file);
    expect(modal.uploadingPayrollDraft).toBe(false);

    modal.calculatePreviewPayroll();
    expect(modal.uploadPreview).toBeNull();
    expect(modal.uploadingPayrollDraft).toBe(true);
    expect(modal.selectedExpenseWorkbook).toBe(file);
  });

  it('shows the saved deductions in the shared picker and lists only missing required files', () => {
    TestBed.configureTestingModule({ imports: [PayrollDraftForm] });
    const fixture = TestBed.createComponent(PayrollDraftForm);
    fixture.componentRef.setInput('staffPayroll', false);
    fixture.componentRef.setInput('cutoffId', '3');
    fixture.componentRef.setInput('cutoffs', [{
      cutoffId: 3, period: 'November 16–30', detachment: 'Main Office',
      payrollWorkbooks: [{ documentType: 'expenses', filename: 'saved-deductions.xlsx', layout: 'smco', worksheets: [] }],
    }]);
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.textContent).toContain('saved-deductions.xlsx');
    expect(element.querySelector('details')?.open).toBe(false);

    element.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(element.querySelector('[role="alert"]')?.textContent).toContain('Payroll register');
    expect(element.querySelector('[role="alert"]')?.textContent).not.toContain('Deductions workbook');
  });
  it('offers approved inputs instead of workbook fields when calculating staff from saved attendance', () => {
    TestBed.configureTestingModule({ imports: [PayrollDraftForm] });
    const fixture = TestBed.createComponent(PayrollDraftForm);
    fixture.componentRef.setInput('staffPayroll', false);
    fixture.componentRef.setInput('cutoffId', '3');
    fixture.componentRef.setInput('cutoffs', [{
      cutoffId: 3, period: 'November 16–30', detachment: 'Main Office', payrollWorkbooks: [],
    }]);
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    element.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    fixture.detectChanges();

    expect(element.querySelector('select')?.value).toBe('3');
    expect(element.textContent).toContain('Approved staff inputs');
    expect(element.textContent).not.toContain('Payroll register');
    expect(element.querySelector('a[download]')?.getAttribute('href')).toBe('/staff-payroll-inputs.example.json');
  });

});
