import { Component, computed, DestroyRef, inject, input, OnChanges, output, signal, SimpleChanges } from '@angular/core';
import { DocumentPicker } from '../../../../../Components/document-picker/document-picker';
import { postToBackend } from '../../../../../backend';
import type { CheckedPayrollWorkbook, PayrollWorkbookPreview, PayrollWorkbookType } from '../upload.models';

type PreviewState =
  | { status: 'idle' }
  | { status: 'loading'; fileName: string }
  | { status: 'error'; fileName: string; message: string }
  | { status: 'ready'; workbook: CheckedPayrollWorkbook };

@Component({
  selector: 'app-payroll-workbook-picker',
  imports: [DocumentPicker],
  templateUrl: './workbook-picker.html',
  styleUrl: './workbook-picker.scss',
})
export class PayrollWorkbookPicker implements OnChanges {
  readonly pickerId = input.required<string>();
  readonly documentType = input.required<PayrollWorkbookType>();
  readonly workbook = input<CheckedPayrollWorkbook | null>(null);
  readonly workbookChecked = output<CheckedPayrollWorkbook | null>();
  protected readonly state = signal<PreviewState>({ status: 'idle' });
  readonly reading = computed(() => this.state().status === 'loading');
  private readonly destroyRef = inject(DestroyRef);
  private selection = 0;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['documentType']) {
      this.selection++;
      const workbook = this.workbook();
      this.state.set(workbook?.documentType === this.documentType() ? { status: 'ready', workbook } : { status: 'idle' });
    }
  }

  protected async previewFile(file: File | null): Promise<void> {
    const selection = ++this.selection;
    this.workbookChecked.emit(null);
    if (!file) {
      this.state.set({ status: 'idle' });
      return;
    }
    const documentType = this.documentType();
    this.state.set({ status: 'loading', fileName: file.name });
    const form = new FormData();
    form.append('file', file);
    form.append('documentType', documentType);
    try {
      const preview = await postToBackend<PayrollWorkbookPreview>(
        '/api/payroll/workbooks/preview/', form,
        'Sign in with an admin or finance account to validate a payroll workbook.',
      );
      if (this.isCurrent(selection, documentType)) {
        const workbook = { file, documentType, preview };
        this.state.set({ status: 'ready', workbook });
        this.workbookChecked.emit(workbook);
      }
    } catch (error) {
      if (this.isCurrent(selection, documentType)) {
        this.state.set({
          status: 'error',
          fileName: file.name,
          message: error instanceof Error ? error.message : 'Could not validate the selected workbook.',
        });
      }
    }
  }

  private isCurrent(selection: number, documentType: PayrollWorkbookType): boolean {
    return !this.destroyRef.destroyed && selection === this.selection && this.documentType() === documentType;
  }
}
