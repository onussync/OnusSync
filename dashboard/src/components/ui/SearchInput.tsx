import type { InputHTMLAttributes } from 'react';
import { cn } from '../../utils/cn';
import { Icon } from './Icons';
import './SearchInput.css';

export interface SearchInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label?: string;
  onClear?: () => void;
}

export function SearchInput({
  id,
  label,
  value,
  onClear,
  className,
  placeholder = 'Search…',
  ...rest
}: SearchInputProps) {
  const hasValue = typeof value === 'string' && value.length > 0;

  return (
    <div className={cn('ui-search', className)}>
      {label && (
        <label htmlFor={id} className="ui-search__label">
          {label}
        </label>
      )}
      <div className="ui-search__wrap">
        <span className="ui-search__icon" aria-hidden="true">
          <svg
            width="15"
            height="15"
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
          className="ui-search__input"
          value={value}
          placeholder={placeholder}
          {...rest}
        />
        {hasValue && onClear && (
          <button
            type="button"
            className="ui-search__clear"
            aria-label="Clear search"
            onClick={onClear}
          >
            <Icon name="close" size={13} />
          </button>
        )}
      </div>
    </div>
  );
}
