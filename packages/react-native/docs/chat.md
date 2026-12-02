# Chat integration

## Hook: `useOnusChat`

```tsx
function Chat() {
  const chat = useOnusChat();           // resumes the latest open conversation

  return (
    <>
      {chat.isLoadingHistory && <Spinner />}
      <FlatList
        data={chat.messages}
        keyExtractor={(m) => m.localId}
        renderItem={({ item }) => <Bubble message={item} onRetry={() => chat.retry(item.localId)} />}
        ListFooterComponent={chat.isAssistantTyping ? <Typing /> : undefined}
      />
      {chat.error && <Banner text={chat.error.message} onPress={chat.clearError} />}
      <Composer onSend={(text) => chat.send(text)} disabled={chat.mode === 'closed'} />
    </>
  );
}
```

| Field | Meaning |
| --- | --- |
| `messages` | Server messages plus local `sending`/`failed` ones, ordered. `status`: `sent`, `sending`, `failed`. |
| `isLoadingHistory`, `isLoadingMore`, `hasMoreHistory`, `loadMoreHistory()` | History loads in pages up to `maxInitialMessages` (default 200); `loadMoreHistory` continues. |
| `isSending`, `isAssistantTyping` | Typing/loading indicators. The answer arrives with the send response. |
| `mode` | `ai`, `human` (a team member is or will be replying), `closed`. |
| `send(text, {consent}?)` | Resolves `true` if stored, `false` if it failed (the message stays, marked `failed`). Never throws. |
| `retry(localId)` | Re-sends a failed message with its **original idempotency key**. |
| `requestHuman(reason?)`, `returnToAi()` | Handoff and return. |
| `startNewConversation()` | Forget the current one locally; the next send creates a new one. |
| `error`, `clearError()` | Last non-message error. |

Options: `conversationId`, `resumeLatest` (default true), `pageSize` (1–100), `maxInitialMessages`, `pollIntervalMs` (default 5000, 0 disables).

Conversations are created on the first send, not on mount, so opening the screen does not use up the plan.

## Idempotent sends

Every send carries an `Idempotency-Key`. If a response is lost, the automatic retry (or your `retry()`) reuses the key and the server returns the stored result with `idempotentReplay: true`: one AI call, one quota charge, one message. Sends are serialized so replies keep their order.

## Human handoff

`requestHuman()` moves the conversation to `human`; the assistant stops answering, and the customer's messages are stored for the team. While in `human` mode the hook polls for operator replies (`pollIntervalMs`). For background notifications when the app is closed or backgrounded, use `useOnusPush` / `client.push` ([push-notifications.md](push-notifications.md)).

### Return-to-AI limitations

`returnToAi()` calls `POST /conversations/:id/handoff/return-to-ai` to hand control back to the AI assistant. Whether a conversation can return to AI depends on the backend's handoff state machine (for example, once a human agent has accepted a handoff, returning to AI or terminating the accepted handoff may be restricted by the server with `CONFLICT`, and there is no separate accepted-handoff termination API in the SDK).

## Client API (no React)

```ts
const client = new OnusSyncClient(config);
await client.initialize();
const c = await client.conversations.create();
const r = await client.conversations.sendMessage(c.id, 'Hello');         // r.assistantMessage?.content
const page = await client.conversations.listMessages(c.id, { afterSequence: 0, limit: 50 });
const list = await client.conversations.list({ limit: 20 });               // newest first, cursor pagination
await client.conversations.requestHandoff(c.id, 'Billing question');
await client.conversations.returnToAi(c.id);
```

Limits enforced by the server and surfaced as errors: message length (4000), per-conversation message cap (`MESSAGE_LIMIT_REACHED`), plan AI limits (`PLAN_LIMIT_REACHED`), rate limits (`RATE_LIMITED`). The SDK never counts usage itself.
