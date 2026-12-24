import { postToBackend } from '../../../backend';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ChangeDetectorRef, DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AttendanceAdjustmentSource, AttendanceHourField, AttendanceRecord, CutoffCalculationSummary, EmployeePayrollPosting, SavedPayrollCutoff } from '../modals/upload/upload.models';
import { Component, OnInit, inject, ElementRef, ViewChild } from '@angular/core';
import {demoAttentionIssues, demoLedgerEmployee, statusList, payrollColumns, payrollCutoffEmployees,
  payrollDeductionColumns, expenseDeductionKeys} from './payroll-cutoff-constants';
import { calendarPeriod } from '../payroll-periods';
import type { PayrollDraftSummary } from '../payroll.model';
import { PayrollUploadTrigger } from '../upload-trigger/upload-trigger';
import {employeeTableActionPreparation, employeeTablePreparation, payslipToGeneratePreparation} from './payroll-cutoff.mapper'
import { FormBuilder, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { PdfService } from './../../../services/pdf-service'

//Components Import
import {DropdownComponent} from './../../../Components/dropdown/dropdown'
import {ButtonComponent} from './../../../Components/button/button'
import {CardComponent} from './../../../Components/card/card'
import {TableComponent} from './../../../Components/table/table'
import {UploadModal} from './../modals/upload/upload';
import {Payslip } from './../payslip/payslip.model'
import {PayslipComponent} from './../payslip/payslip'
import { EditPayroll, type RowHourChanges, type RowHoursResult } from './../modals/edit-payroll/edit-payroll'
import { PayrollRowDetails, type PayrollDetailSection } from './payroll-cutoff.models';
import { FinalizationDialog, type FinalizationResult } from './finalization-dialog/finalization-dialog';
import { loadPayrollCutoff } from './data/cutoff-api';
import { buildCutoffColumns, cutoffEmployeeKey } from './data/cutoff-columns';
import { buildCutoffSummary, payrollStatusCodes } from './data/cutoff-summary';


const attendanceAdjustmentLabels: ReadonlyArray<readonly [AttendanceHourField, string]> = [
  ['regularHours', 'Regular'], ['overtimeHours', 'Overtime'], ['nightDifferentialHours', 'Night Differential'],
  ['btrHours', 'Breaktime'], ['wdoHours', 'Worked Day Off'], ['legalHolidayHours', 'Legal Holiday'],
  ['legalHolidayOtHours', 'Legal Holiday OT'], ['specialHolidayHours', 'Special Holiday'],
  ['specialHolidayOtHours', 'Special Holiday OT'],
];

@Component({
  selector: 'app-payroll-cutoff',
  imports: [RouterLink, PayrollUploadTrigger, DropdownComponent, ButtonComponent, CardComponent, TableComponent, UploadModal, PayslipComponent, ReactiveFormsModule, EditPayroll, FinalizationDialog],
  templateUrl: './payroll-cutoff.html',
  styleUrl: './payroll-cutoff.scss',
})
export class PayrollCutoff implements OnInit {
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private changes = inject(ChangeDetectorRef);
  private destroyRef = inject(DestroyRef);
  private requestVersion = 0;
  loadError = '';
  private fb = inject(FormBuilder);
  
  nameOptions: { value: string; label: string }[] = [];
  detachmentOptions: { value: string; label: string }[] = [];
  statusOptions = statusList;
  calculations: (CutoffCalculationSummary & {
    cutoffId: string;
    cutoffPeriodLabel: string;
    attendancePeriodLabel: string;
    attendancePeriodMismatch: boolean;
    finalizationBlocker: string | null;
  })[] = [];

  pendingFinalization: number | null = null;
  pendingEmployeePosting: { action: 'finalize' | 'reverse'; employees: EmployeePayrollPosting[] } | null = null;
  private readonly employeePostingsByRow = new Map<string, EmployeePayrollPosting>();
  finalizationSaving = false;
  finalizationResult: FinalizationResult | null = null;

  get selectedEmployeePosting(): typeof this.pendingEmployeePosting {
    const selected = this.selectedRows ?? [];
    if (!selected.length) return null;
    const employees = selected.flatMap(id => {
      const posting = this.employeePostingsByRow.get(id);
      return posting && !posting.blocker ? [posting] : [];
    });
    if (employees.length !== selected.length || new Set(employees.map(row => row.employeeId)).size !== employees.length) return null;
    if (employees.every(row => row.postingId)) return { action: 'reverse', employees };
    if (employees.every(row => !row.postingId)) return { action: 'finalize', employees };
    return null;
  }

  get selectionPostingHint(): string {
    if (this.demoMode || !this.selectedRows?.length || this.selectedEmployeePosting) return '';
    const blocker = this.selectedRows.map(id => this.employeePostingsByRow.get(id)?.blocker).find(Boolean);
    return blocker ?? 'Select eligible employees to finalize, or select employee postings to undo.';
  }

  get finalizeButtonLabel(): string {
    const undo = this.demoMode ? !this.isDownloadDisabled : this.selectedEmployeePosting?.action === 'reverse';
    return undo ? 'Unfinalize Payroll' : 'Finalize Payroll';
  }

  get finalizeButtonDisabled(): boolean {
    if (this.demoMode) return (this.isFinalizeDisabled && this.isDownloadDisabled) || this.isGeneratingPdf;
    return this.loading || this.finalizationSaving
      || (this.selectedRows?.length ? !this.selectedEmployeePosting : this.availableFinalizations.length !== 1);
  }

  get availableFinalizations() {
    return this.calculations.filter(run => !run.isFinalized && !run.finalizationBlocker);
  }

  get hasPayrollExceptions(): boolean {
    return this.calculations.some(calculation =>
      calculation.attendancePeriodMismatch || calculation.employeesWithUnavailableNetPay > 0
      || calculation.unmatchedRegisterRows > 0,
    );
  }
  payrollRuns: PayrollDraftSummary[] = [];
  loading = false;
  runsLoadError = false;
  periodKey: string | null = null;
  summary = buildCutoffSummary([], { demoMode: false, hasCalculation: false, hasUploadedWorkbooks: false });
  mixedStatuses = false;

  mockData:any ={} ;
  tableRows!: Array<any>;
  tableColumns: Array<string> = payrollColumns;
  tableRowsId: Array<string> = [];
  tableActions: Array<any> = [];
  filters!: Array<{key: string, value: string}>;
  filterFormGroup!: FormGroup;
  selectedRows!: Array<string>;
  isFinalizeDisabled: boolean = true;
  isDownloadDisabled: boolean = true;
  isUploadModalVisible: boolean = false;
  isEditModalVisible: boolean = false;
  isGeneratingPdf: boolean = false;
  payrollCutoffEmployees = payrollCutoffEmployees
  startDate: string = '';
  endDate: string = '';
  selectedPayslip?: Payslip;
  demoMode: boolean = false;
  readonly demoEmployeeLinks = {
    [demoLedgerEmployee.id]: { path: '/payroll/testing/expenses', queryParams: { employeeId: demoLedgerEmployee.id } },
  };
  savedCutoffId: string | null = null;
  savedCutoffPeriod = '';
  uploadCutoffs: SavedPayrollCutoff[] = [];
  uploadedPayrollError = '';
  uploadedWorkbooks = false;
  workbookSaveStatus = '';
  adjustmentSources: AttendanceAdjustmentSource[] = [];
  employeeEdit!: PayrollRowDetails;
  private readonly savedRowsById = new Map<string, {
    details: PayrollRowDetails;
    sections: Record<string, PayrollDetailSection[]>;
    cutoffId: string;
    employeeName: string;
    readOnlyReason: string;
    canEditHours: boolean;
    draftId?: number;
    draftRegisterRows?: number[];
  }>();
  rowEditReadOnlyReason = '';
  rowEditDraftId?: number;
  rowEditDraftRegisterRows: number[] = [];
  rowEditSections?: Record<string, PayrollDetailSection[]>;
  rowUpdateMessage = '';
  saveRowHours?: (changes: RowHourChanges, note?: string) => Promise<RowHoursResult>;
  correctionCutoffId: string | null = null;
  useSavedCorrectionInputs = false;
  private readonly attentionIssues = new Map<string, {
    reason: string;
    details: string;
    action: string;
    steps?: string[];
    correctionCutoffId?: string;
    canCorrectSss?: boolean;
  }>();

  get visibleAttentionIssues() {
    return this.tableRowsId.flatMap((id, index) => {
      const row = this.tableRows[index];
      const issue = typeof row.netPay === 'number' && row.netPay < 0
        ? {
            reason: 'Negative net pay',
            details: `Net pay is ${row.netPay.toLocaleString('en-PH', { style: 'currency', currency: 'PHP' })}. Deductions exceed gross pay.`,
            action: 'Verify gross pay and deductions before finalizing this employee.',
          }
        : this.attentionIssues.get(id);
      return issue ? [{ id, employeeName: row.fullName as string, ...issue }] : [];
    });
  }
  private readonly payslipsByRow = new Map<string, {
    payslip: Payslip;
    periodStart: string;
    periodEnd: string;
  }>();
  private readonly demoCutoffStart = '2026-09-01';
  private readonly demoCutoffEnd = '2026-09-15';

  private loadDemo() {
    ++this.requestVersion;
    this.demoMode = true;
    this.savedCutoffId = null;
    this.uploadCutoffs = [];
    this.calculations = [];
    this.pendingFinalization = null;
    this.pendingEmployeePosting = null;
    this.employeePostingsByRow.clear();
    this.loading = false;
    this.adjustmentSources = [];
    this.loadError = '';
    this.selectedRows = [];
    this.mixedStatuses = false;
    this.isDownloadDisabled = this.isFinalizeDisabled = true;
    this.isEditModalVisible = false;
    this.savedRowsById.clear();
    this.payslipsByRow.clear();
    this.attentionIssues.clear();
    this.tableColumns = payrollColumns;
    this.mockData.tableRows = employeeTablePreparation(this.payrollCutoffEmployees);
    this.payrollCutoffEmployees.forEach((employee, index) => {
      this.mockData.tableRows[index].fullName = this.formatEmployeeName(employee.employeeName);
      const issue = demoAttentionIssues[employee.employeeName];
      if (issue) this.attentionIssues.set(employee.employeeNo, issue);
      if (employee.netPay < 0) this.mockData.tableRows[index].status = 3;
      this.payslipsByRow.set(employee.employeeNo, {
        payslip: { ...payslipToGeneratePreparation(employee), assignedPost: 'Demo post', payDate: '2026-09-18' },
        periodStart: this.demoCutoffStart,
        periodEnd: this.demoCutoffEnd,
      });
    });
    this.filterFormGroup.reset();
    this.initializeTableRows();
  }

  //services
  private pdfService = inject(PdfService);
  //ref elements
  @ViewChild('payslipContent')
  payslipContent!: ElementRef<HTMLElement>;

  ngOnInit(){
    
    this.mockData = {
      tableColumns: ['Full Name', 'Detachment', 'Regular Hours', 'Regular Overtime', 'Night Diff. Hours', 'Breaktime Hours', 'WDO Hours',
      'Gross Pay', ...payrollDeductionColumns, 'Withholding Tax', 'Total Deductions', 'Net Pay', 'Payroll Cutoff', 'Remarks', 'Status', 'Actions'],
      tableRows: [],
      tableActionRows: [],
    };
    this.initializeFormGroup();
    this.initializeTableRows();
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(params => {
      const id = params.get('id');
      this.finalizationResult = null;
      this.periodKey = params.get('period');
      if (this.periodKey) void this.loadCutoff();
      else if (id === 'demo') this.loadDemo();
      else if (id) void this.loadCutoff(id, true);
    });
  }

  reloadCutoff(): void {
    const id = this.route.snapshot.paramMap.get('id') ?? undefined;
    void this.loadCutoff(id, !!id);
  }

  async loadCutoff(id?: string, redirectLegacy = false) {
    const version = ++this.requestVersion;
    this.loadError = '';
    this.pendingFinalization = null;
    this.pendingEmployeePosting = null;
    this.employeePostingsByRow.clear();
    this.uploadedPayrollError = '';
    this.uploadedWorkbooks = false;
    this.calculations = [];
    this.payrollRuns = [];
    this.runsLoadError = false;
    this.uploadCutoffs = [];
    this.savedCutoffPeriod = '';
    this.loading = true;
    this.demoMode = false;
    this.savedCutoffId = null;
    this.adjustmentSources = [];
    this.tableColumns = this.mockData.tableColumns;
    this.isEditModalVisible = false;
    this.savedRowsById.clear();
    this.payslipsByRow.clear();
    this.attentionIssues.clear();
    this.mockData.tableRows = [];
    this.filterFormGroup.reset();
    this.selectedRows = [];
    this.mixedStatuses = false;
    this.isFinalizeDisabled = this.isDownloadDisabled = true;
    this.initializeTableRows();
    try {
      const periodKey = this.periodKey;
      const { batches, sources, runs, runsLoadError } = await loadPayrollCutoff(periodKey, id);
      if (version !== this.requestVersion) return;
      if (!periodKey && redirectLegacy) {
        await this.router.navigate(['/cutoff/period', calendarPeriod(batches[0].saved.period).id], { replaceUrl: true });
        return;
      }
      this.runsLoadError = runsLoadError;
      if (batches.some(batch => !batch.items)) {
        this.uploadedPayrollError = 'Some payroll items could not be loaded. Totals may be incomplete.';
      }
      this.uploadedWorkbooks = batches.some(batch => !!batch.items?.workbooks.length);
      this.calculations = batches.flatMap(({ cutoffId, saved }) => {
        const calculation = saved.calculatedPayroll;
        if (!calculation) return [];
        const cutoffPeriod = calendarPeriod(saved.period);
        const attendancePeriod = calendarPeriod(calculation.dtrPeriod || saved.period);
        const attendancePeriodMismatch = cutoffPeriod.id !== attendancePeriod.id;
        const finalizationBlocker = calculation.payrollLayout === 'staff'
          ? 'Select eligible staff rows to finalize their payroll.'
          : !calculation.hasPayrollPeriodDates ? 'This draft needs dated employee assignments for the selected cutoff before it can be finalized.'
          : calculation.hasEmployeePostings ? 'Finalize the remaining employees individually in this cutoff.'
          : attendancePeriodMismatch ? 'Verify that the staff DTR covers the selected cutoff before finalizing.'
          : calculation.unmatchedRegisterRows ? 'Match every register row to an employee before finalizing.'
          : calculation.employeesWithUnavailableNetPay ? 'Complete net pay for every employee before finalizing.'
          : calculation.hasNegativeNetPay ? 'Resolve negative net pay before finalizing.'
          : null;
        return [{
          ...calculation,
          cutoffId,
          cutoffPeriodLabel: cutoffPeriod.label,
          attendancePeriodLabel: attendancePeriod.label,
          attendancePeriodMismatch,
          finalizationBlocker,
        }];
      });
      const currentRuns = new Set(this.calculations.map(calculation => calculation.draftId));
      this.payrollRuns = runs.filter(run => !currentRuns.has(run.draftId));
      this.savedCutoffId = batches.length === 1 ? batches[0].cutoffId : null;
      this.savedCutoffPeriod = periodKey ? calendarPeriod(batches[0].saved.period).label : batches[0].saved.period;
      this.adjustmentSources = batches.flatMap(({ saved }) => saved.adjustments ?? []);
      this.uploadCutoffs = sources.length ? sources : batches.map(({ cutoffId, saved }) => ({
        cutoffId: Number(cutoffId), detachment: saved.detachment, period: saved.period, payrollWorkbooks: [],
      }));
      const { columns, employeeAmounts, worksheetColumns, registerEarnings, registerDeductions,
        visibleDeductions, hasStaffRegister } = buildCutoffColumns(this.mockData.tableColumns, batches);
      this.tableColumns = columns;
      this.mockData.tableRows = batches.flatMap(({ cutoffId, saved, items }) => saved.employees.map((row, index) => {
        const rowId = `${cutoffId}:${index}`;
        const pay = row.calculatedPay;
        const status = pay?.netPay === null || (pay?.netPay != null && Number(pay.netPay) < 0)
          ? payrollStatusCodes.needs_attention
          : row.payrollStatus ? payrollStatusCodes[row.payrollStatus] : row.regularHours == null ? 3 : 2;
        const numberOrNull = (value: string | null | undefined) => value == null ? null : Number(value);
        const totals = employeeAmounts.get(cutoffEmployeeKey(cutoffId, row.employeeNo, row.employeeName));
        const worksheetAmounts = new Map(totals?.items);
        for (const { category, key, label } of worksheetColumns) {
          const name = label.trim().toUpperCase();
          const earning = pay?.overrideAmounts?.[`earnings:${name}`];
          const deduction = pay?.overrideAmounts?.[`deductions:${name}`];
          const override = category === 'Expense' ? deduction : category === 'Allowance' ? earning
            : earning ?? deduction;
          if (override != null) worksheetAmounts.set(key, Math.round(Number(override) * 100));
        }
        const earnings = pay?.staffRegister?.earnings;
        this.savedRowsById.set(rowId, {
          cutoffId,
          employeeName: row.employeeName,
          canEditHours: row.payrollStatus !== 'ready' && !pay?.finalizedPayslip && !saved.calculatedPayroll?.isFinalized,
          readOnlyReason: row.payrollStatus === 'ready'
            ? 'Move this employee out of Payroll Ready before changing hours.'
            : pay?.finalizedPayslip || saved.calculatedPayroll?.isFinalized
              ? 'Unfinalize this employee before editing payroll.'
              : '',
          draftId: pay ? saved.calculatedPayroll?.draftId : undefined,
          draftRegisterRows: row.payrollStatus !== 'ready' && !pay?.finalizedPayslip
            ? pay?.draftRegisterRows ?? pay?.unavailableSssRegisterRows : undefined,
          sections: {
            Income: [
              ...(pay?.staffRegister ? [{
                title: 'Payroll register days', format: 'decimal' as const,
                fields: [{ label: 'Register Days', value: numberOrNull(pay.staffRegister.regularDays) }],
              }, {
                title: 'Payroll register earnings',
                fields: registerEarnings.map(({ heading, label }) => ({
                  label: heading, value: numberOrNull(earnings?.[label]), editLine: { group: 'earnings' as const, label },
                })),
              }] : []),
              ...(pay ? [{
                title: 'Payroll totals',
                fields: [
                  { label: 'Gross Pay', value: numberOrNull(pay.grossPay) },
                  { label: 'Total Deductions', value: numberOrNull(pay.totalDeductions) },
                  { label: 'Net Pay', value: numberOrNull(pay.netPay) },
                ],
              }] : []),
            ],
            Expenses: [
              this.workbookDetailSection('Expense', worksheetColumns, worksheetAmounts),
              ...(pay ? [{
                title: 'Government contributions and tax',
                fields: [
                  { label: 'SSS Employee Share', value: numberOrNull(pay.sss), editLine: { group: 'deductions' as const, label: 'SSS contribution' } },
                  { label: 'SSS Employer Share', value: numberOrNull(pay.sssEmployerShare) },
                  { label: 'PhilHealth Employee Share', value: numberOrNull(pay.philhealth), editLine: { group: 'deductions' as const, label: 'PhilHealth contribution' } },
                  { label: 'Pag-IBIG Employee Share', value: numberOrNull(pay.pagibig), editLine: { group: 'deductions' as const, label: 'Pag-IBIG contribution' } },
                  { label: 'Withholding Tax', value: numberOrNull(pay.withholdingTax), editLine: { group: 'deductions' as const, label: 'Withholding tax' } },
                ],
              }] : []),
              ...(pay?.staffRegister ? [{
                title: 'Payroll register deductions',
                fields: registerDeductions.map(({ heading, label }) => ({
                  label: heading, value: numberOrNull(pay.staffRegister?.deductions[label]), editLine: { group: 'deductions' as const, label },
                })),
              }] : []),
            ],
            Allowances: [this.workbookDetailSection('Allowance', worksheetColumns, worksheetAmounts)],
            Adjustments: [
              this.workbookDetailSection('Adjustment', worksheetColumns, worksheetAmounts),
              {
                title: 'Attendance adjustments (hours)',
                format: 'decimal',
                fields: attendanceAdjustmentLabels.flatMap(([field, label]) => {
                  const value = row.adjustmentHours?.[field];
                  return value === undefined ? [] : [{ label, value }];
                }),
              },
            ],
          },
          details: {
            employeeNo: row.employeeNo ?? '',
            employeeName: this.formatEmployeeName(row.employeeName),
            detachment: row.detachment ?? saved.detachment,
            payrollPeriod: saved.period,
            grossPay: numberOrNull(pay?.grossPay),
            totalDeductions: numberOrNull(pay?.totalDeductions),
            netPay: numberOrNull(pay?.netPay),
            incomeSource: {
              regularHours: row.regularHours ?? null,
              regularPay: numberOrNull(earnings?.['Basic pay']),
              oTHours: row.overtimeHours ?? undefined,
              oTPay: numberOrNull(earnings?.['Regular overtime']),
              lHOTHours: row.legalHolidayOtHours,
              lHOTPay: numberOrNull(earnings?.['Legal holiday overtime']),
              sHOTHours: row.specialHolidayOtHours,
              sHOTPay: numberOrNull(earnings?.['Special holiday overtime']),
              nDHours: row.nightDifferentialHours,
              nDPay: numberOrNull(earnings?.['Night differential']),
              wDOHours: row.wdoHours,
              wDOPay: numberOrNull(earnings?.['Worked Day Off Pay']),
              btrHours: row.btrHours,
              legalHolidayHours: row.legalHolidayHours,
              specialHolidayHours: row.specialHolidayHours,
            },
            deductionSource: {
              sSSEyee: numberOrNull(pay?.sss),
              sSSEyer: numberOrNull(pay?.sssEmployerShare),
              philHealthEyee: numberOrNull(pay?.philhealth),
              pagibigContribution: numberOrNull(pay?.pagibig),
            },
            status,
            actions: [],
            isFinalized: !!pay?.finalizedPayslip,
          },
        });
        if (pay?.employeePosting) this.employeePostingsByRow.set(rowId, pay.employeePosting);
        const incompleteNetPay = pay?.netPay === null;
        const finalized = pay?.finalizedPayslip;
        if (finalized && pay.grossPay != null && pay.totalDeductions != null && pay.netPay != null) {
          const toItem = ({ label, amount }: { label: string; amount: string }) => ({ label, amount: Number(amount) });
          this.payslipsByRow.set(rowId, {
            periodStart: finalized.periodStart,
            periodEnd: finalized.periodEnd,
            payslip: {
              employeeId: finalized.employeeId,
              employeeName: this.formatEmployeeName(finalized.employeeName),
              detachment: finalized.detachment,
              assignedPost: '',
              payrollPeriod: calendarPeriod(`${finalized.periodStart} to ${finalized.periodEnd}`).label,
              payDate: finalized.payDate,
              itemized: { earnings: finalized.earnings.map(toItem), deductions: finalized.deductions.map(toItem) },
              grossPay: Number(pay.grossPay),
              totalDeductions: Number(pay.totalDeductions),
              netPay: Number(pay.netPay),
            },
          });
        }
        const sssRows = pay?.unavailableSssRegisterRows ?? [];
        if (incompleteNetPay) {
          this.attentionIssues.set(rowId, pay?.attendanceNeedsRecalculation ? {
            reason: 'Attendance requires recalculation',
            details: pay.attendanceNeedsRecalculation,
            action: 'Upload corrected approved inputs and recalculate this payroll before finalizing.',
            correctionCutoffId: cutoffId,
          } : sssRows.length ? {
            reason: 'SSS deduction unavailable',
            details: `The SSS contribution lookup has no usable result on register ${sssRows.length === 1 ? 'row' : 'rows'} ${sssRows.join(', ')}. Net pay is incomplete.`,
            action: 'Confirm the SSS employee share, then apply an override in the calculated draft.',
            steps: [
              `Open the payroll register in Excel. Check ${sssRows.map(row => `AH${row}`).join(', ')} (SSS employee share) and verify the employee name on each affected row.`,
              'Check the lookup value in column AG and the SSS table. Confirm the employee share for this cutoff with Payroll or Finance, including anything already deducted that month.',
              'Open this employee’s pencil modal and select Corrections.',
              'Choose SSS contribution, enter the confirmed amount and the reason, and select Apply override. Verify the updated net pay before approval.',
            ],
            correctionCutoffId: cutoffId,
            canCorrectSss: !!saved.calculatedPayroll && !saved.calculatedPayroll.isFinalized
              && row.payrollStatus !== 'ready' && !pay?.finalizedPayslip,
          } : {
            reason: 'Net pay incomplete',
            details: 'The saved payroll calculation does not have a net pay amount for this employee.',
            action: `Send the employee name and draft reference${saved.calculatedPayroll ? ` (#${saved.calculatedPayroll.draftId})` : ''} to Payroll or Finance. Ask them to confirm which earning or deduction is missing and provide the corrected source workbook before approval.`,
          });
        } else if (row.regularHours == null) {
          this.attentionIssues.set(rowId, {
            reason: 'Missing regular hours',
            details: 'The saved attendance has no regular hours for this employee.',
            action: 'Confirm the regular hours in the source DTR, update the Summary, and re-upload it.',
          });
        }
        const displayAmount = (value: string | null | undefined) => value == null ? '—' : Number(value);
        const itemCategories = new Set(worksheetColumns
          .filter(({ key }) => totals?.items.has(key))
          .map(({ category }) => category));
        return {
          id: rowId, fullName: this.formatEmployeeName(row.employeeName), detachment: row.detachment ?? saved.detachment,
          regularHours: row.regularHours ?? '—', regularOvertime: row.overtimeHours ?? '—',
          nightDifferentialHours: row.nightDifferentialHours ?? '—',
          btrHours: row.btrHours ?? '—', wdoHours: row.wdoHours ?? '—',
          adjustmentHours: row.adjustmentHours,
          holidayHours: {
            legal: row.legalHolidayHours, legalOt: row.legalHolidayOtHours,
            special: row.specialHolidayHours, specialOt: row.specialHolidayOtHours,
          },
          ...(hasStaffRegister ? {
            registerDays: displayAmount(pay?.staffRegister?.regularDays),
            legalHolidayOvertimeHours: row.legalHolidayOtHours ?? '—',
            specialHolidayOvertimeHours: row.specialHolidayOtHours ?? '—',
          } : {}),
          ...Object.fromEntries(registerEarnings.map(({ key, label }) =>
            [key, displayAmount(pay?.staffRegister?.earnings[label])],
          )),
          ...Object.fromEntries(worksheetColumns.map(({ key }) => [key, (worksheetAmounts.get(key) ?? 0) / 100])),
          grossPay: displayAmount(pay?.grossPay),
          ...Object.fromEntries(visibleDeductions.map(key => [key, expenseDeductionKeys.has(key) ? 0 : '—'])),
          sSSEyee: displayAmount(pay?.sss),
          sSSEyer: displayAmount(pay?.sssEmployerShare),
          philHealthEyee: displayAmount(pay?.philhealth),
          pagibigContribution: displayAmount(pay?.pagibig),
          withholdingTax: displayAmount(pay?.withholdingTax),
          ...Object.fromEntries(registerDeductions.map(({ key, label }) =>
            [key, displayAmount(pay?.staffRegister?.deductions[label])],
          )),
          totalDeductions: pay ? displayAmount(pay.totalDeductions)
            : items?.workbooks.length ? (totals?.expenseTotal ?? 0) / 100 : '—',
          knownDeductions: pay ? displayAmount(pay.knownDeductions ?? pay.totalDeductions) : null,
          netPay: displayAmount(pay?.netPay),
          payrollCutoff: saved.period,
          remarks: [
            row.regularHours == null ? 'Missing regular hours' : '',
            itemCategories.has('Expense') ? 'Expenses uploaded' : '',
            itemCategories.has('Allowance') ? 'Allowances uploaded' : '',
            itemCategories.has('Adjustment') ? 'Payroll adjustments uploaded' : '',
            this.adjustmentRemark(row),
            finalized ? 'Payroll finalized' : '',
            pay && !finalized ? incompleteNetPay ? 'Net pay unavailable · review draft' : 'Payroll calculated' : '',
          ].filter(Boolean).join(' · ') || 'Attendance uploaded',
          status,
          actions: [],
        };
      }));
      this.updateFilterOptions();
      this.onPreview();
    } catch (error) {
      if (version === this.requestVersion) this.loadError = error instanceof Error ? error.message : 'Could not load attendance.';
    } finally {
      if (version === this.requestVersion) this.loading = false;
      this.changes.markForCheck();
    }
  }

  initializeFormGroup(): void{
    this.filterFormGroup = this.fb.nonNullable.group({
      name: '',
      detachment: '',
      status: ''
    })
  }

  initializeTableRows(): void{
    this.updateFilterOptions();
    this.onPreview();
  }


  resetFilters(): void {
    this.filterFormGroup.reset();
    this.onPreview();
  }

  onPreview(): void {
    const { name, detachment, status } = this.filterFormGroup.value;
    const rows = this.mockData.tableRows;
    const tableRows = rows.filter((row: any) =>
      (!name || row.fullName === name) &&
      (!detachment || row.detachment === detachment) &&
      (!status || String(row.status) === status)
    );
    this.tableRowsId = []
    this.checkBoxOutputListener([]);
    this.tableRows = tableRows.map(({ id, adjustmentHours, holidayHours, knownDeductions, ...row }: any) => {
      this.tableRowsId.push(id);
      return row;
    });
    this.tableActions = employeeTableActionPreparation(tableRows.length);
    this.updateKpis(tableRows);
  }

  private formatEmployeeName(name: string): string {
    const titleCase = (value: string) => value.toLocaleLowerCase('en-PH')
      .replace(/(^|[\s'-])\p{L}/gu, letter => letter.toLocaleUpperCase('en-PH'));
    const trimmed = name.trim().replace(/\s+/g, ' ');
    if (trimmed.includes(',')) return titleCase(trimmed.replace(/\s*,\s*/g, ', '));
    const parts = trimmed.split(' ');
    if (parts.length < 2) return titleCase(trimmed);
    const surname = parts.pop();
    return titleCase(`${surname}, ${parts.join(' ')}`);
  }

  private workbookDetailSection(
    category: 'Expense' | 'Allowance' | 'Adjustment',
    columns: ReturnType<typeof buildCutoffColumns>['worksheetColumns'],
    amounts: ReadonlyMap<string, number> | undefined,
  ): PayrollDetailSection {
    const title = { Expense: 'Uploaded expenses', Allowance: 'Uploaded allowances', Adjustment: 'Payroll adjustments' };
    return {
      title: title[category],
      fields: columns.filter(column => column.category === category).map(({ key, heading, label }) => {
        const cents = amounts?.get(key);
        return {
          label: heading,
          value: cents === undefined ? null : cents / 100,
          editLine: {
            group: category === 'Expense' ? 'deductions' : category === 'Allowance' ? 'earnings' : undefined,
            label, allowNew: true,
          },
        };
      }),
    };
  }

  private adjustmentRemark(row: AttendanceRecord): string {
    if (!row.adjustmentPeriods?.length) return '';
    const additions = attendanceAdjustmentLabels.flatMap(([field, label]) => {
      const value = row.adjustmentHours?.[field];
      return value ? [`+${value.toLocaleString('en-PH', { maximumFractionDigits: 2 })} h ${label.toLowerCase()}`] : [];
    });
    return additions.length ? `Adjustment · ${additions.join(', ')}` : 'Adjustment recorded';
  }

  private updateFilterOptions(): void {
    const optionsFor = (field: 'fullName' | 'detachment') => {
      const values = new Set<string>(this.mockData.tableRows.map((row: Record<typeof field, string>) => row[field]));
      values.delete('');
      return [...values].sort((a, b) => a.localeCompare(b)).map(value => ({ value, label: value }));
    };
    this.nameOptions = optionsFor('fullName');
    this.detachmentOptions = optionsFor('detachment');
  }

  private updateKpis(rows: Parameters<typeof buildCutoffSummary>[0]): void {
    this.summary = buildCutoffSummary(rows, {
      demoMode: this.demoMode,
      hasCalculation: this.calculations.length > 0,
      hasUploadedWorkbooks: this.uploadedWorkbooks,
    });
  }

  onToggleFinalize(): void {
    if (!this.demoMode) {
      if (this.selectedRows.length) {
        const selection = this.selectedEmployeePosting;
        if (selection && !this.finalizationSaving) {
          this.pendingFinalization = null;
          this.finalizationResult = null;
          this.pendingEmployeePosting = selection;
        }
        return;
      }
      const [run] = this.availableFinalizations;
      if (this.availableFinalizations.length === 1) this.requestFinalization(run.draftId);
      return;
    }
    if (this.isGeneratingPdf) return;
    if (!this.isFinalizeDisabled) {
      this.updateDemoStatus(1);
    } else if (!this.isDownloadDisabled) {
      this.updateDemoStatus(2);
    }
  }

  requestFinalization(draftId: number): void {
    if (this.finalizationSaving || !this.availableFinalizations.some(run => run.draftId === draftId)) return;
    this.finalizationResult = null;
    this.pendingEmployeePosting = null;
    this.pendingFinalization = draftId;
  }

  async confirmFinalization(): Promise<void> {
    const draftId = this.pendingFinalization;
    if (draftId === null || !this.availableFinalizations.some(run => run.draftId === draftId)) return;
    await this.submitFinalization('Payroll could not be finalized', async () => {
      const { employeeCount } = await postToBackend<{ employeeCount: number }>(
        `/api/payroll/drafts/${draftId}/finalize/`, {},
        'Sign in as Admin or Finance to finalize payroll.',
      );
      return {
        title: 'Payroll finalized',
        message: `${employeeCount} ${employeeCount === 1 ? 'employee' : 'employees'} finalized in run #${draftId}.`,
      };
    });
  }

  cancelFinalization(): void {
    this.finalizationResult = null;
    this.pendingEmployeePosting = null;
    this.pendingFinalization = null;
  }

  async confirmEmployeePosting(): Promise<void> {
    const selection = this.pendingEmployeePosting;
    if (!selection) return;
    const undo = selection.action === 'reverse';
    await this.submitFinalization(undo ? 'Finalization could not be reversed' : 'Payroll could not be finalized', async () => {
      const { employees } = await postToBackend<{ employees: { postingId: number }[] }>(
        '/api/payroll/employee-postings/', selection,
        'Sign in as Admin or Finance to finalize or undo employee payroll.',
      );
      const count = employees.length;
      return {
        title: undo ? 'Payroll finalization reversed' : 'Payroll finalized',
        message: `Payroll ${undo ? 'reversed' : 'finalized'} for ${count} ${count === 1 ? 'employee' : 'employees'}.`,
      };
    });
  }

  private async submitFinalization(
    errorTitle: string,
    submit: () => Promise<Omit<FinalizationResult, 'kind'>>,
  ): Promise<void> {
    if (this.finalizationSaving) return;
    const version = this.requestVersion;
    this.finalizationSaving = true;
    this.finalizationResult = null;
    try {
      const result = await submit();
      if (version !== this.requestVersion) return;
      this.finalizationResult = { kind: 'success', ...result };
      await this.loadCutoff(this.savedCutoffId ?? undefined);
    } catch (error) {
      if (version === this.requestVersion) {
        this.finalizationResult = {
          kind: 'error',
          title: errorTitle,
          message: error instanceof Error ? error.message : 'Could not update payroll.',
        };
      }
    } finally {
      this.finalizationSaving = false;
      this.changes.markForCheck();
    }
  }

  private updateDemoStatus(status: 1 | 2): void {
    for (const row of this.mockData.tableRows) {
      if (this.selectedRows.includes(row.id)) {
        row.status = status;
      }
    }
    this.selectedRows = [];
    this.mixedStatuses = false;
    this.finalizeChecker();
    this.downloadChecker();
    this.onPreview();
  }

  async onDownload(): Promise<void> {
    if (this.isGeneratingPdf || this.isDownloadDisabled) return;
    const exports = this.selectedRows.flatMap(id => {
      const record = this.payslipsByRow.get(id);
      return record ? [record] : [];
    });
    const filenamePrefix = this.demoMode ? 'Demo_Payslip' : 'Payslip';
    const safeFilenamePart = (value: string) => value.replace(/[^\p{L}\p{N}-]+/gu, '_');
    this.isGeneratingPdf = true;
    this.loadError = '';
    try {
      for (const { payslip, periodStart, periodEnd } of exports) {
        this.selectedPayslip = payslip;
        this.changes.detectChanges();
        const name = safeFilenamePart(payslip.employeeName);
        const employeeId = safeFilenamePart(payslip.employeeId);
        const filename = `${filenamePrefix}_${employeeId}_${name}_${periodStart}_to_${periodEnd}.pdf`;
        const paper = this.payslipContent.nativeElement.querySelector<HTMLElement>('.payslip-paper');
        if (!paper) throw new Error('Could not render the payslip.');
        await this.pdfService.download(paper, filename);
      }
    } catch {
      this.loadError = 'Could not generate the selected payslip PDFs.';
    } finally {
      this.selectedPayslip = undefined;
      this.isGeneratingPdf = false;
      this.changes.markForCheck();
    }
  }

  refreshCurrentCutoff(id: number) {
    if (this.periodKey || String(id) === this.route.snapshot.paramMap.get('id')) this.reloadCutoff();
  }

  onWorkbooksSaved(message: string): void {
    this.workbookSaveStatus = message;
    this.reloadCutoff();
  }

  onUpload(): void {
    this.correctionCutoffId = null;
    this.useSavedCorrectionInputs = false;
    this.isUploadModalVisible = true;
  }

  openCorrectedDraft(cutoffId: string, useSavedInputs = false): void {
    this.correctionCutoffId = cutoffId;
    this.useSavedCorrectionInputs = useSavedInputs;
    this.isUploadModalVisible = true;
  }

  //Table Output Listener
  checkBoxOutputListener(message: string[]): void {
    this.selectedRows = message;
    this.mixedStatuses = this.demoMode && new Set(this.mockData.tableRows
      .filter((row: { id: string }) => message.includes(row.id))
      .map((row: { status: number }) => row.status)).size > 1;
    this.finalizeChecker();
    this.downloadChecker();
  }

  actionOutputListener({ actionNumber, id }: { actionNumber: number; id: string }): void {
    if (actionNumber === 4) this.openRowEditor(id);
  }

  openRowEditor(id: string): void {
    const savedRow = this.savedRowsById.get(id);
    const employee = this.demoMode
      ? this.payrollCutoffEmployees.find(row => row.employeeNo === id)
      : savedRow?.details;
    if (!employee) return;
    this.employeeEdit = employee;
    this.rowUpdateMessage = '';
    this.rowEditReadOnlyReason = savedRow?.readOnlyReason ?? '';
    this.rowEditSections = savedRow?.sections;
    this.rowEditDraftId = savedRow?.draftId;
    this.rowEditDraftRegisterRows = savedRow?.draftRegisterRows ?? [];
    this.saveRowHours = savedRow?.canEditHours ? (hours, note) =>
      postToBackend<RowHoursResult>(`/api/attendance/${savedRow.cutoffId}/employee-hours/`, {
        employeeNo: employee.employeeNo,
        employeeName: savedRow.employeeName,
        hours,
        ...(savedRow.draftId ? { draftId: savedRow.draftId, note } : {}),
      }, 'Sign in with an admin or finance account to update payroll hours.', 'PATCH') : undefined;
    this.isEditModalVisible = true;
  }

  //Upload Component Listenere
  closeUloadModalListener(message: boolean): void {
    this.isUploadModalVisible = false;
  };

  closeEditModalListener(message: boolean): void {
    this.isEditModalVisible = false;
  };

  onRowAmountSaved(): void {
    this.isEditModalVisible = false;
    this.rowUpdateMessage = 'Override saved. Employee payroll totals recalculated.';
    void this.loadCutoff(this.savedCutoffId ?? undefined);
  }

  onRowHoursSaved(result: RowHoursResult): void {
    this.isEditModalVisible = false;
    this.rowUpdateMessage = result.attendanceNeedsRecalculation
      ? 'Hours saved. Recalculate this draft with approved payroll inputs before finalizing.'
      : 'Attendance hours updated.';
    void this.loadCutoff(this.savedCutoffId ?? undefined);
  }

  finalizeChecker(): void {
    this.isFinalizeDisabled = !this.canUseSelectedRows(2);
  }

  downloadChecker(): void {
    this.isDownloadDisabled = this.demoMode ? !this.canUseSelectedRows(1)
      : !this.selectedRows.length || !this.selectedRows.every(id => this.payslipsByRow.has(id));
  }

  private canUseSelectedRows(status: number): boolean {
    return this.demoMode && this.selectedRows.length > 0 && this.selectedRows.every(id =>
      this.mockData.tableRows.some((row: { id: string; status: number }) => row.id === id && row.status === status)
    );
  }
}
