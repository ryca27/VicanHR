import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TableTabComponent } from './table-tab';

describe('TableTabComponent', () => {
  let component: TableTabComponent;
  let fixture: ComponentFixture<TableTabComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TableTabComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(TableTabComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
