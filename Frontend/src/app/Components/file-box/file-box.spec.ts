import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FileBoxComponent } from './file-box';

describe('FileBoxComponent', () => {
  let component: FileBoxComponent;
  let fixture: ComponentFixture<FileBoxComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [FileBoxComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(FileBoxComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
