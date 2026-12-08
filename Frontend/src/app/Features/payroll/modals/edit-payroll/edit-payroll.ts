import { DraftAmountOverride, type DraftEmployeeRow, type DraftOverrideChoice } from '../../payroll-records/draft-amount-override';
import { DecimalPipe, CurrencyPipe, DatePipe } from '@angular/common';
import { Component, Input, Output, EventEmitter, computed, inject, OnInit, signal, DestroyRef  } from '@angular/core';
import { PayrollRowDetails, type PayrollDetailSection } from './../../payroll-cutoff/payroll-cutoff.models';
import {FormControl, ReactiveFormsModule, Validators, FormArray, FormGroup, FormBuilder, AbstractControl, ValidationErrors} from '@angular/forms'
import {tabNames} from './edit-payroll-constants'

//Components Import


//Components Import

import {TextboxComponent} from  './../../../../Components/textbox/textbox';
import { TableTabComponent } from './../../../../Components/table-tab/table-tab';
import {ButtonComponent} from './../../../../Components/button/button';


const additionalHours = [
  { key: 'btrHours', label: 'Breaktime Hours' },
  { key: 'legalHolidayHours', label: 'Legal Holiday Hours' },
  { key: 'specialHolidayHours', label: 'Special Holiday Hours' },
] as const;

const hourControls = [
  ['regularHours', 'regularHours'],
  ['oTHours', 'overtimeHours'],
  ['lHOTHours', 'legalHolidayOtHours'],
  ['sHOTHours', 'specialHolidayOtHours'],
  ['nDHours', 'nightDifferentialHours'],
  ['wDOHours', 'wdoHours'],
  ...additionalHours.map(({ key }) => [key, key] as const),
] as const;

export interface RowHoursResult { attendanceNeedsRecalculation: boolean }

export type RowHourChanges = Partial<Record<(typeof hourControls)[number][1],
  { before: number | null; after: number | null }>>;

