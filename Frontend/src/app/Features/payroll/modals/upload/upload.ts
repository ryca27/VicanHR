import { Router } from '@angular/router';
import { postToBackend } from '../../../../backend';
import { ChangeDetectorRef } from '@angular/core';
import { Component, Input, Output, EventEmitter, inject, OnInit, viewChildren } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormGroup, Validators, ReactiveFormsModule, FormArray, FormControl  } from '@angular/forms';
import { fileTypeList, expenseTypeList, allowanceTypeList, expenseTypeLabel, allowanceTypeLabel,payrollFileTypeList, fileTypeLabel, SHEET_TO_EXPENSE } from './upload-constants'
import { form, required, email } from '@angular/forms/signals';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import {parseExpenseWorkbook } from './upload.parser'

//Components Import
import { DoubleDatePickerComponent } from './../../../../Components/double-date-picker/double-date-picker'
import { DropdownComponent } from './../../../../Components/dropdown/dropdown'
import { FileBoxComponent } from './../../../../Components/file-box/file-box'
import { ButtonComponent } from '../../../../Components/button/button';
import { UploadValidation, Upload, CheckedAttendanceFile, CheckedPayrollWorkbook, PayrollDraftFiles, SavedPayrollCutoff } from './upload.models';
import { PayrollWorkbookPicker } from './workbook-picker/workbook-picker';
import { PayrollDraftForm } from './payroll-draft-form/payroll-draft-form';


interface UploadPreview {
  attendance: (CheckedAttendanceFile & { documentType: 'attendance' | 'attendance_adjustment' })[];
  payrollWorkbooks: CheckedPayrollWorkbook[];
}

@Component({
  imports: [CommonModule, ReactiveFormsModule, DoubleDatePickerComponent, DropdownComponent, FileBoxComponent, MatIconModule, MatButtonModule, ButtonComponent, PayrollWorkbookPicker, PayrollDraftForm],
  selector: 'upload-modal',
  styleUrl: './upload.scss',
  templateUrl: './upload.html',
})
export class UploadModal implements OnInit {
  constructor(){
  }
  private fb = inject(FormBuilder)

  @Input() isOpen = false;
  @Input() allowPayrollDraft = false;
  @Input() initialSavedStaffInputs = false;
  @Input() initialStaffDraftCutoffId: string | null = null;
  @Input() testing = false;
  uploadingPayrollDraft = false;
  staffPayroll = false;
  @Input() targetCutoffId: string | null = null;
  @Input() targetCutoffPeriod = '';
  @Input() savedCutoffs: SavedPayrollCutoff[] = [];
  @Input() title = '';
  @Input() startDate: string ='';
  @Input() endDate: string ='';
  @Output() isSubmit = new EventEmitter<boolean>();
  @Output() dataUploadOutput: EventEmitter<Upload> = new EventEmitter<Upload>();
  
  selectedExpenseWorkbook?: File;
  private expenseWorkbookLayout?: CheckedPayrollWorkbook['preview']['layout'];
  selectedAllowanceWorkbook?: File;
  selectedStaffDtr?: File;
  uploadPreview: UploadPreview | null = null;
  sourceCutoffId = '';
  @Output() workbooksSaved = new EventEmitter<string>();

  get sourceCutoff(): SavedPayrollCutoff | undefined {
    return this.savedCutoffs.find(cutoff => String(cutoff.cutoffId) === this.sourceCutoffId);
  }

  get savedDeductions() {
    return this.sourceCutoff?.payrollWorkbooks?.find(workbook => workbook.documentType === 'expenses');
  }

  get savedAllowances() {
    return this.sourceCutoff?.payrollWorkbooks?.find(workbook => workbook.documentType === 'allowances');
  }

  selectSourceCutoff(cutoffId: string): void {
    this.sourceCutoffId = cutoffId;
    this.submitError = '';
    if (this.uploadingPayrollDraft && (this.savedDeductions?.layout === 'staff' || this.savedAllowances)) {
      this.staffPayroll = true;
    }
  }

  get fileTypeOptions() {
    return this.allowPayrollDraft ? payrollFileTypeList : fileTypeList;
  }

  get adjustmentCutoffOptions() {
    return this.savedCutoffs.map(cutoff => ({
      value: String(cutoff.cutoffId),
      label: `${cutoff.detachment} · ${cutoff.period}`,
    }));
  }

