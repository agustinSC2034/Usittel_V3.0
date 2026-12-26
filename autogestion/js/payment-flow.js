// SIRO verifies the payment; Phantom's native SIRO integration records it.
export function paymentReturnAttempt(hash) {
  return /^#\/facturas\?attempt=([a-f0-9]{32})$/.exec(hash)?.[1] || null;
}
export function validPaymentAttempt(attempt) {
  return typeof attempt?.attempt_id === 'string' && /^[a-f0-9]{32}$/.test(attempt.attempt_id) &&
    typeof attempt.idt === 'string' && /^[1-9][0-9]{0,19}$/.test(attempt.idt) &&
    Number.isFinite(attempt.amount) && attempt.amount > 0 &&
    ['CREATING', 'PENDING', 'UNCONFIRMED', 'CONFIRMED', 'REJECTED', 'CANCELLED'].includes(attempt.state);
}
// Remember only opaque references in this tab. Match them against the private
// list of the selected service before showing a warning or checking an attempt.
const returnKey = 'mi-usittel.pending-returns';
export function readReturns() {
  try {
    const ids = JSON.parse(sessionStorage.getItem(returnKey));
    if (Array.isArray(ids)) return new Set(ids.filter(id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)));
  } catch { /* Storage may be blocked. Keep the in-memory state. */ }
  return new Set();
}
export function saveReturns(ids) {
  try {
    if (ids.size) sessionStorage.setItem(returnKey, JSON.stringify([...ids]));
    else sessionStorage.removeItem(returnKey);
  } catch { /* Optional navigation hints only. */ }
}
export function pendingReturn(items, ids) {
  return items.find(a => ids.has(a.attempt_id) && !['CONFIRMED','CANCELLED','REJECTED'].includes(a.state));
}
// Retained for older callers: direct posting is never recoverable in this portal.
export function canRecoverPosting() { return false; }
export async function resolvePaymentFlow(items, { reconcile = true, targetAttemptId = null, request, onUpdate = () => {}, isCurrent = () => true }) {
  const updated = [...items];
  const target = targetAttemptId
    ? updated.find(item => item.attempt_id === targetAttemptId)
    : updated.find(item => !['CONFIRMED', 'CANCELLED', 'REJECTED'].includes(item.state));
  if (reconcile && target && target.state !== 'CONFIRMED' && isCurrent()) {
    const result = await request('payment-reconcile', { attempt_id: target.attempt_id });
    if (!validPaymentAttempt(result) || result.attempt_id !== target.attempt_id || result.idt !== target.idt || result.amount !== target.amount) throw new Error('No pudimos verificar el intento de pago.');
    if (isCurrent()) { updated[updated.indexOf(target)] = result; onUpdate([...updated]); }
  }
  return { items: updated, postAttempted: false };
}
