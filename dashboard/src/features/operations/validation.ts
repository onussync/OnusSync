export function validateLeadDraft(input: {
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  consentGranted: boolean;
  consentText: string;
}): string | null {
  if (!input.consentGranted) {
    return 'Explicit customer consent must be checked before capturing a lead.';
  }
  if (!input.consentText.trim()) {
    return 'Consent statement is required.';
  }
  if (!input.contactName.trim()) {
    return 'Contact name is required.';
  }
  if (!input.contactEmail.trim() && !input.contactPhone.trim()) {
    return 'Provide at least an email address or a phone number.';
  }
  return null;
}

export function validateResourceDraft(input: { name: string; serviceType: string }): string | null {
  if (!input.name.trim()) return 'Resource name is required.';
  if (!input.serviceType.trim()) return 'Service type is required.';
  return null;
}

export function validateSlotDraft(input: {
  resourceId: string;
  startsAt: string;
  endsAt: string;
  capacity: number;
}): string | null {
  if (!input.resourceId) return 'Select an appointment resource.';
  const start = new Date(input.startsAt);
  const end = new Date(input.endsAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return 'Valid start and end timestamps are required.';
  }
  if (end.getTime() <= start.getTime()) {
    return 'End time must be after start time.';
  }
  if (!Number.isInteger(input.capacity) || input.capacity < 1 || input.capacity > 100) {
    return 'Capacity must be between 1 and 100.';
  }
  return null;
}

export function validateBookingDraft(input: {
  slotId: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  consentGranted: boolean;
}): string | null {
  if (!input.slotId) return 'Select an available slot.';
  if (!input.consentGranted) {
    return 'Explicit customer consent must be checked before submitting a pending booking request.';
  }
  if (!input.customerName.trim()) return 'Customer name is required.';
  if (!input.customerEmail.trim() && !input.customerPhone.trim()) {
    return 'Provide at least an email address or a phone number.';
  }
  return null;
}

