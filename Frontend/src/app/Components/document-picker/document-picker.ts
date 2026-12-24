import { Component, input, output } from '@angular/core';

@Component({
  selector: 'app-document-picker',
  templateUrl: './document-picker.html',
  styleUrl: './document-picker.scss',
})
export class DocumentPicker {
  readonly id = input.required<string>();
  readonly fileName = input('');
  readonly label = input('Upload Document');
  readonly reading = input(false);
  readonly error = input('');
  readonly disabled = input(false);
  readonly accept = input('');
  readonly fileSelected = output<File | null>();

  protected selectFile(picker: HTMLInputElement): void {
    const file = picker.files?.[0] ?? null;
    picker.value = '';
    this.fileSelected.emit(file);
  }
}
