import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { HeaderLink } from './header-link';

describe('HeaderLink', () => {
  let component: HeaderLink;
  let fixture: ComponentFixture<HeaderLink>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HeaderLink],
      providers: [provideRouter([])],
    }).compileComponents();

    fixture = TestBed.createComponent(HeaderLink);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
