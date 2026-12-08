import { of } from 'rxjs';
import { PayrollService } from './payroll.service';
import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { Payroll } from './payroll';

describe('Payroll', () => {
  let component: Payroll;
  let fixture: ComponentFixture<Payroll>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Payroll],
      providers: [provideRouter([]), { provide: PayrollService, useValue: { getDraftRecords: () => of([]) } }],
    }).compileComponents();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]));
    fixture = TestBed.createComponent(Payroll);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  afterEach(() => vi.restoreAllMocks());

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
