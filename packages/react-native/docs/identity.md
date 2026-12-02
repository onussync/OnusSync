# Identity integration

Customers are anonymous by default. To keep one history across a customer's devices, link the device to a **verified** customer. Server behavior is specified in [`docs/MOBILE_CUSTOMER_IDENTITY.md`](../../../docs/MOBILE_CUSTOMER_IDENTITY.md).

The trust model: the app cannot claim a customer ID. Your **backend** authenticates the customer, then signs a short-lived assertion that OnusSync verifies against a public key you registered. The SDK only carries a nonce one way and the signed assertion back.

```tsx
const { linkCustomer, logout, isIdentified } = useOnusSync();

// After the customer logs in to YOUR app:
await linkCustomer(async ({ nonce }) => {
  const res = await fetch('https://your-backend.com/onussync/identity', {
    method: 'POST',
    headers: { Authorization: `Bearer ${yourCustomerSessionToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ nonce }),
  });
  if (!res.ok) throw new Error('not logged in');
  return (await res.json()).assertion;          // compact JWT signed by your backend
});

// When the customer logs out of your app:
await logout();                                   // unlinks, revokes the session, clears tokens
```

Your backend endpoint must sign for the customer authenticated **in that request** only, using the nonce the app just received (see the Node example in the identity doc). Use an opaque customer ID, never an email address.

## Behavior

- `linkCustomer` → `{ mergedWithExistingCustomer, movedConversations, alreadyLinked }`. Anonymous history on the device moves to the customer. `useOnusChat` reloads automatically, so a second device shows the same conversations.
- Linking the same customer again is a no-op (`alreadyLinked`). Linking a different customer while linked fails with `IDENTITY_ALREADY_LINKED`; unlink first.
- `unlinkCustomer()` / `logout()` give the device a fresh anonymous identity; the customer's history stays with the customer.
- Errors: `IDENTITY_PROVIDER_FAILED` (your callback threw or returned junk; its message is not forwarded), `IDENTITY_ASSERTION_REJECTED`, `IDENTITY_NONCE_INVALID` (expired, used, or issued to another device), `IDENTITY_ALREADY_LINKED`.
- An assertion works once, on the device whose nonce it carries; a stolen assertion cannot link another device.

## Do not

- Do not ship the identity private key in the app. It belongs on your backend only.
- Do not log assertions or nonces.
