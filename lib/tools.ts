import type { ToolDef } from './llm';

// The model never passes IDs: the server binds every call to the current conversation.
// Schemas are kept simple on purpose (no min/max keywords, no empty "properties") because
// some free providers reject richer JSON Schema. The server validates and clamps values anyway.
const fn = (name: string, description: string, parameters?: Record<string, unknown>): ToolDef => ({
  type: 'function',
  function: parameters ? { name, description, parameters } : { name, description },
});

const obj = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'object',
  properties,
  required,
});

export const tools: ToolDef[] = [
  fn('get_cart', 'Get the abandoned cart, total in cents, the customer past order count, and any risk signals.'),
  fn(
    'score_lead',
    'Save a purchase-intent score from 0 to 100 with a short reason.',
    obj({ score: { type: 'integer' }, reason: { type: 'string' } }, ['score', 'reason']),
  ),
  fn('flag_risk', 'Flag a possible fraud or abuse signal.', obj({ reason: { type: 'string' } }, ['reason'])),
  fn(
    'offer_discount',
    'Request a discount percentage. The server enforces the merchant cap and returns the applied value.',
    obj({ pct: { type: 'integer' } }, ['pct']),
  ),
  fn(
    'send_message',
    'Send one SMS (max 320 characters) to the customer. Sandbox: stored and shown in the dashboard.',
    obj({ body: { type: 'string' } }, ['body']),
  ),
  fn(
    'hand_off_to_human',
    'Stop the automation and pass the conversation to a human, with a reason.',
    obj({ reason: { type: 'string' } }, ['reason']),
  ),
];
