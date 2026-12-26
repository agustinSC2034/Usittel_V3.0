import { connectivityLabel, credit, money, runtime } from './data.js';
import { invoiceVisibleStatus } from './components.js';

// Use the same selected-service connection result as Mi servicio. A suspended
// contract is a separate, explicitly reported fact, not an inferred outage.
export function homeConnection(customer, details) {
  if (typeof customer.serviceStatus === 'string' && customer.serviceStatus.trim().toLocaleLowerCase('es-AR') === 'suspendido') return { tone: 'warning', icon: 'alert-triangle', title: 'Servicio suspendido', description: 'Tu servicio se encuentra suspendido.', suspended: true };
  const state = details?.connectionState ?? customer.connectionState;
  if (customer.serviceRestoring === true) return { tone: 'success', icon: 'wifi', title: 'Activo', description: state === 'online' ? 'Tu conexión está en línea.' : state === 'offline' ? 'Tu servicio está habilitado. La reconexión puede tardar unos minutos. Tu conexión todavía figura sin conexión.' : 'Tu servicio está habilitado. La reconexión puede tardar unos minutos. Estamos consultando el estado de tu conexión.', suspended: false };
  const label = connectivityLabel(state);
  if (label === 'En línea') return { tone: 'success', icon: 'wifi', title: 'Tu conexión está en línea', description: 'El servicio está funcionando normalmente.', suspended: false };
  if (label === 'Sin conexión') return { tone: 'error', icon: 'wifi-off', title: 'Tu servicio está sin conexión', description: 'Podemos ayudarte a revisar qué sucede.', suspended: false };
  return { tone: 'warning', icon: 'alert-circle', title: 'No pudimos consultar el estado de tu conexión', description: 'El estado no está disponible en este momento.', suspended: false };
}

// Both surfaces derive their counts from the same status as the invoice detail.
// Never subtract SIRO amounts from the balance reported by the accounting system.
export function invoiceSummary(invoices, endReached) {
  const status = invoices.map(item => invoiceVisibleStatus(item).label);
  const pending = status.filter(s => s === 'Pendiente').length;
  const confirmed = status.filter(s => s === 'Pago confirmado').length;
  const checking = status.filter(s => s === 'En verificación').length;
  const parts = [];
  if (pending) parts.push((endReached ? '' : 'Al menos ') + pending + (pending === 1 ? ' factura pendiente.' : ' facturas pendientes.'));
  const waiting = invoices.filter((item, i) => status[i] === 'Pago confirmado' &&
    runtime.paymentItems.some(a => a.idt === item.id && a.state === 'CONFIRMED' && a.accreditation_state === 'WAITING')).length;
  if (waiting) parts.push(waiting + (waiting === 1 ? ' pago en acreditación.' : ' pagos en acreditación.'));
  if (confirmed > waiting) parts.push((confirmed - waiting) + (confirmed - waiting === 1 ? ' pago confirmado.' : ' pagos confirmados.'));
  if (checking) parts.push(checking + (checking === 1 ? ' pago en verificación.' : ' pagos en verificación.'));
  return { pending, confirmed, checking, text: parts.join(' ') };
}

export function homeAccount(invoices, debt, warnings, endReached) {
  if (runtime.mode === 'phantom') {
    const confirmedReturn = runtime.paymentFocus?.fromReturn &&
      runtime.paymentFocus.serviceId === String(runtime.selectedServiceId) &&
      runtime.paymentItems.some(a => a.attempt_id === runtime.paymentFocus.attemptId && a.state === 'CONFIRMED');
    if (runtime.returnAttempt || (runtime.paymentError && !confirmedReturn))
      return { tone: 'warning', text: 'Revisá el estado del pago en Facturas antes de volver a pagar.' };
    if (!confirmedReturn && runtime.paymentsEnabled && ['loading', 'idle'].includes(runtime.paymentSync))
      return { tone: 'info', text: 'Consultando pagos…' };
  }
  if (credit > 0 && debt === 0) return { tone: 'success', text: money(credit) + ' a favor' };
  if (debt === 0 && warnings.includes('ACCOUNT_RECONCILIATION')) return { tone: 'info', text: 'No tenés deuda.' };
  if (warnings.includes('INVOICES_UNAVAILABLE') || warnings.includes('ACCOUNT_RECONCILIATION'))
    return { tone: 'warning', text: 'No pudimos confirmar el estado de tu cuenta.' };
  const summary = invoiceSummary(invoices, endReached);
  if (runtime.mode === 'phantom' && debt > 0 && !summary.confirmed && !summary.checking)
    return { tone: 'warning', text: money(debt) + ' pendientes' };
  if (summary.text) return { tone: summary.pending ? 'warning' : 'info', text: summary.text };
  if (Number.isFinite(debt) && debt > 0) return { tone: 'warning', text: 'Hay un saldo pendiente. Revisá tus facturas.' };
  if (debt === 0) return { tone: 'success', text: 'Estás al día.' };
  return { tone: 'info', text: 'El estado de tu cuenta no está disponible.' };
}
