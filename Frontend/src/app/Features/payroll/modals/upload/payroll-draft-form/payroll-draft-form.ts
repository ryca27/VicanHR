import { Component, computed, input, type OnInit, output, signal } from '@angular/core';
import { DocumentPicker } from '../../../../../Components/document-picker/document-picker';
import type { PayrollDraftFileField, PayrollDraftFiles, SavedPayrollCutoff } from '../upload.models';

interface DraftField {
  key: PayrollDraftFileField;
  label: string;
  accept: string;
}

const REGISTER_FIELDS: readonly DraftField[] = [
  { key: 'register', label: 'Payroll register', accept: '.xlsx' },
  { key: 'deductions', label: 'Deductions workbook', accept: '.xlsx' },
];
const STAFF_FIELDS: readonly DraftField[] = [
  { key: 'staffDtr', label: 'Staff DTR', accept: '.xlsx' },
  { key: 'staffAllowances', label: 'Staff allowances and refunds', accept: '.xlsx' },
  { key: 'employeeProfiles', label: 'Employee payroll profile', accept: '.xlsx' },
];

@Component({
  selector: 'app-payroll-draft-form',
  imports: [DocumentPicker],
  templateUrl: './payroll-draft-form.html',
  styleUrl: './payroll-draft-form.scss',
})
export class PayrollDraftForm implements OnInit {
  readonly staffPayroll = input.required<boolean>();
  readonly initialSavedStaffInputs = input(false);
  readonly cutoffId = input.required<string>();
  readonly cutoffs = input.required<SavedPayrollCutoff[]>();
  readonly attachedFiles = input<PayrollDraftFiles>({});
  readonly saving = input(false);
  readonly error = input('');
  readonly staffPayrollChange = output<boolean>();
  readonly cutoffSelected = output<string>();
  readonly draftSubmitted = output<PayrollDraftFiles>();
  readonly cancelled = output<void>();

  protected readonly files = signal<PayrollDraftFiles>({});
  protected readonly useSavedStaffInputs = signal(false);
  protected readonly requiredFields = computed(() =>
    this.useSavedStaffInputs()
      ? [{ key: 'staffCalculationInputs', label: 'Approved staff inputs', accept: '.json,application/json' }] satisfies DraftField[]
      : this.staffPayroll() ? [...REGISTER_FIELDS, ...STAFF_FIELDS] : REGISTER_FIELDS,
  );
  private readonly savedFiles = computed(() =>
    this.cutoffs().find(cutoff => String(cutoff.cutoffId) === this.cutoffId())?.payrollWorkbooks ?? [],
  );
  protected readonly missingFiles = computed(() => this.requiredFields().filter(field => !this.fileName(field.key)));
  protected readonly submitted = signal(false);

  ngOnInit(): void {
    this.useSavedStaffInputs.set(this.initialSavedStaffInputs());
  }

  protected fileName(field: PayrollDraftFileField): string {
    const local = this.files()[field] ?? this.attachedFiles()[field];
    if (local) return local.name;
    if (field === 'deductions' || field === 'staffAllowances') {
      const type = field === 'deductions' ? 'expenses' : 'allowances';
      return this.savedFiles().find(file => file.documentType === type)?.filename ?? '';
    }
    return '';
  }

  protected setFile(field: PayrollDraftFileField, file: File | null): void {
    this.files.update(files => ({ ...files, [field]: file ?? undefined }));
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.submitted.set(true);
    if (this.saving() || this.missingFiles().length) return;
    const { staffCalculationInputs, ...legacyFiles } = this.files();
    if (this.useSavedStaffInputs()) {
      if (this.cutoffId()) this.draftSubmitted.emit({ staffCalculationInputs });
    } else {
      this.draftSubmitted.emit(legacyFiles);
    }
  }
}
