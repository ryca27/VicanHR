import { CurrencyPipe, DatePipe } from '@angular/common';
import { Component, computed, input, type OnInit, output, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ButtonComponent } from '../../../Components/button/button';
import { postToBackend } from '../../../backend';

export interface DraftOverrideChoice {
  group: 'earnings' | 'deductions';
  key: string;
  label: string;
  amount: string | null;
  addLine?: boolean;
}

export interface DraftOverrideRecord extends Omit<DraftOverrideChoice, 'amount'> {
  amount: string;
  previousAmount: string | null;
  note: string;
  userId: number;
  username: string;
  recordedAt: string;
}

export interface DraftEmployeeRow {
  registerRow: number;
  employeeName: string;
  employeeId?: string;
  detachment?: string;
  grossPay: string | null;
  totalDeductions: string | null;
  netPay: string | null;
  employeeType?: string;
  statutory?: {
    taxTreatment?: string;
    taxTreatmentSource?: string;
    withholdingTax: string;
    birComparison?: { withholdingTax: string } | null;
  };
  profileDailyRate?: string;
  breakdown: { earnings: DraftPayrollItem[]; deductions: DraftPayrollItem[] };
  sourceItems?: DraftPayrollItem[];
  overrideChoices?: DraftOverrideChoice[];
  amountOverrides?: DraftOverrideRecord[];
  attendanceCorrections?: { note: string; username: string; recordedAt: string }[];
  issues: { code: string; reason: string; action: string }[];
}

export interface DraftPayrollItem {
  category: string;
  label: string;
  amount: string | null;
}

@Component({
  selector: 'app-draft-amount-override',
  imports: [ButtonComponent, CurrencyPipe, DatePipe, ReactiveFormsModule],
  templateUrl: './draft-amount-override.html',
  styleUrl: './draft-amount-override.scss',
})
export class DraftAmountOverride implements OnInit {
  readonly draftId = input.required<number>();
  readonly registerRow = input.required<number>();
  readonly choices = input.required<readonly DraftOverrideChoice[]>();
  readonly history = input<readonly DraftOverrideRecord[]>([]);
  readonly finalized = input(false);
  readonly initialKey = input<string>();
  readonly additionalLine = input<DraftOverrideChoice>();
  readonly availableChoices = computed(() => {
    const additional = this.additionalLine();
    return additional ? [...this.choices(), additional] : this.choices();
  });
  readonly initialGroup = input<DraftOverrideChoice['group']>('deductions');
  readonly expanded = input(false);
  readonly blocked = input(false);
  readonly initiallyOpen = signal(false);
  readonly saved = output<DraftEmployeeRow>();
  readonly savingChange = output<boolean>();
  readonly saving = signal(false);
  readonly error = signal('');
  readonly form = new FormGroup({
    line: new FormControl<number | null>(null, Validators.required),
    amount: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.pattern(/^-?\d{1,10}(\.\d{1,2})?$/)] }),
    note: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(1000)] }),
  });

  ngOnInit(): void {
    const key = this.initialKey();
    const index = key ? this.availableChoices().findIndex(choice => choice.group === this.initialGroup() && choice.key === key) : -1;
    if (index >= 0) {
      this.form.controls.line.setValue(index);
      this.selectLine();
      this.initiallyOpen.set(true);
    }
  }

  selectLine(): void {
    const choice = this.selectedLine();
    this.form.controls.amount.setValue(choice?.amount ?? '');
    this.error.set('');
  }

  selectedLine(): DraftOverrideChoice | undefined {
    const index = this.form.controls.line.value;
    return index === null ? undefined : this.availableChoices()[index];
  }

  async apply(): Promise<void> {
    const choice = this.selectedLine();
    const { amount, note } = this.form.getRawValue();
    if (this.saving() || this.blocked() || this.finalized() || this.form.invalid || !choice || !note.trim()) return;
    this.saving.set(true);
    this.savingChange.emit(true);
    this.error.set('');
    try {
      const { employee } = await postToBackend<{ employee: DraftEmployeeRow }>(`/api/payroll/drafts/${this.draftId()}/amount-overrides/`, {
        registerRow: this.registerRow(), revision: this.history().length, group: choice.group,
        key: choice.key, amount, note: note.trim(),
        ...(choice.addLine ? { addLine: true } : {}),
      }, 'Sign in with a Finance or Admin account to override a payroll amount.');
      this.form.reset();
      this.saved.emit(employee);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Could not save the override.');
    } finally {
      this.saving.set(false);
      this.savingChange.emit(false);
    }
  }
}