  private adjustmentTarget(selectedId: string) {
    if (this.targetCutoffId) return { id: this.targetCutoffId, period: this.targetCutoffPeriod };
    const cutoff = this.savedCutoffs.find(item => String(item.cutoffId) === selectedId);
    return cutoff ? { id: selectedId, period: cutoff.period } : null;
  }

  public fileTypeLabel: string = fileTypeLabel;
  public uploadValidationList: UploadValidation[] = [];
  public upload: Upload = {attendance: [], expense: [], allowance: []};
  uploadFormGroup!: FormGroup
  isDisabledUpload: boolean = true;

  ngOnInit(){
    this.uploadFormGroup = this.fb.group({
      startDate: this.startDate,
      endDate: this.endDate,
      uploadFileArray: this.fb.array([this.createUploadFileGroup()])
    })
    this.addUploadValidation();
    if (this.allowPayrollDraft && this.initialStaffDraftCutoffId) {
      this.selectUploadMode(true);
      this.selectSourceCutoff(this.initialStaffDraftCutoffId);
      this.staffPayroll = true;
    }
  }

  createUploadFileGroup(): FormGroup{
    return this.fb.group({
      fileType:['attendance', Validators.required],
      adjustmentCutoffId: [''],
      fileName:['', Validators.required],
      fileContent: this.fb.control<CheckedAttendanceFile | null>(null, Validators.required),
      payrollWorkbook: this.fb.control<CheckedPayrollWorkbook | null>(null),
    })
  }

  addUploadValidation(): void{
    let uploadValidation: UploadValidation = {
      isAccepted: false,
      isShown: false,
      message:''
    }
    this.uploadValidationList.push(uploadValidation);
  }

  addUploadFileGroup(): void {
    let newForm = this.createUploadFileGroup();
    this.uploadFileArray.push(newForm);
    this.addUploadValidation();
    this.isDisabledUpload = true;
  }

  removeFileGroup(i: number){
    this.uploadFileArray.removeAt(i);
    this.uploadValidationList = this.uploadValidationList.filter((_, index) => index !== i);
    this.isDisabledUpload = this.uploadValidationList.filter(u=> !u.isAccepted).length > 0 ? true: false;
  }

  closeUploadModal() {
    if (this.saving) return;
    this.selectedExpenseWorkbook = undefined;
    this.expenseWorkbookLayout = undefined;
    this.selectedAllowanceWorkbook = undefined;
    this.selectedStaffDtr = undefined;
    this.sourceCutoffId = '';
    this.selectUploadMode(false);
    this.isOpen = false;
    this.isSubmit.emit(false);
    this.resetFileRows();
  }

  private resetFileRows(): void {
    this.uploadFileArray.clear();
    this.uploadValidationList = [];
    this.addUploadFileGroup();
  }

  get uploadFileArray(): FormArray {
    return this.uploadFormGroup.get('uploadFileArray') as FormArray;
  }
  get formControl(): FormArray {
    return this.uploadFileArray
  }

  private router = inject(Router);
  @Output() cutoffSaved = new EventEmitter<number>();
  saving = false;
  submitError = '';
  private changes = inject(ChangeDetectorRef);
  private readonly attendancePickers = viewChildren(FileBoxComponent);
  private readonly payrollPickers = viewChildren(PayrollWorkbookPicker);

  get checkingFiles(): boolean {
    return this.attendancePickers().some(picker => picker.reading) ||
      this.payrollPickers().some(picker => picker.reading());
  }

  selectUploadMode(payrollDraft: boolean) {
    this.uploadPreview = null;
    this.uploadingPayrollDraft = payrollDraft;
    if (payrollDraft && this.targetCutoffId && !this.sourceCutoffId) {
      this.selectSourceCutoff(this.targetCutoffId);
    }
    this.staffPayroll = payrollDraft && (this.expenseWorkbookLayout === 'staff' || !!this.selectedAllowanceWorkbook ||
      this.savedDeductions?.layout === 'staff' || !!this.savedAllowances);
    this.submitError = '';
  }

  private attachPayrollWorkbook(workbook: CheckedPayrollWorkbook) {
    if (workbook.documentType === 'allowances') {
      this.selectedAllowanceWorkbook = workbook.file;
    } else {
      this.selectedExpenseWorkbook = workbook.file;
      this.expenseWorkbookLayout = workbook.preview.layout;
    }
  }

