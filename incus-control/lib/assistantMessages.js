// Canonical, provider-agnostic message/content-block shape used internally by
// routes/assistant.js's runChatLoop for the lifetime of a single HTTP request.
// This is NEVER what the client sends or receives — the client only ever
// sees/sends the flat `{role, content:string}[]` shape it always has; the
// read-tool round-trips this shape supports are purely ephemeral within one
// request (never persisted), so introducing a richer shape here has zero
// effect on the client contract.
//
// Message = { role: 'user'|'assistant', content: ContentBlock[] }
// ContentBlock =
//   | { type: 'text', text }
//   | { type: 'tool_use', id, name, input }
//   | { type: 'tool_result', toolUseId, toolName, content }
//
// Modeled closely on Anthropic's own content-block array, since that's the
// smallest transformation for that provider and the most explicit shape to
// translate the other two providers' wire formats into.

export function textMessage(role, text) {
  return { role, content: [{ type: 'text', text }] };
}

export function extractText(message) {
  return (message.content || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');
}

// At most one tool call is ever acted on per round — if a provider response
// somehow contains more than one tool_use block, take the first and ignore
// the rest. This is a deliberate simplification preserving the "at most one
// directive per reply" semantics the fenced-block protocol already had, not
// an oversight: nothing in the system prompt asks a model to make parallel
// tool calls.
export function extractToolUse(message) {
  return (message.content || []).find((b) => b.type === 'tool_use') || null;
}
