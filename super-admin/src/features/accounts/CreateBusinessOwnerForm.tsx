import { useState, type FormEvent } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import { createPlatformBusinessAccount } from '../../services/platform-api.ts';

interface CreateBusinessOwnerFormProps {
  onCreated: (businessId: string, message: string) => void;
  onCancel: () => void;
}

export function CreateBusinessOwnerForm({ onCreated, onCancel }: CreateBusinessOwnerFormProps) {
  const [businessName, setBusinessName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const result = await createPlatformBusinessAccount({ businessName, ownerName, ownerEmail });
      onCreated(result.business.id, result.deliveryConfigured
        ? `Business created and owner invitation emailed to ${result.owner.email}.`
        : 'Business created. Invitation email could not be delivered; configure email delivery, then resend it from business details.');
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : 'Unable to create this business account.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="sa-card" aria-label="Create business and owner account">
      <div className="sa-toolbar" style={{ justifyContent: 'space-between' }}>
        <div><h3 style={{ margin: 0 }}>Create business and owner</h3><p className="sa-stat-sub">The owner sets their password through a secure invitation. Super Admin never handles passwords.</p></div>
        <button type="button" className="sa-btn" onClick={onCancel}>Close</button>
      </div>
      {error && <div className="sa-alert error" role="alert">{error}</div>}
      <form onSubmit={(event) => void submit(event)} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))', gap: 12 }}>
        <label className="sa-field">Business name<input className="sa-input" required maxLength={160} value={businessName} onChange={(event) => setBusinessName(event.target.value)} disabled={saving} /></label>
        <label className="sa-field">Owner name<input className="sa-input" required maxLength={120} value={ownerName} onChange={(event) => setOwnerName(event.target.value)} disabled={saving} /></label>
        <label className="sa-field">Owner email<input className="sa-input" required type="email" maxLength={254} value={ownerEmail} onChange={(event) => setOwnerEmail(event.target.value)} disabled={saving} /></label>
        <div style={{ display: 'flex', alignItems: 'end' }}><button type="submit" className="sa-btn primary" disabled={saving}>{saving ? 'Creating…' : 'Create business'}</button></div>
      </form>
    </section>
  );
}
