import { runtime, money } from './data.js';
import { escapeHTML as e, button, icon, operationAlert, canResumePayment } from './components.js';

const MOVEMENTS_PER_PAGE = 10;

const pendingAccreditationNotice = 'Si ya pagaste, no vuelvas a pagar. El pago puede demorar en aparecer en tu estado de cuenta.';

export function paymentStatusBanner() {
  const focus = runtime.paymentFocus;
  if (!focus || String(runtime.selectedServiceId) !== focus.serviceId) {
    return runtime.paymentError ? operationAlert('warning', 'Estado de pago pendiente', runtime.paymentError) : '';
  }
  const focused = runtime.paymentItems.find(item => item.attempt_id === focus.attemptId);
  const attempt = runtime.paymentItems.find(item => item.idt === focused?.idt && item.state === 'CONFIRMED') || focused;
  if (!attempt) return '';
  if (attempt.state === 'CANCELLED') return operationAlert('info', 'El intento anterior fue cancelado', 'Podés volver a intentar el pago desde esta factura.');
  if (attempt.state === 'REJECTED') return operationAlert('error', 'Pago rechazado', 'El pago no se completó y tu cuenta no tuvo cambios.');
  if (focus.fromReturn && attempt.state !== 'CONFIRMED') {
    const title = focus.checking ? 'Verificando tu pago…' : 'Todavía no pudimos confirmar tu pago';
    const reference = String(attempt.attempt_id).slice(0, 10);
    const detail = focus.checking ? 'Esta pantalla se actualiza sola. Si ya pagaste, no vuelvas a pagar.' :
      `Si ya pagaste, no vuelvas a pagar. Si necesitás ayuda, indicá a Soporte la referencia ${reference}.`;
    const unfinished = attempt.can_resume === true && ['PENDING', 'UNCONFIRMED'].includes(attempt.state)
      ? `<details class="payment-recovery"><summary>¿Saliste de SIRO sin pagar?</summary>
          <p>Continuá solo si no enviaste el pago. Si tenés dudas, consultá tus movimientos.</p>
          ${button('Volver a SIRO', 'payment-resume', { secondary: true, attrs: `data-attempt="${e(attempt.attempt_id)}"` })}
        </details>` : '';
    return `<div role="status">${operationAlert('info', title, detail)}</div>${unfinished}`;
  }
  if (canResumePayment(attempt)) return operationAlert('info', 'Podés retomar tu pago', `${pendingAccreditationNotice} Si no completaste el pago, podés continuar desde la factura.`);
  if (attempt.state !== 'CONFIRMED') return operationAlert('warning', 'Estamos verificando tu pago', 'Por favor, aguardá unos minutos mientras actualizamos el estado de tu cuenta. No vuelvas a pagar esta factura por ahora.');
  if (attempt.accreditation_state === 'SETTLED') return operationAlert('success', 'Factura saldada', 'Tu factura ya figura pagada en el estado de cuenta.');
  return `<div role="status">${operationAlert('success', 'Pago confirmado', `Recibimos tu pago de ${money(attempt.amount)}. Puede tardar entre 1 y 2 días hábiles en reflejarse en tu estado de cuenta. No necesitás volver a pagar.`)}</div>`;
}