@Component({
  imports: [DraftAmountOverride, DecimalPipe, CurrencyPipe, DatePipe, TextboxComponent, ReactiveFormsModule, TableTabComponent,ButtonComponent],
  selector: 'edit-payroll',
  styleUrl: './edit-payroll.scss',
  templateUrl: './edit-payroll.html',
})
export class EditPayroll implements OnInit {
  @Input() isOpen: boolean = false;
  @Input() readOnlyReason = '';
  @Input() draftId?: number;
  @Input() draftRegisterRows: readonly number[] = [];
  @Output() amountSaved = new EventEmitter<void>();
  readonly draftRows = signal<DraftEmployeeRow[]>([]);
  selectedOverride?: { registerRow: number; choice: DraftOverrideChoice };
  readonly loadingCorrections = signal(false);
  readonly correctionError = signal('');
  readonly correctionSaving = signal(false);
  private readonly correctionRequest = new AbortController();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.correctionRequest.abort());
  }
  @Input() saveHours?: (changes: RowHourChanges, note?: string) => Promise<RowHoursResult>;
  @Output() hoursSaved = new EventEmitter<RowHoursResult>();
  readonly hourNote = new FormControl('', { nonNullable: true, validators: Validators.maxLength(1000) });
  readonly saveError = signal('');
  @Input() employeePayroll!: PayrollRowDetails;
  @Output() isSubmit: EventEmitter<boolean> = new EventEmitter<boolean>();

  editPayrollFormGroup!: FormGroup;
  private fb = inject(FormBuilder);
  @Input() details?: Record<string, PayrollDetailSection[]>;
  readonly additionalHours = additionalHours;
  tabNames = tabNames.map(tab => ({ ...tab }));
  activeTab: string = 'Income';
  readonly saving = signal(false);

  ngOnInit(): void {
    if (this.details) {
      this.tabNames.push({ name: 'Allowances', isActive: false }, { name: 'Adjustments', isActive: false });
    }
    if (this.draftId && this.draftRegisterRows.length) {
      this.tabNames.push({ name: 'Corrections', isActive: true });
      this.tabNames[0].isActive = false;
      this.activeTab = 'Corrections';
      void this.loadCorrections();
    }
    this.initializeEditPayrollForm(this.employeePayroll);
    if (this.readOnlyReason && !this.saveHours) this.editPayrollFormGroup.disable();
  }

  hasMissingSss(row: DraftEmployeeRow): boolean {
    return row.issues.some(issue => issue.code === 'staff_sss_unavailable');
  }

  private readonly overrideIndex = computed(() => {
    const index = new Map<string, NonNullable<EditPayroll['selectedOverride']> | null>();
    for (const row of this.draftRows()) {
      for (const choice of row.overrideChoices ?? []) {
        const label = this.normalizeLabel(choice.label);
        for (const key of [`${choice.group}:${label}`, `:${label}`]) {
          index.set(key, index.has(key) ? null : { registerRow: row.registerRow, choice });
        }
      }
    }
    return index;
  });

  private normalizeLabel(label: string): string {
    return label.toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  findOverride(line: NonNullable<PayrollDetailSection['fields'][number]['editLine']>) {
    const key = `${line.group ?? ''}:${this.normalizeLabel(line.label)}`;
    const match = this.overrideIndex().get(key);
    if (match !== undefined) return match;
    const row = this.draftRows()[0];
    if (!line.allowNew || !row) return undefined;
    return {
      registerRow: row.registerRow,
      choice: { group: line.group ?? 'earnings', key: line.label, label: line.label, amount: null, addLine: true } satisfies DraftOverrideChoice,
    };
  }

  editAmount(selection: NonNullable<EditPayroll['selectedOverride']>): void {
    this.selectedOverride = selection;
    this.activeTab = 'Corrections';
    for (const tab of this.tabNames) tab.isActive = tab.name === this.activeTab;
  }

  async loadCorrections(): Promise<void> {
    if (!this.draftId || this.loadingCorrections()) return;
    this.loadingCorrections.set(true);
    this.correctionError.set('');
    const params = new URLSearchParams();
    for (const row of this.draftRegisterRows) params.append('registerRow', String(row));
    try {
      const response = await fetch(`/api/payroll/drafts/${this.draftId}/?${params}`, { signal: this.correctionRequest.signal });
      if (!response.ok) throw new Error('Could not load editable payroll amounts. Try again.');
      const draft: { employees: DraftEmployeeRow[]; isFinalized: boolean } = await response.json();
      this.draftRows.set(draft.isFinalized ? [] : draft.employees);
    } catch (error) {
      if (!this.correctionRequest.signal.aborted) {
        this.correctionError.set(error instanceof Error ? error.message : 'Could not load editable payroll amounts.');
      }
    } finally {
      this.loadingCorrections.set(false);
    }
  }


  closeUploadModal(){
    if (this.saving() || this.correctionSaving()) return;
    this.isOpen = false;
    this.isSubmit.emit(false);
  }
  initializeEditPayrollForm(employee: PayrollRowDetails): void {
    this.editPayrollFormGroup = this.fb.group({

      // EMPLOYEE DETAILS
      employeeNo: [
        { value: employee.employeeNo, disabled: true }
      ],
      employeeName: [
        { value: employee.employeeName, disabled: true }
      ],
      detachment: [
        { value: employee.detachment, disabled: true }
      ],
    
      // INCOME SOURCE
      incomeSource: this.fb.group({
        ...Object.fromEntries(this.additionalHours.map(({ key }) =>
          [key, [employee.incomeSource[key] ?? null, this.numberOnlyValidator]],
        )),
    
        // HOURS
        regularHours: [
          employee.incomeSource.regularHours,
          [this.numberOnlyValidator]
        ],
        oTHours: [
          employee.incomeSource.oTHours ?? null,
          [this.numberOnlyValidator]
        ],
        lHOTHours: [
          employee.incomeSource.lHOTHours ?? null,
          [this.numberOnlyValidator]
        ],
        sHOTHours: [
          employee.incomeSource.sHOTHours ?? null,
          [this.numberOnlyValidator]
        ],
        nDHours: [
          employee.incomeSource.nDHours ?? null,
          [this.numberOnlyValidator]
        ],
        wDOHours:[
          employee.incomeSource.wDOHours ?? null,
          [this.numberOnlyValidator]
        ],
    
        // PAY - DISABLED
        regularPay: [
          {
            value: employee.incomeSource.regularPay,
            disabled: true
          },
          [this.numberOnlyValidator]
        ],
        oTPay: [
          {
            value: employee.incomeSource.oTPay ?? null,
            disabled: true
          },
          [this.numberOnlyValidator]
        ],
        lHOTPay: [
          {
            value: employee.incomeSource.lHOTPay ?? null,
            disabled: true
          },
          [this.numberOnlyValidator]
        ],
        sHOTPay: [
          {
            value: employee.incomeSource.sHOTPay ?? null,
            disabled: true
          },
          [this.numberOnlyValidator]
        ],
        
        nDPay: [
          {
            value: employee.incomeSource.nDPay ?? null,
            disabled: true
          },
          [this.numberOnlyValidator]
        ],
        wDOPay: [
          {
            value: employee.incomeSource.wDOPay ?? null,
            disabled: true
          },
          [this.numberOnlyValidator]
        ],
    
        // OTHER INCOME
        allowance: [
          employee.incomeSource.allowance ?? null,
          [this.numberOnlyValidator]
        ],
        uniformAllowance: [
          employee.incomeSource.uniformAllowance ?? null,
          [this.numberOnlyValidator]
        ],
        sSSLoanRefund: [
          employee.incomeSource.sSSLoanRefund ?? null,
          [this.numberOnlyValidator]
        ],
        cBRefund: [
          employee.incomeSource.cBRefund ?? null,
          [this.numberOnlyValidator]
        ],
        sSSContRefund: [
          employee.incomeSource.sSSContRefund ?? null,
          [this.numberOnlyValidator]
        ]
      }),
    
      // DEDUCTION SOURCE
      deductionSource: this.fb.group({
    
        // GOVERNMENT CONTRIBUTIONS
        sSSEyee: [
          employee.deductionSource.sSSEyee ?? null,
          [this.numberOnlyValidator]
        ],
        sSSEyer: [
          employee.deductionSource.sSSEyer ?? null,
          [this.numberOnlyValidator]
        ],
        philHealthEyee: [
          employee.deductionSource.philHealthEyee ?? null,
          [this.numberOnlyValidator]
        ],
        philHealthEyer: [
          employee.deductionSource.philHealthEyer ?? null,
          [this.numberOnlyValidator]
        ],
        pagibigContribution: [
          employee.deductionSource.pagibigContribution ?? null,
          [this.numberOnlyValidator]
        ],
        additionalPhicContribution: [
          employee.deductionSource.additionalPhicContribution ?? null,
          [this.numberOnlyValidator]
        ],
        additionalSSSContribution: [
          employee.deductionSource.additionalSSSContribution ?? null,
          [this.numberOnlyValidator]
        ],
    
        // LOANS
        sSSLoanSalary: [
          employee.deductionSource.sSSLoanSalary ?? null,
          [this.numberOnlyValidator]
        ],
        sSSLoanCalamity: [
          employee.deductionSource.sSSLoanCalamity ?? null,
          [this.numberOnlyValidator]
        ],
        sSSCondonation: [
          employee.deductionSource.sSSCondonation ?? null,
          [this.numberOnlyValidator]
        ],
    
        // INSURANCE
        benlifeInsurance: [
          employee.deductionSource.benlifeInsurance ?? null,
          [this.numberOnlyValidator]
        ],
        groupInsurance: [
          employee.deductionSource.groupInsurance ?? null,
          [this.numberOnlyValidator]
        ],
    
        // OTHER DEDUCTIONS
        cashBond: [
          employee.deductionSource.cashBond ?? null,
          [this.numberOnlyValidator]
        ],
        uniformParaphernalia: [
          employee.deductionSource.uniformParaphernalia ?? null,
          [this.numberOnlyValidator]
        ],
        paraphernalia: [
          employee.deductionSource.paraphernalia ?? null,
          [this.numberOnlyValidator]
        ],
        training: [
          employee.deductionSource.training ?? null,
          [this.numberOnlyValidator]
        ],
        familySupport: [
          employee.deductionSource.familySupport ?? null,
          [this.numberOnlyValidator]
        ],
        trainingSchool: [
          employee.deductionSource.trainingSchool ?? null,
          [this.numberOnlyValidator]
        ],
        license: [
          employee.deductionSource.license ?? null,
          [this.numberOnlyValidator]
        ],
        sogcc1creditcoop: [
          employee.deductionSource.sogcc1creditcoop ?? null,
          [this.numberOnlyValidator]
        ],
        sogcc2creditcoop: [
          employee.deductionSource.sogcc2creditcoop ?? null,
          [this.numberOnlyValidator]
        ]
      }),
    
      // PAYROLL TOTALS - DISABLED
      grossPay: [
        {
          value: employee.grossPay,
          disabled: true
        },
        [this.numberOnlyValidator]
      ],
      totalDeductions: [
        {
          value: employee.totalDeductions,
          disabled: true
        },
        [this.numberOnlyValidator]
      ],
      netPay: [
        {
          value: employee.netPay,
          disabled: true
        },
        [this.numberOnlyValidator]
      ],
    
      // PAYROLL INFORMATION
      payrollPeriod: [
        { value: employee.payrollPeriod, disabled: true }
      ],
      status: [
        { value: employee.status, disabled: true }
      ],
      actions: [
        { value: [...employee.actions], disabled: true }
      ],
      isFinalized: [
        { value: employee.isFinalized, disabled: true }
      ]
    });
  }

  async submitForm() {
    if (this.saving() || !this.saveHours || this.editPayrollFormGroup.invalid) return;
    const changes: RowHourChanges = {};
    for (const [control, field] of hourControls) {
      const value: unknown = this.editPayrollFormGroup.get(['incomeSource', control])?.value;
      const before = this.employeePayroll.incomeSource[control] ?? null;
      const after = value === '' || value == null ? null : Number(value);
      if (after !== null && (after < 0 || after > 100000)) {
        this.saveError.set('Enter hours between 0 and 100,000.');
        return;
      }
      if (before !== after) changes[field] = { before, after };
    }
    if (!Object.keys(changes).length) {
      this.saveError.set('Change at least one hours field before updating.');
      return;
    }

    this.saving.set(true);
    this.saveError.set('');
    try {
      const result = await this.saveHours(changes, this.hourNote.value.trim() || undefined);
      this.hoursSaved.emit(result);
    } catch (error) {
      this.saveError.set(error instanceof Error ? error.message : 'Could not update this employee.');
    } finally {
      this.saving.set(false);
    }
  }

  //Listenes
  activeTabOutputListener(message: string): void {
    this.activeTab = message;
  }

  closeEditPayrollModal() {
    if (this.saving() || this.correctionSaving()) return;
    this.isOpen = false;
    this.isSubmit.emit(false);
    this.editPayrollFormGroup.reset();
  }
  
  
numberOnlyValidator(
  control: AbstractControl
): ValidationErrors | null {
  const value = control.value;

  // Allow optional empty fields
  if (value === null || value === undefined || value === '') {
    return null;
  }

  // Reject booleans, objects, and other non-string/non-number types
  if (typeof value !== 'string' && typeof value !== 'number') {
    return { numberOnly: true };
  }

  // Reject whitespace-only input
  if (typeof value === 'string' && value.trim() === '') {
    return { numberOnly: true };
  }

  // Accept valid numeric values, including numeric strings
  return Number.isFinite(Number(value))
    ? null
    : { numberOnly: true };
}

}
