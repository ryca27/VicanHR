
import {
  Component,
  ElementRef,
  HostListener,
  Input,
  forwardRef,
  inject
} from '@angular/core';

import { CommonModule } from '@angular/common';

import {
  ControlValueAccessor,
  NG_VALUE_ACCESSOR
} from '@angular/forms';

export interface MultiSelectOption {
  label: string;
  value: string;
}

@Component({
  selector: 'app-multi-select-box',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './multi-select-box.html',
  styleUrl: './multi-select-box.scss',
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => MultiSelectBoxComponent),
      multi: true
    }
  ]
})
export class MultiSelectBoxComponent implements ControlValueAccessor {

  @Input() label = '';
  @Input() placeholder = 'Select options';
  @Input() searchPlaceholder = 'Search...';
  @Input() options: MultiSelectOption[] = [];

  private elementRef = inject(ElementRef);

  isOpen = false;
  isDisabled = false;

  searchText = '';
  selectedValues: string[] = [];

  private onChange: (value: string[]) => void = () => {};
  private onTouched: () => void = () => {};

  get filteredOptions(): MultiSelectOption[] {
    const keyword = this.searchText.trim().toLowerCase();

    if (!keyword) {
      return this.options;
    }

    return this.options.filter(option =>
      option.label.toLowerCase().includes(keyword) ||
      option.value.toLowerCase().includes(keyword)
    );
  }

  get selectedOptions(): MultiSelectOption[] {
    return this.options.filter(option =>
      this.selectedValues.includes(option.value)
    );
  }

  get selectedCount(): number {
    return this.selectedValues.length;
  }

  toggleDropdown(): void {
    if (this.isDisabled) return;

    this.isOpen = !this.isOpen;

    if (!this.isOpen) {
      this.onTouched();
    }
  }

  updateSearch(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.searchText = input.value;
  }

  toggleOption(value: string): void {
    if (this.isDisabled) return;

    if (this.selectedValues.includes(value)) {
      this.selectedValues = this.selectedValues.filter(
        selected => selected !== value
      );
    } else {
      this.selectedValues = [
        ...this.selectedValues,
        value
      ];
    }

    this.onChange([...this.selectedValues]);
    this.onTouched();
  }

  removeOption(value: string, event?: Event): void {
    event?.stopPropagation();

    if (this.isDisabled) return;

    this.selectedValues = this.selectedValues.filter(
      selected => selected !== value
    );

    this.onChange([...this.selectedValues]);
    this.onTouched();
  }

  clearAll(event?: Event): void {
    event?.stopPropagation();

    if (this.isDisabled) return;

    this.selectedValues = [];

    this.onChange([]);
    this.onTouched();
  }

  isSelected(value: string): boolean {
    return this.selectedValues.includes(value);
  }

  closeDropdown(): void {
    this.isOpen = false;
    this.onTouched();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (
      this.isOpen &&
      !this.elementRef.nativeElement.contains(event.target)
    ) {
      this.closeDropdown();
    }
  }

  @HostListener('keydown.escape', ['$event'])
  onEscape(event: Event): void {
    if (this.isOpen) {
      event.preventDefault();
      this.closeDropdown();
    }
  }

  // Reactive Forms integration

  writeValue(value: string[] | null): void {
    this.selectedValues = Array.isArray(value) ? [...value] : [];
  }

  registerOnChange(fn: (value: string[]) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.isDisabled = isDisabled;

    if (isDisabled) {
      this.isOpen = false;
    }
  }
}
