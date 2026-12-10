import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MultiSelectBox } from './multi-select-box';

describe('MultiSelectBox', () => {
  let component: MultiSelectBox;
  let fixture: ComponentFixture<MultiSelectBox>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MultiSelectBox],
    }).compileComponents();

    fixture = TestBed.createComponent(MultiSelectBox);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
