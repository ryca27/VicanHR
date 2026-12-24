import { Component, input, output } from '@angular/core';

@Component({
  selector: 'app-payroll-upload-trigger',
  template: `
    <button type="button" [class.floating]="floating()" [attr.aria-label]="label()" [title]="label()"
      (click)="opened.emit()">
      <img src="assets/plus-icon.png" alt="">
    </button>
  `,
  styles: `
    button {
      display: grid;
      place-items: center;
      inline-size: 2.5rem;
      block-size: 2.5rem;
      padding: .25rem;
      border: 0;
      border-radius: 50%;
      background: #1274b4;
      cursor: pointer;
    }
    button.floating {
      position: fixed;
      right: 5%;
      bottom: 5%;
      z-index: 20;
      inline-size: 3.75rem;
      block-size: 3.75rem;
    }
    img { width: 100%; }
    button:focus-visible { outline: 2px solid #174f83; outline-offset: 3px; }
  `,
})
export class PayrollUploadTrigger {
  readonly label = input('Upload files');
  readonly floating = input(false);
  readonly opened = output<void>();
}
