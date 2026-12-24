import { postToBackend } from '../../backend';
import type { AttendanceParseResult } from '../../Features/payroll/modals/upload/upload.models';

export interface CheckedAttendanceFile {
  file: File;
  preview: AttendanceParseResult;
}
import { ChangeDetectorRef, inject, Component, Input, Output, EventEmitter } from '@angular/core';
import { DocumentPicker } from '../document-picker/document-picker';

@Component({
  imports: [DocumentPicker],
  selector: 'app-file-box',
  templateUrl: './file-box.html',
})
export class FileBoxComponent {
  @Input() isDisabled: boolean = false;
  @Input() id: number = 0;
  @Output() fileNameOutput: EventEmitter<string> = new EventEmitter<string>();
  @Output() fileContentOutput = new EventEmitter<CheckedAttendanceFile | null>();
  @Input() fileName = '';


  private changes = inject(ChangeDetectorRef);
  readError = '';
  reading = false;
  private selection = 0;
  async onFileSelected(file: File | null): Promise<void> {
    const selection = ++this.selection;
    this.fileName = file?.name ?? '';
    this.readError = '';
    this.reading = !!file;
    this.fileNameOutput.emit(this.fileName);
    this.fileContentOutput.emit(null);
    if (!file) return;
    try {
      const form = new FormData();
      form.append('file', file);
      const result = await postToBackend<Omit<AttendanceParseResult, 'errors' | 'validationError'>>('/api/attendance/preview/', form);
      const preview: AttendanceParseResult = { ...result, errors: [], validationError: '' };
      if (selection === this.selection) this.fileContentOutput.emit({ file, preview });
    } catch (error) {
      if (selection === this.selection) {
        this.readError = error instanceof Error ? error.message : 'Could not read the selected file.';
      }
    } finally {
      if (selection === this.selection) this.reading = false;
      this.changes.markForCheck();
    }
  }
}
