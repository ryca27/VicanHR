import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DoubleDatePickerComponent } from './double-date-picker';

describe('DoubleDatePickerComponent', () => {
  let component: DoubleDatePickerComponent;
  let fixture: ComponentFixture<DoubleDatePickerComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DoubleDatePickerComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(DoubleDatePickerComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
