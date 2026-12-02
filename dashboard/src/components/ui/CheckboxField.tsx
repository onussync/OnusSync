import type { InputHTMLAttributes, ReactNode } from 'react';
import { cn } from '../../utils/cn';
import './CheckboxField.css';

export interface CheckboxFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: ReactNode;
  description?: string;
}

export function CheckboxField({
  id,
  label,
  description,
  className,
  ...rest
}: CheckboxFieldProps) {
  return (
    <label htmlFor={id} className={cn('ui-checkbox', className)}>
      <input id={id} type="checkbox" className="ui-checkbox__input" {...rest} />
      <span className="ui-checkbox__copy">
        <span className="ui-checkbox__label">{label}</span>
        {description && <span className="ui-checkbox__description">{description}</span>}
      </span>
    </label>
  );
}