  async uploadDraft({ register, deductions, staffDtr, staffAllowances, employeeProfiles,
                      payrollItems, statutoryInputs, staffCalculationInputs }: PayrollDraftFiles) {
    if (this.saving) return;
    this.submitError = '';
    if (staffCalculationInputs) {
      if (!this.sourceCutoffId || !staffCalculationInputs.name.toLowerCase().endsWith('.json')) {
        this.submitError = 'Choose a saved cutoff and an approved staff inputs JSON file.';
        return;
      }
      const form = new FormData();
      form.append('sourceCutoffId', this.sourceCutoffId);
      form.append('staffCalculationInputs', staffCalculationInputs);
      if (this.testing) form.append('isTest', 'true');
      await this.submitDraft(form);
      return;
    }
    const files = { register, deductions: deductions ?? this.selectedExpenseWorkbook, ...(payrollItems ? { payrollItems } : {}), ...(this.staffPayroll ? {
      staffDtr: staffDtr ?? this.selectedStaffDtr, staffAllowances: staffAllowances ?? this.selectedAllowanceWorkbook, employeeProfiles,
    } : {}) };
    const hasMissingFile = Object.entries(files).some(([field, file]) => {
      if (file) return !file.name.toLowerCase().endsWith('.xlsx');
      if (field === 'deductions') return !this.savedDeductions;
      if (field === 'staffAllowances') return !this.savedAllowances;
      return true;
    });
    if (hasMissingFile) {
      this.submitError = 'Select all required Excel workbooks in .xlsx format.';
      return;
    }

    const form = new FormData();
    try {
      for (const [field, file] of Object.entries(files)) {
        if (file) form.append(field, file);
      }
      if (statutoryInputs) {
        if (!statutoryInputs.name.toLowerCase().endsWith('.json') || statutoryInputs.size > 5 * 1024 ** 2) {
          throw new Error('Select a statutory inputs JSON file of at most 5 MiB.');
        }
        form.append('statutoryInputs', statutoryInputs);
      }
      if (this.sourceCutoffId) form.append('sourceCutoffId', this.sourceCutoffId);
      if (this.testing) form.append('isTest', 'true');
    } catch (error) {
      this.submitError = error instanceof Error ? error.message : 'Could not prepare the payroll inputs.';
      return;
    }
    await this.submitDraft(form);
  }

  private async submitDraft(form: FormData): Promise<void> {
    this.saving = true;
    try {
      const draft = await postToBackend<{ draftId: number; isTest: boolean }>('/api/payroll/drafts/', form,
        'Sign in with an admin or finance account to upload payroll drafts.');
      if (!await this.router.navigate([draft.isTest ? '/payroll/testing/drafts' : '/payroll/drafts', draft.draftId])) {
        this.submitError = 'The draft was saved. Open it from Payroll drafts.';
      }
    } catch (error) {
      this.submitError = error instanceof Error ? error.message : 'Could not upload the payroll draft.';
    } finally {
      this.saving = false;
      this.changes.markForCheck();
    }
  }

  async submitForm() {
    if (this.saving || this.checkingFiles) return;
    this.validateInput();
    if (this.isDisabledUpload) return;
    this.submitError = this.uploadCompatibilityError();
    if (this.submitError) return;
    const payrollWorkbooks = this.uploadFileArray.controls.flatMap(control => {
      const workbook: CheckedPayrollWorkbook | null = control.get('payrollWorkbook')?.value ?? null;
      return workbook?.documentType === control.get('fileType')?.value && workbook ? [workbook] : [];
    });
    if (this.allowPayrollDraft) {
      const attendance = this.uploadFileArray.controls.flatMap(control => {
        const checked: CheckedAttendanceFile | null = control.get('fileContent')?.value ?? null;
        const type = control.get('fileType')?.value;
        if (!checked || (type !== 'attendance' && type !== 'attendance_adjustment')) return [];
        const documentType: 'attendance' | 'attendance_adjustment' = type;
        return [{ ...checked, documentType }];
      });
      if (payrollWorkbooks.length && this.targetCutoffId) {
        this.selectSourceCutoff(this.targetCutoffId);
      } else if (payrollWorkbooks.length && !this.sourceCutoffId && attendance.length && attendance[0].documentType === 'attendance') {
        const { period, branch } = attendance[0].preview;
        const match = this.savedCutoffs.filter(cutoff =>
          cutoff.period.trim().toUpperCase() === period?.trim().toUpperCase() &&
          cutoff.detachment.trim().toUpperCase() === branch?.trim().toUpperCase(),
        );
        if (match.length === 1) this.selectSourceCutoff(String(match[0].cutoffId));
      }
      this.uploadPreview = { attendance, payrollWorkbooks };
      return;
    }
    if (!this.testing) await this.saveAttendance();
  }

