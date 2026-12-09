import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PayslipComponent } from './payslip';

describe('PayslipComponent', () => {
  let component: PayslipComponent;
  let fixture: ComponentFixture<PayslipComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PayslipComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(PayslipComponent);
    fixture.componentRef.setInput('payslip', {
      employeeId: 'EXAMPLE', employeeName: 'Example, Employee', assignedPost: '', detachment: 'HQ',
      payrollPeriod: 'November 16–30, 2026', payDate: '',
      grossPay: 100, totalDeductions: 10, netPay: 90,
      itemized: { earnings: [{ label: 'Basic pay', amount: 100 }], deductions: [{ label: 'Withholding tax', amount: 10 }] },
    });
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
