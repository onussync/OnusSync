import type {
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from 'react';
import './ui.css';

export interface InputFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
}

export function InputField({ id, label, className = '', ...rest }: InputFieldProps) {
  return (
    <div className="sa-ui-field">
      {label && (
        <label htmlFor={id} className="sa-ui-field__label">
          {label}
        </label>
      )}
      <input id={id} className={`sa-input ${className}`.trim()} {...rest} />
    </div>
  );
}

export interface SelectFieldProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  children: ReactNode;
}

export function SelectField({ id, label, className = '', children, ...rest }: SelectFieldProps) {
  return (
    <div className="sa-ui-field">
      {label && (
        <label htmlFor={id} className="sa-ui-field__label">
          {label}
        </label>
      )}
      <select id={id} className={`sa-select ${className}`.trim()} {...rest}>
        {children}
      </select>
    </div>
  );
}

export interface CheckboxFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: ReactNode;
}

export function CheckboxField({ id, label, className = '', ...rest }: CheckboxFieldProps) {
  return (
    <label htmlFor={id} className={`sa-ui-checkbox ${className}`.trim()}>
      <input id={id} type="checkbox" {...rest} />
      <span>{label}</span>
    </label>
  );
}

export interface SearchInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label?: string;
  onClear?: () => void;
}

export function SearchInput({
  id,
  label,
  value,
  onClear,
  className = '',
  placeholder = 'Search...',
  ...rest
}: SearchInputProps) {
  const hasValue = typeof value === 'string' && value.length > 0;

  return (
    <div className="sa-ui-field">
      {label && (
        <label htmlFor={id} className="sa-ui-field__label">
          {label}
        </label>
      )}
      <div className="sa-ui-search-wrap">
        <span className="sa-ui-search-icon" aria-hidden="true">
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
        </span>
        <input
          id={id}
          type="search"
          className={`sa-input sa-ui-search-input ${className}`.trim()}
          value={value}
          placeholder={placeholder}
          {...rest}
        />
        {hasValue && onClear && (
          <button
            type="button"
            className="sa-ui-search-clear"
            aria-label="Clear search"
            onClick={onClear}
          >
            ✕
          </button>
        )}
      </div>
    </div>
  );
}
