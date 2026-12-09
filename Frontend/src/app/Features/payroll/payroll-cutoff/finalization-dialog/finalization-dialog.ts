import { AfterViewInit, Component, ElementRef, input, output, viewChild } from '@angular/core';

export interface FinalizationResult {
  kind: 'success' | 'error';
  title: string;
  message: string;
}

@Component({
  selector: 'app-payroll-finalization-dialog',
  templateUrl: './finalization-dialog.html',
  styleUrl: './finalization-dialog.scss',
})
export class FinalizationDialog implements AfterViewInit {
  readonly title = input.required<string>();
  readonly description = input.required<string>();
  readonly confirmLabel = input.required<string>();
  readonly result = input<FinalizationResult | null>(null);
  readonly busy = input(false);
  readonly confirmed = output<void>();
  readonly dismissed = output<void>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  ngAfterViewInit(): void {
    this.dialog().nativeElement.showModal();
  }

  dismiss(event?: Event): void {
    event?.preventDefault();
    if (this.busy()) return;
    this.dialog().nativeElement.close();
    this.dismissed.emit();
  }
}