  calculatePreviewPayroll(): void {
    const preview = this.uploadPreview;
    if (!preview?.payrollWorkbooks.length) return;
    if (this.requiresMergedSave) {
      this.submitError = 'Save all files to the cutoff first, then calculate using its saved workbooks.';
      return;
    }
    this.selectedStaffDtr = preview.attendance.find(source => source.documentType === 'attendance')?.file;
    for (const workbook of preview.payrollWorkbooks) this.attachPayrollWorkbook(workbook);
    this.selectUploadMode(true);
  }

  get requiresMergedSave(): boolean {
    if (!this.uploadPreview) return false;
    const types = this.uploadPreview.payrollWorkbooks.map(workbook => workbook.documentType);
    return new Set(types).size !== types.length ||
      this.uploadPreview.attendance.filter(source => source.documentType === 'attendance').length > 1;
  }

  backToUpload(): void {
    this.uploadPreview = null;
    this.submitError = '';
  }

  async savePreviewWorkbooks(): Promise<void> {
    const preview = this.uploadPreview;
    const cutoff = this.sourceCutoff;
    if (this.saving || !preview?.payrollWorkbooks.length || !cutoff) return;

    this.saving = true;
    this.submitError = '';
    try {
      const form = new FormData();
      for (const workbook of preview.payrollWorkbooks) form.append(workbook.documentType, workbook.file);
      if (this.testing) {
        form.append('isTest', 'true');
      } else {
        for (const source of preview.attendance) {
          form.append(source.documentType === 'attendance' ? 'attendance' : 'attendanceAdjustments', source.file);
        }
      }
      await postToBackend<{ cutoffId: number }>(`/api/payroll/cutoffs/${cutoff.cutoffId}/workbooks/`, form,
        'Sign in with an admin or finance account to save payroll workbooks.');
      this.workbooksSaved.emit(`Payroll files saved for ${cutoff.detachment} · ${cutoff.period}.`);
    } catch (error) {
      this.submitError = error instanceof Error ? error.message : 'Could not save payroll workbooks.';
      return;
    } finally {
      this.saving = false;
      this.changes.markForCheck();
    }
    this.closeUploadModal();
  }

  async savePreviewAttendance(): Promise<void> {
    if (this.testing || !this.uploadPreview || this.uploadPreview.payrollWorkbooks.length) return;
    await this.saveAttendance();
  }

  private async saveAttendance(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    this.submitError = '';
    try {
      const files = this.uploadFileArray.controls.map(control => {
        const checked: CheckedAttendanceFile = control.value.fileContent;
        const form = new FormData();
        form.append('file', checked.file);
        if (control.value.fileType === 'attendance_adjustment') {
          const target = this.adjustmentTarget(control.value.adjustmentCutoffId);
          if (!target) throw new Error('Select a saved cutoff for the attendance adjustment.');
          form.append('type', 'attendance_adjustment');
          form.append('cutoffId', target.id);
        }
        return form;
      });
      let lastCutoffId: number | undefined;
      for (const form of files) {
        const saved = await postToBackend<{ cutoffId: number }>('/api/attendance/', form);
        lastCutoffId = saved.cutoffId;
      }
      this.isOpen = false;
      this.isSubmit.emit(true);
      this.dataUploadOutput.emit(this.upload);
      if (lastCutoffId !== undefined) {
        this.cutoffSaved.emit(lastCutoffId);
        if (this.allowPayrollDraft) {
          this.uploadPreview = null;
          this.resetFileRows();
        } else {
          await this.router.navigate(['/cutoff', lastCutoffId]);
        }
      }
    } catch (error) {
      this.submitError = error instanceof Error ? error.message : 'Upload failed.';
    } finally {
      this.saving = false;
      this.changes.markForCheck();
    }
  }

