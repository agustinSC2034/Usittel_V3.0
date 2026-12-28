import { cents, invoices, runtime, money, shortReference, localDateTime } from './data.js';
import { escapeHTML as e, button, icon, operationAlert, invoiceExcess, canResumePayment, invoiceAlreadyPaid, paymentReady, attemptPayable } from './components.js';

const MOVEMENTS_PER_PAGE = 10;

const pendingAccreditationNotice = 'Si ya pagaste, no vuelvas a pagar. El pago puede demorar en aparecer en tu estado de cuenta.';

function recoveryTools() {
  return '<div class="billing-help">' +
    button('Consultar estado', 'billing-refresh', { secondary: true, attrs: runtime.billingRefreshing ? 'disabled' : '' }) +
    (runtime.services.length > 1 ? '<button type="button" class="text-action" data-action="choose-service">Cambiar servicio</button>' : '') +
    '<button type="button" class="text-action" data-action="chat">Pedir ayuda</button></div>';
}

export function canReopenReturned(attempt) {
  const focus = runtime.paymentFocus;
  return paymentReady() && focus?.fromReturn && focus.serviceId === String(runtime.selectedServiceId) &&
    focus.attemptId === attempt?.attempt_id && attempt?.can_resume === true &&
    ['PENDING', 'UNCONFIRMED'].includes(attempt.state) &&
    !invoiceAlreadyPaid(attempt) && attemptPayable(attempt);
}

export function paymentStatusBanner() {
  if (runtime.returnAttempt) {
    if (runtime.paymentSync === 'loading') return '<p role="status">Verificando tu pago… No vuelvas a pagar esta factura.</p>';
    const detail = runtime.services.length > 1
      ? 'Revisá qué servicio elegiste. Si ya pagaste, no vuelvas a pagar.'
      : 'Volvé a consultar o pedí ayuda. Si ya pagaste, no vuelvas a pagar.';
    return '<div role="status">' + operationAlert('warning', 'No pudimos verificar tu pago en este servicio', detail) + recoveryTools() + '</div>';
  }
  const focus = runtime.paymentFocus;
  const focused = focus && String(runtime.selectedServiceId) === focus.serviceId
    ? runtime.paymentItems.find(item => item.attempt_id === focus.attemptId) : null;
  if (runtime.paymentError && focused?.state !== 'CONFIRMED') return '<div role="status">' +
    operationAlert('warning', 'No pudimos verificar los pagos', runtime.paymentError) + recoveryTools() + '</div>';
  if (!focused) return '';
  const attempt = focused?.state === 'CONFIRMED' ? focused :
    runtime.paymentItems.find(item => item.idt === focused?.idt && item.state === 'CONFIRMED') || focused;
  if (!attempt) return '';
  const settled = attempt.accreditation_state === 'SETTLED' ||
    invoices.some(item => item.id === attempt.idt && item.status === 'Pagada') ||
    attempt.recoveryInvoice?.status === 'Pagada';
  if (focused?.state === 'CONFIRMED' && focus.fromReturn) {
    const detail = settled ? 'Tu factura ya figura pagada en tu cuenta.'
      : 'Puede tardar entre 1 y 2 días hábiles en reflejarse en tu cuenta.';
    return `<div role="status">${operationAlert('success', 'Pago confirmado', `Recibimos tu pago de ${money(focused.amount)}. ${detail}`)}</div>`;
  }
  if (settled) {
    return operationAlert('success', 'Factura saldada', 'La factura ya figura pagada en tu cuenta. No necesitás volver a pagar.');
  }
  if (attempt.state === 'CANCELLED') return operationAlert('info', 'El intento anterior fue cancelado', 'Podés volver a intentar el pago desde esta factura.');
  if (attempt.state === 'REJECTED') return operationAlert('error', 'Pago rechazado', 'El pago no se completó y tu cuenta no tuvo cambios.');
  if (focus.fromReturn && attempt.state !== 'CONFIRMED') {
    const title = focus.checking ? 'Verificando tu pago…' : 'Todavía no pudimos confirmar tu pago';
    const reference = shortReference(attempt.attempt_id);
    const detail = focus.checking ? 'Esta pantalla se actualiza sola. Si ya pagaste, no vuelvas a pagar.' :
      `Si ya pagaste, no vuelvas a pagar. Si necesitás ayuda, indicá a Soporte la referencia ${reference}.`;
    const invoice = invoices.find(item => item.id === attempt.idt) || attempt.recoveryInvoice;
    const subject = invoice?.period ? invoice.period + ' · ' : '';
    const unfinished = canReopenReturned(attempt)
      ? `<details class="payment-recovery"><summary>¿Saliste de SIRO sin pagar? ${e(subject)}Factura ${e(attempt.idt)}</summary>
          <p>Continuá solo si no enviaste el pago. Si tenés dudas, consultá tus movimientos.</p>
          ${button(invoiceExcess(attempt.amount) ? 'Retomar pago de ' + money(attempt.amount) : 'Volver a SIRO', 'payment-resume', { secondary: true, attrs: `data-attempt="${e(attempt.attempt_id)}" data-recovery="true" data-cents="${cents(attempt.amount)}"` })}
        </details>` : '';
    return `<div role="status">${operationAlert('info', title, detail)}</div>${unfinished}`;
  }
  if (canResumePayment(attempt)) return operationAlert('info', 'Podés retomar tu pago', `${pendingAccreditationNotice} Si no completaste el pago, podés continuar desde la factura.`);
  if (attempt.state !== 'CONFIRMED') return operationAlert('warning', 'Estamos verificando tu pago', 'Por favor, aguardá unos minutos mientras actualizamos el estado de tu cuenta. No vuelvas a pagar esta factura por ahora.');
  // A confirmed payment can precede the invoice update.
  if (attempt.accreditation_state !== 'WAITING') return operationAlert('success', 'Pago confirmado', 'No necesitás volver a pagar.');
  return `<div role="status">${operationAlert('success', 'Pago confirmado', `Recibimos tu pago de ${money(attempt.amount)}. Puede tardar entre 1 y 2 días hábiles en reflejarse en tu estado de cuenta. No necesitás volver a pagar.`)}</div>`;
}

