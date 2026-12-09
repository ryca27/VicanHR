import { Component, Input, Output, EventEmitter } from '@angular/core';
import { NgClass } from '@angular/common';
import { postToBackend } from '../../backend';
import type { AttendanceParseResult } from '../../Features/payroll/modals/upload/upload.models';

export interface CheckedAttendanceFile {
  file: File;
  preview: AttendanceParseResult;
}
// import { ChangeDetectorRef, inject, Component, Input, Output, EventEmitter } from '@angular/core';
import { DocumentPicker } from '../document-picker/document-picker';

@Component({
  imports: [DocumentPicker, NgClass],
  selector: 'app-file-box',
  templateUrl: './file-box.html',
})
export class FileBoxComponent {
  @Input() isDisabled: boolean = false;
  @Input() id: number = 0;
  @Output() fileBoxOutput: EventEmitter<{fileName: string, fileContent:string}> = new EventEmitter<{fileName: string, fileContent:string}>();
  fileName: string = '';
  hasFile: boolean = false;
  fileContent: string = '';


  onFileSelected(event: any): void {
    let fileOutput = {fileName: '', fileContent: ''};
    const file: File = event.target.files[0];
    if (file) {
      this.fileName = file.name
      fileOutput.fileName = file.name;
      this.hasFile = true;
      // this.fileNameOutput.emit(this.fileName)
    } else {
      this.fileName = '';
      fileOutput.fileName = '';
      this.hasFile = false;
      // this.fileNameOutput.emit('')
    }
    const element = event.currentTarget as HTMLInputElement;
    let fileList: FileList | null = element.files;
    
    if (fileList && fileList.length > 0) {
      const file = fileList[0];
      const reader = new FileReader();

      // Define what happens once the file reading is done
      reader.onload = (e) => {
        this.fileContent = reader.result as string;
        fileOutput.fileContent = reader.result as string;
        this.fileBoxOutput.emit(fileOutput)
        // this.fileContentOutput.emit(this.fileContent);
      };

      // Read the file as plain text
      reader.readAsText(file);
  // @Output() fileNameOutput: EventEmitter<string> = new EventEmitter<string>();
  // @Output() fileContentOutput = new EventEmitter<CheckedAttendanceFile | null>();
  // @Input() fileName = '';


  // private changes = inject(ChangeDetectorRef);
  // readError = '';
  // reading = false;
  // private selection = 0;
  // async onFileSelected(file: File | null): Promise<void> {
  //   const selection = ++this.selection;
  //   this.fileName = file?.name ?? '';
  //   this.readError = '';
  //   this.reading = !!file;
  //   this.fileNameOutput.emit(this.fileName);
  //   this.fileContentOutput.emit(null);
  //   if (!file) return;
  //   try {
  //     const form = new FormData();
  //     form.append('file', file);
  //     const result = await postToBackend<Omit<AttendanceParseResult, 'errors' | 'validationError'>>('/api/attendance/preview/', form);
  //     const preview: AttendanceParseResult = { ...result, errors: [], validationError: '' };
  //     if (selection === this.selection) this.fileContentOutput.emit({ file, preview });
  //   } catch (error) {
  //     if (selection === this.selection) {
  //       this.readError = error instanceof Error ? error.message : 'Could not read the selected file.';
  //     }
  //   } finally {
  //     if (selection === this.selection) this.reading = false;
  //     this.changes.markForCheck();
  //   }
    }
  }
}
