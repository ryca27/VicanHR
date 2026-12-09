import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AcceptedRowsModal } from './accepted-rows';

describe('AcceptedRowsModal', () => {
  let component: AcceptedRowsModal;
  let fixture: ComponentFixture<AcceptedRowsModal>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AcceptedRowsModal],
    }).compileComponents();

    fixture = TestBed.createComponent(AcceptedRowsModal);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