export function paymentPanel() {
  if (!runtime.paymentsEnabled && !runtime.paymentHistoryEnabled && !runtime.paymentHistoryUnavailable) return '';
  const labels = { CREATING: 'Preparando pago...', PENDING: 'Pago pendiente', CONFIRMED: 'Pago confirmado', CANCELLED: 'El intento anterior fue cancelado', REJECTED: 'Pago rechazado', UNCONFIRMED: 'Estamos verificando tu pago' };
  const canCheck = state => !['CONFIRMED', 'CANCELLED', 'REJECTED'].includes(state);
  const postingCopy = (a, settled) => settled ? 'Tu factura ya figura pagada en el estado de cuenta.'
    : a.accreditation_state === 'WAITING' ? 'Tu pago puede demorar entre 1 y 2 días hábiles en reflejarse en tu cuenta.'
    : 'No necesitás volver a pagar.';
  // There is no shared operation ID in these two sources. Never infer one
  // from an equal amount, method or date, even if both lists contain one row.
  const seenReceipts = new Set();
  const registered = runtime.paymentHistoryItems.filter(item => {
    if (!item.id) return true;
    if (seenReceipts.has(item.id)) return false;
    seenReceipts.add(item.id);
    return true;
  }).map((item, index) => ({
    date: item.date || '', index,
    html: `<div class="commercial-option"><h3>Pago registrado</h3>
      <p>Comprobante ${e(item.id)} · ${money(item.amount)}</p>
      <p class="field-hint">${e(localDateTime(item.date))}</p>
      ${item.downloadAvailable ? `<button type="button" class="text-action payment-receipt-action" data-action="download-payment-receipt" data-payment-id="${e(item.id)}" aria-label="Descargar comprobante ${e(item.id)}">${icon('download')}Descargar</button>` : ''}</div>`
  }));
  const seenAttempts = new Set();
  const attemptRows = runtime.paymentItems.filter(a => {
    if (!a.attempt_id) return true;
    if (seenAttempts.has(a.attempt_id)) return false;
    seenAttempts.add(a.attempt_id);
    return true;
  }).map((a, index) => {
    const when = localDateTime(a.created_at || a.updated_at);
    const reference = shortReference(a.attempt_id);
    // Sort by the same local calendar day shown to the customer.
    const date = when.slice(0, 10).split('/').reverse().join('-');
    const settled = a.accreditation_state === 'SETTLED' || a.recoveryInvoice?.status === 'Pagada' || invoices.some(i => i.id === a.idt && i.status === 'Pagada');
    const resumable = paymentReady() && canResumePayment(a);
    const paidElsewhere = a.state !== 'CONFIRMED' && invoiceAlreadyPaid(a);
    const title = settled ? 'Factura saldada' : resumable ? 'Enlace de pago disponible' : labels[a.state] || labels.UNCONFIRMED;
    const detail = paidElsewhere ? 'La factura ya figura pagada o tiene otro pago confirmado. No necesitás volver a pagar.'
      : a.state === 'CONFIRMED' ? postingCopy(a, settled)
      : a.state === 'CANCELLED' ? 'Podés volver a intentar el pago desde esta factura.'
      : a.state === 'REJECTED' ? 'El pago fue rechazado y tu cuenta no tuvo cambios.'
      : resumable ? pendingAccreditationNotice + ' Si no completaste el pago, podés retomarlo desde la factura.'
      : 'Todavía no pudimos confirmar el resultado. No vuelvas a pagar.';
    const archived = ['REJECTED','CANCELLED'].includes(a.state);
    return { date, archived, pending: !settled && !paidElsewhere && canCheck(a.state), index, html: `<div class="commercial-option">
      <h3>${title}</h3><p>Factura ${e(a.idt)} · ${money(a.amount)}</p>
      ${a.state === 'CONFIRMED'
        ? '<p class="field-hint">' + e(when) + '</p>'
        : `<p class="field-hint">Intento SIRO${when ? ' · ' + e(when) : ''}${reference ? ' · Ref. ' + e(reference) : ''}</p>`}
      <p class="field-hint">${detail}</p>
      ${a.state === 'CONFIRMED' && reference ? '<details class="field-hint"><summary>Ver detalle</summary>SIRO · Ref. ' + e(reference) + '</details>' : ''}
      ${!settled && !paidElsewhere && canCheck(a.state) ? button('Consultar estado', 'payment-check', { secondary: true, attrs: `data-attempt="${e(a.attempt_id)}"` }) : ''}</div>` };
  });
  const archived = attemptRows.filter(row => row.archived);
  const archive = archived.length ? `<details class="payment-recovery"><summary>Intentos cancelados o rechazados (${archived.length})</summary>${archived.map(row=>row.html).join('')}</details>` : '';
  // Keep actionable attempts visible. Order both sources by Argentine day before paging.
  const movements = [...attemptRows.filter(row => !row.archived), ...registered]
    .sort((a,b) => Number(!!b.pending) - Number(!!a.pending) || b.date.localeCompare(a.date));
  const pages=Math.max(1,Math.ceil(movements.length/MOVEMENTS_PER_PAGE));
  const page=Math.min(Math.max(0,runtime.movementPage),pages-1);
  const visible=movements.slice(page*MOVEMENTS_PER_PAGE,(page+1)*MOVEMENTS_PER_PAGE).map(row=>row.html).join('');
  const pagination=movements.length>MOVEMENTS_PER_PAGE ? `<nav class="movement-pagination" aria-label="Páginas de movimientos"><button type="button" class="text-action" data-action="movement-page" data-page="${page-1}" ${page===0?'disabled':''}>Anterior</button><span>Página ${page+1} de ${pages}</span><button type="button" class="text-action" data-action="movement-page" data-page="${page+1}" ${page===pages-1?'disabled':''}>Siguiente</button></nav>` : '';
  const loading = (runtime.paymentHistoryEnabled && ['idle', 'loading'].includes(runtime.paymentHistoryState)) ||
    (runtime.paymentsEnabled && ['idle', 'loading'].includes(runtime.paymentSync));
  const reenter = runtime.paymentHistoryUnavailable || runtime.paymentHistoryState === 'expired';
  const errors = [runtime.paymentHistoryError, runtime.paymentError].filter(Boolean);
  const message = (reenter ? '<div role="alert"><p>Para ver tus comprobantes, volvé a ingresar.</p>' +
    button('Volver a ingresar', 'logout', {secondary:true, attrs:'data-history-login="true"'}) + '</div>' : '') +
    (errors.length ? '<div role="alert"><p>' + errors.map(e).join(' ') + '</p>' +
      button('Reintentar', 'movements-retry', { secondary: true, attrs: loading ? 'disabled' : '' }) + '</div>'
    : loading ? '<p role="status">Consultando movimientos…</p>'
    : reenter ? ''
    : !runtime.paymentHistoryEnabled ? '<p class="muted">Solo se muestran los movimientos de SIRO de este servicio.</p>'
    : !movements.length && !archive ? '<p class="muted">Todavía no hay movimientos para mostrar.</p>' : '');
  const note = registered.length && attemptRows.length
    ? '<p class="field-hint">Un pago de SIRO y su comprobante pueden aparecer por separado.</p>' : '';
  return `<section class="payment-status" aria-label="Movimientos de pago" aria-live="polite"><div class="movement-heading"><h2>Últimos movimientos</h2></div>${message}${note}${visible}${pagination}${archive}</section>`;
}
