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
// Retained for older callers: direct posting is never recoverable in this portal.
export function canRecoverPosting() { return false; }
export async function resolvePaymentFlow(items, { reconcile = true, targetAttemptId = null, request, onUpdate = () => {}, isCurrent = () => true }) {
  const updated = [...items];
  const target = targetAttemptId
    ? updated.find(item => item.attempt_id === targetAttemptId)
    : updated.find(item => !['CONFIRMED', 'CANCELLED', 'REJECTED'].includes(item.state));
  if (reconcile && target && isCurrent()) {
    const result = await request('payment-reconcile', { attempt_id: target.attempt_id });
    if (!validPaymentAttempt(result) || result.attempt_id !== target.attempt_id || result.idt !== target.idt || result.amount !== target.amount) throw new Error('No pudimos verificar el intento de pago.');
    if (isCurrent()) { updated[updated.indexOf(target)] = result; onUpdate([...updated]); }
  }
  return { items: updated, postAttempted: false };
}
