import { HttpErrorResponse } from '@angular/common/http';
import { CurrencyPipe } from '@angular/common';
import { Component, effect, inject, input, signal } from '@angular/core';
import { PayrollService } from '../payroll.service';
import type { CutoffPayrollWorkbooks } from '../payroll.model';

@Component({
  selector: 'app-cutoff-workbooks',
  imports: [CurrencyPipe],
  templateUrl: './cutoff-workbooks.html',
  styleUrl: '../saved-attendance/saved-attendance.scss',
})
export class CutoffWorkbooks {
  readonly cutoffId = input.required<string>();
  readonly testing = input(false);
  protected readonly result = signal<CutoffPayrollWorkbooks | null>(null);
  protected readonly error = signal('');
  private readonly retryNumber = signal(0);
  private readonly payroll = inject(PayrollService);

  constructor() {
    effect(onCleanup => {
      this.retryNumber();
      this.result.set(null);
      this.error.set('');
      const request = this.payroll.getCutoffWorkbooks(this.cutoffId(), this.testing()).subscribe({
        next: result => this.result.set(result),
        error: (error: unknown) => this.error.set(error instanceof HttpErrorResponse && [401, 403].includes(error.status)
          ? 'Sign in as Admin or Finance to view this cutoff’s payroll items.'
          : 'Could not load the saved deductions and allowances.'),
      });
      onCleanup(() => request.unsubscribe());
    });
  }

  protected retry(): void {
    this.retryNumber.update(number => number + 1);
  }
}
