import { payrollCutoffEmployees } from '../../payroll-cutoff/payroll-cutoff-constants';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EditPayroll } from './edit-payroll';

describe('EditPayroll', () => {
  let component: EditPayroll;
  let fixture: ComponentFixture<EditPayroll>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EditPayroll],
    }).compileComponents();

    fixture = TestBed.createComponent(EditPayroll);
    fixture.componentRef.setInput('employeePayroll', payrollCutoffEmployees[0]);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