  private uploadCompatibilityError(): string {
    const types = this.uploadFileArray.controls.map(control => control.get('fileType')?.value);
    const payrollTypes = types.filter(type => type === 'expenses' || type === 'allowances');
    const attendanceSources = this.uploadFileArray.controls.filter(control => control.get('fileType')?.value === 'attendance');
    if (attendanceSources.length && payrollTypes.length) {
      const expenseRow = this.uploadFileArray.controls.find(control => control.get('fileType')?.value === 'expenses');
      const expense: CheckedPayrollWorkbook | null = expenseRow?.get('payrollWorkbook')?.value ?? null;
      const attendance: CheckedAttendanceFile | null = attendanceSources[0].get('fileContent')?.value ?? null;
      if (expense?.documentType === 'expenses' && expense.preview.layout === 'smco') {
        return 'The SMCO draft accepts the register and deductions. Upload its DTR to the attendance cutoff.';
      }
      if (attendance && !attendance.file.name.toLowerCase().endsWith('.xlsx')) {
        return 'Choose the Excel DTR workbook to attach attendance to the staff payroll draft.';
      }
    }
    const adjustmentMissingTarget = this.uploadFileArray.controls.some(control =>
      control.get('fileType')?.value === 'attendance_adjustment' &&
      !payrollTypes.length && !this.adjustmentTarget(control.get('adjustmentCutoffId')?.value),
    );
    return adjustmentMissingTarget ? 'Select a saved cutoff for each attendance adjustment.' : '';
  }

  validateInput() {
    if (this.checkingFiles) return;
    this.upload = { attendance: [], expense: [], allowance: [] };
    this.submitError = '';
    this.uploadValidationList = this.uploadFileArray.controls.map(control => {
      const type = control.get('fileType')?.value;
      if (type === 'expenses' || type === 'allowances') {
        const workbook: CheckedPayrollWorkbook | null = control.get('payrollWorkbook')?.value ?? null;
        if (!workbook || workbook.documentType !== type) {
          return { isShown: true, isAccepted: false, message: 'Choose and validate an Excel workbook.' };
        }
        return {
          isShown: true, isAccepted: true,
          message: `Validated ${workbook.preview.worksheets.length} worksheets.`,
        };
      }
      const adjustment = type === 'attendance_adjustment';
      if (!control.value.fileContent) {
        return { isShown: true, isAccepted: false, message: control.value.fileName ? 'File content is unavailable. Check the status below the filename.' : 'Choose a summary CSV or Excel workbook.' };
      }
      const { preview }: CheckedAttendanceFile = control.value.fileContent;
      if (!adjustment) this.upload.attendance.push(preview);
      return {
        isShown: true, isAccepted: true,
        message: `Validated ${preview.totalEmployees} employees.`,
        warnings: preview.warnings,
      };
    });
    this.isDisabledUpload = !this.uploadValidationList.length || this.uploadValidationList.some(item => !item.isAccepted);
  }

  async onExpenseFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
  
    if (!file) return;
  
    try {
      const result = await parseExpenseWorkbook(file);
  
      console.log('Parsed employees:', result.employees);
      console.log('Unmapped sheets:', result.unmappedSheets);
      console.log('Warnings:', result.warnings);
  
    } catch (error) {
      console.error('Expense parsing failed:', error);
    }
  }

  //Double date picker output listener
  startDateOutputListener(message:string){
    this.uploadFormGroup.controls['startDate'].setValue(message)
  }
  endDateOutputListener(message:string){
    this.uploadFormGroup.controls['endDate'].setValue(message)
  }

  get hasPayrollFiles(): boolean {
    return this.uploadFileArray.controls.some(control => {
      const type = control.get('fileType')?.value;
      return type === 'expenses' || type === 'allowances';
    });
  }

  get uploadActionLabel(): string {
    return this.testing && !this.hasPayrollFiles ? 'Preview upload' : 'Upload';
  }

  payrollWorkbookChecked(workbook: CheckedPayrollWorkbook | null, index: number): void {
    this.uploadFileArray.at(index).get('payrollWorkbook')?.setValue(workbook);
    this.uploadValidationList[index] = { isShown: false, isAccepted: false, message: '' };
    this.isDisabledUpload = true;
    this.changes.markForCheck();
  }

  //File box output listener
  fileContentOutputListener(message: string, i: number){
    this.isDisabledUpload = true;
    this.uploadValidationList[i] = { isShown: false, isAccepted: false, message: '' };
    this.uploadFileArray.at(i).get('fileContent')?.setValue(message);
    this.changes.markForCheck();
  }
  fileNameOutputListener(message:string, i:number){
    this.uploadFileArray.at(i).get('fileName')?.setValue(message)
  }

  fileBoxOutputListener(message: {fileName: string, fileContent: string}, i: number){
    debugger;
  }
}