export function paymentPanel() {
  if (!runtime.paymentsEnabled && !runtime.paymentHistoryEnabled) return '';
  const labels = { CREATING: 'Preparando pago...', PENDING: 'Pago pendiente', CONFIRMED: 'Pago confirmado', CANCELLED: 'El intento anterior fue cancelado', REJECTED: 'Pago rechazado', UNCONFIRMED: 'Estamos verificando tu pago' };
  const canCheck = state => !['CONFIRMED', 'CANCELLED', 'REJECTED'].includes(state);
  const postingCopy = a => a.accreditation_state === 'SETTLED' ? 'Tu factura ya figura pagada en el estado de cuenta.' : 'Acreditación en proceso. Puede tardar entre 1 y 2 días hábiles en reflejarse en tu estado de cuenta. No vuelvas a pagar.';
  const date = value => /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split('-').reverse().join('/') : value;
  const invoiceFor = item => {
    if (String(item.method).trim().toUpperCase() !== 'SIRO MI USITTEL') return null;
    const sameHistory = runtime.paymentHistoryItems.filter(other => Number(other.amount) === Number(item.amount) && String(other.method).trim().toUpperCase() === 'SIRO MI USITTEL');
    const candidates = runtime.paymentItems.filter(attempt => attempt.state === 'CONFIRMED' && attempt.phantom_payment_posted && Number(attempt.amount) === Number(item.amount));
    return sameHistory.length === 1 && candidates.length === 1 ? candidates[0].idt : null;
  };
  const registered = runtime.paymentHistoryItems.map((item,index) => { const invoiceId=invoiceFor(item); return { date:item.date, priority:0, index, html:`<div class="commercial-option"><h3>Pago registrado</h3><p>${invoiceId ? `Factura ${e(invoiceId)}` : `Comprobante ${e(item.id)}`} · ${money(item.amount)}</p><p class="field-hint">${date(e(item.date))}</p>${item.downloadAvailable ? `<button type="button" class="text-action payment-receipt-action" data-action="download-payment-receipt" data-payment-id="${e(item.id)}" aria-label="Descargar comprobante de pago">${icon('download')}Descargar</button>` : ''}</div>` }; });
  const attempts = runtime.paymentItems.filter(a => !(a.phantom_payment_posted && runtime.paymentHistoryItems.some(item => invoiceFor(item) === a.idt)));
  const attemptRows = attempts.map((a,index) => ({ date:String(a.updated_at || a.created_at || '').slice(0,10), priority:1, index, html:`<div class="commercial-option"><h3>${a.accreditation_state === 'SETTLED' ? 'Factura saldada' : canResumePayment(a) ? 'Enlace de pago disponible' : (labels[a.state] || labels.UNCONFIRMED)}</h3><p>Factura ${e(a.idt)} · ${money(a.amount)}</p><p class="field-hint">${a.siro_payment_confirmed ? postingCopy(a) : a.state === 'CANCELLED' ? 'Podés volver a intentar el pago desde esta factura.' : a.state === 'REJECTED' ? 'El pago fue rechazado y tu cuenta no tuvo cambios.' : canResumePayment(a) ? `${pendingAccreditationNotice} Si no completaste el pago, podés retomarlo desde la factura.` : 'Todavía no pudimos confirmar el resultado. No vuelvas a pagar.'}</p>${canCheck(a.state) ? button('Consultar estado', 'payment-check', { secondary: true, attrs: `data-attempt="${e(a.attempt_id)}"` }) : ''}</div>` }));
  const movements=[...registered,...attemptRows].sort((a,b)=>b.date.localeCompare(a.date)||a.priority-b.priority||a.index-b.index);
  const pages=Math.max(1,Math.ceil(movements.length/MOVEMENTS_PER_PAGE));
  const page=Math.min(Math.max(0,runtime.movementPage),pages-1);
  const visible=movements.slice(page*MOVEMENTS_PER_PAGE,(page+1)*MOVEMENTS_PER_PAGE).map(row=>row.html).join('');
  const pagination=movements.length>MOVEMENTS_PER_PAGE ? `<nav class="movement-pagination" aria-label="Páginas de movimientos"><button type="button" class="text-action" data-action="movement-page" data-page="${page-1}" ${page===0?'disabled':''}>Anterior</button><span>Página ${page+1} de ${pages}</span><button type="button" class="text-action" data-action="movement-page" data-page="${page+1}" ${page===pages-1?'disabled':''}>Siguiente</button></nav>` : '';
  const errors=[runtime.paymentHistoryError,runtime.paymentError].filter(Boolean).map(message=>`<p role="alert">${e(message)}</p>`).join('');
  return `<section class="payment-status" aria-label="Movimientos de pago" aria-live="polite"><div class="movement-heading"><h2>Últimos movimientos</h2></div>${errors}${visible}${!movements.length ? '<p class="muted">Todavía no hay movimientos para mostrar.</p>' : ''}${pagination}</section>`;
}
