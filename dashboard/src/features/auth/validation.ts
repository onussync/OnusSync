import type { LoginInput, RegisterInput } from './types';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+$/;
const MIN_REGISTER_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 128;

export interface LoginFormErrors {
  email?: string;
  password?: string;
}

export function validateLoginForm(values: LoginInput): {
  valid: boolean;
  normalized: LoginInput;
  errors: LoginFormErrors;
} {
  const errors: LoginFormErrors = {};
  const email = values.email.trim().toLowerCase();

  if (email.length === 0) {
    errors.email = 'Email address is required.';
  } else if (email.length < 3 || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    errors.email = 'Enter a valid email address.';
  }

  if (values.password.length === 0) {
    errors.password = 'Password is required.';
  } else if (values.password.length > MAX_PASSWORD_LENGTH) {
    errors.password = 'Password must be at most 128 characters.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    normalized: { email, password: values.password },
    errors,
  };
}

export interface RegisterFormErrors {
  email?: string;
  displayName?: string;
  businessName?: string;
  password?: string;
}

export function validateRegisterForm(values: RegisterInput): {
  valid: boolean;
  normalized: RegisterInput;
  errors: RegisterFormErrors;
} {
  const errors: RegisterFormErrors = {};
  const email = values.email.trim().toLowerCase();
  const displayName = values.displayName.trim();
  const businessName = values.businessName.trim();

  if (email.length === 0) {
    errors.email = 'Email address is required.';
  } else if (email.length < 3 || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    errors.email = 'Enter a valid email address.';
  }

  if (displayName.length === 0) {
    errors.displayName = 'Your name is required.';
  } else if (displayName.length > 120) {
    errors.displayName = 'Name must be at most 120 characters.';
  }

  if (businessName.length === 0) {
    errors.businessName = 'Business name is required.';
  } else if (businessName.length > 160) {
    errors.businessName = 'Business name must be at most 160 characters.';
  }

  if (values.password.length < MIN_REGISTER_PASSWORD_LENGTH) {
    errors.password = `Password must be at least ${MIN_REGISTER_PASSWORD_LENGTH} characters.`;
  } else if (values.password.length > MAX_PASSWORD_LENGTH) {
    errors.password = 'Password must be at most 128 characters.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    normalized: {
      email,
      displayName,
      businessName,
      password: values.password,
      timezone: values.timezone,
    },
    errors,
  };
}

