import { addressLabel, cents, debt, invoices, money, runtime } from './data.js';

export const escapeHTML = value => String(value ?? 'No disponible').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
export const icon = (name, extra = '') => `<svg class="icon ${extra}" aria-hidden="true" focusable="false"><use href="assets/icons.svg#${name}"></use></svg>`;
export const logo = () => '<img class="brand-logo" src="assets/usittel-logo.png" width="492" height="130" alt="USITTEL">';
export const routes = [
  ['inicio', 'Inicio', 'home'], ['facturas', 'Facturas', 'file-text'],
  ['servicio', 'Mi servicio', 'wifi'], ['soporte', 'Soporte', 'headphones'], ['cuenta', 'Mi cuenta', 'user'],
];
export const status = value => `<span class="status status-${['Pagada','Activo','Pago confirmado','Pago registrado','En línea'].includes(value) ? 'success' : value === 'Vencida' || value === 'Suspendido' ? 'danger' : ['Pendiente','En revisión','Sin conexión'].includes(value) ? 'pending' : 'neutral'}">${escapeHTML(value)}</span>`;
export function operationAlert(tone, title, description = '') {
  const safeTone = ['success', 'warning', 'error', 'info'].includes(tone) ? tone : 'info';
  const symbols = { success: 'check', warning: 'alert-triangle', error: 'alert-circle', info: 'info' };
  return `<div class="operation-alert operation-alert-${safeTone}">${icon(symbols[safeTone])}<div><strong>${escapeHTML(title)}</strong>${description ? `<p>${escapeHTML(description)}</p>` : ''}</div></div>`;
}
const confirmedAttempt = item => runtime.mode === 'phantom' ? runtime.paymentItems.find(a => a.idt === item.id && a.state === 'CONFIRMED') : null;
const activePaymentAttempt = item => runtime.mode === 'phantom' ? confirmedAttempt(item) || runtime.paymentItems.find(a => a.idt === item.id && !['CANCELLED','REJECTED'].includes(a.state)) || runtime.paymentItems.find(a => a.idt === item.id) : null;
// A list error is not evidence that this invoice has never been paid.
export const paymentReady = () => runtime.paymentsEnabled && runtime.paymentSync === 'ready' &&
  !runtime.paymentError && !runtime.returnAttempt && !runtime.billingRefreshing && !runtime.balanceRetrying;
export const invoiceAlreadyPaid = attempt => !!attempt && (
  attempt.recoveryInvoice?.status === 'Pagada' ||
  invoices.some(item => item.id === attempt.idt && item.status === 'Pagada') ||
  runtime.paymentItems.some(item => item.idt === attempt.idt && item.state === 'CONFIRMED')
);
function payableBalance(amount) {
  return cents(amount) > 0 && (debt == null || cents(debt) > 0);
}
export function invoiceExcess(amount) {
  const balance = cents(debt);
  return balance > 0 && cents(amount) > balance ? (cents(amount) - balance) / 100 : 0;
}
export function attemptPayable(attempt) {
  const item = invoices.find(i => i.id === attempt?.idt) || attempt?.recoveryInvoice;
  return !!attempt && payableBalance(attempt.amount) && item?.id === attempt.idt && item.status === 'Pendiente' && item.amount === attempt.amount;
}
const isReturn = id => runtime.returnedIds.has(id) ||
  (runtime.paymentFocus?.fromReturn && runtime.paymentFocus.serviceId === String(runtime.selectedServiceId) &&
    runtime.paymentFocus.attemptId === id);
export const canResumePayment = attempt => !invoiceAlreadyPaid(attempt) && ['PENDING', 'UNCONFIRMED'].includes(attempt?.state) &&
  attempt.can_resume === true && attemptPayable(attempt) && !isReturn(attempt.attempt_id);
function returnedPayment(item) {
  if (item.status === 'Pagada' || confirmedAttempt(item)) return null;
  return runtime.paymentItems.find(a => isReturn(a.attempt_id) && a.idt === item.id && !['CONFIRMED', 'CANCELLED', 'REJECTED'].includes(a.state));
}
export function invoiceVisibleStatus(item) {
  const active = activePaymentAttempt(item);
  if (item.status === 'Pendiente' && (returnedPayment(item) ||
      (['CREATING', 'PENDING', 'UNCONFIRMED'].includes(active?.state) && !canResumePayment(active)))) {
    return { label: 'En verificación', hint: 'No vuelvas a pagar esta factura.' };
  }
  const attempt = confirmedAttempt(item);
  if (!attempt && item.status === 'Pendiente' && (runtime.returnAttempt || runtime.paymentError)) {
    return { label: item.status, hint: 'Si ya pagaste, verificá el estado antes de volver a pagar.' };
  }
  if (!attempt && item.status === 'Pendiente' && Number.isFinite(debt) && debt < item.amount) {
    return { label: item.status, hint: debt === 0
      ? 'No tenés deuda. No hace falta pagar esta factura.'
      : 'Esta factura supera tu deuda en ' + money(invoiceExcess(item.amount)) + '. Se paga el total de la factura.' };
  }
  if (item.status === 'Pagada' || !attempt) return { label: item.status, hint: '' };
  if (attempt.accreditation_state === 'SETTLED') return { label: 'Pagada', hint: '' };
  return { label: 'Pago confirmado', hint: attempt.accreditation_state === 'WAITING'
    ? 'Acreditación en proceso. No vuelvas a pagar esta factura.' : 'No necesitás volver a pagar.' };
}
export function navigation(active, mobile = false) {
  return `<nav class="${mobile ? 'bottom-nav' : 'top-nav'}" aria-label="${mobile ? 'Navegación móvil' : 'Navegación principal'}">${routes.map(([id, label, symbol]) => `<a href="#/${id}" ${active === id ? 'aria-current="page"' : ''}>${mobile ? icon(symbol) : ''}<span>${label}</span></a>`).join('')}</nav>`;
}
export function contractLabel(service) {
  const address = typeof service.address === 'string' ? addressLabel(service.address).trim() : '';
  return `ID ${escapeHTML(service.id)}${address && !address.includes('@') && !/^Referencia\s*:/i.test(address) ? ` · ${escapeHTML(address)}` : ''}`;
}

export function shell(active, content) {
  const selected = runtime.services.find(service => service.id === runtime.selectedServiceId);
  const selector = runtime.services.length > 1 && selected
    ? `<div class="current-service" aria-label="Servicio actual"><div class="current-service-inner"><div><span class="current-service-address">${contractLabel(selected)}</span></div><button type="button" class="current-service-change" data-action="choose-service" aria-haspopup="dialog">Cambiar servicio ${icon('chevron-down')}</button></div></div>`
    : '';
  return `<header class="app-header"><div class="header-inner"><a class="brand" href="#/inicio" aria-label="Mi USITTEL, inicio">${logo()}<span class="brand-name">Mi USITTEL</span></a>${navigation(active)}</div></header>${selector}<main id="main" class="page page-${active}">${content}</main>${navigation(active, true)}`;
}
export const button = (label, action, { secondary = false, iconName = '', attrs = '', type = 'button' } = {}) => `<button type="${type}" class="button ${secondary ? 'button-secondary' : ''}" ${action ? `data-action="${action}"` : ''} ${attrs}>${iconName ? icon(iconName) : ''}${label}</button>`;
export const action = (label, name, id, symbol = '') => `<button class="text-action" type="button" data-action="${name}" data-id="${id}">${symbol ? icon(symbol) : ''}${label}</button>`;
export function input(label, name, { value = '', type = 'text', required = true, autocomplete = 'off', hint = '', extra = '' } = {}) {
  return `<div class="field"><label for="${name}">${label}</label><div class="input-wrap"><input id="${name}" name="${name}" type="${type}" value="${escapeHTML(value)}" ${required ? 'required' : ''} autocomplete="${autocomplete}" ${hint ? `aria-describedby="${name}-hint"` : ''} ${extra}>${type === 'password' ? `<button type="button" class="password-toggle" data-action="toggle-password" data-input="${name}" aria-label="Mostrar ${label.toLowerCase()}" aria-pressed="false">${icon('eye')}</button>` : ''}</div>${hint ? `<p id="${name}-hint" class="field-hint">${hint}</p>` : ''}</div>`;
}
// Use the same decision for the table, the detail dialog and the actual click.
// Never trust a button left in the DOM after a late payment response.
export function invoicePaymentAction(item) {
  if (runtime.mode !== 'phantom') return { label: 'Pagar', action: 'pay' };
  if (!item || item.status !== 'Pendiente') return { label: 'Pago no disponible' };
  const active = activePaymentAttempt(item);
  if (active?.state === 'CONFIRMED') {
    return { label: active.accreditation_state === 'SETTLED' ? 'Pago registrado' : 'Pago confirmado' };
  }
  if (!runtime.paymentsEnabled) return { label: 'Pago no disponible' };
  if (runtime.balanceRetrying) return { label: 'Consultando saldo…', busy: true };
  if (!paymentReady()) {
    if (runtime.paymentSync === 'loading' || runtime.billingRefreshing) return { label: 'Consultando pagos…', busy: true };
    return { label: 'Consultar estado', action: 'billing-refresh' };
  }
  if (!payableBalance(item.amount)) {
    if (active && ['CREATING','PENDING','UNCONFIRMED'].includes(active.state)) {
      return { label: 'Consultar estado', action: 'payment-check', attempt: active.attempt_id };
    }
    if (debt === 0) return {};
    return { label: 'Consultar estado', action: 'billing-refresh' };
  }
  if (!active) return { label: 'Pagar', action: 'pay' };
  const returned = returnedPayment(item);
  if (returned && runtime.paymentFocus?.attemptId === returned.attempt_id && runtime.paymentFocus.checking) return { label: 'Verificando pago…', busy: true };
  if (returned) return { label: 'Consultar estado', action: 'payment-check', attempt: returned.attempt_id };
  if (canResumePayment(active)) return { label: 'Retomar pago', action: 'payment-resume', attempt: active.attempt_id };
  if (['CANCELLED', 'REJECTED'].includes(active.state) && active.phantom_posting_state === 'NOT_POSTED') {
    return { label: 'Pagar', action: 'payment-resume', attempt: active.attempt_id };
  }
  return { label: 'Consultar estado', action: 'payment-check', attempt: active.attempt_id };
}

export function invoicePayButton(item, attrs = '') {
  // The row and the dialog already show the confirmation in their status field.
  if (confirmedAttempt(item) && item.status === 'Pendiente') return '';
  const { label, action, attempt, busy } = invoicePaymentAction(item);
  if (!label) return '';
  const controls = [
    'data-id="' + escapeHTML(item.id) + '"',
    ['pay', 'payment-resume'].includes(action) ? 'data-cents="' + cents(item.amount) + '"' : '',
    attempt ? 'data-attempt="' + escapeHTML(attempt) + '"' : '',
    attrs, action ? '' : 'disabled', busy ? 'aria-busy="true"' : '',
  ].filter(Boolean);
  const fullAmount = ['pay','payment-resume'].includes(action) && invoiceExcess(item.amount);
  return button(fullAmount ? label + ' ' + money(item.amount) : label, action, {
    secondary: ['billing-refresh', 'payment-check', 'chat'].includes(action),
    iconName: ['pay', 'payment-resume'].includes(action) ? 'external-link' : '',
    attrs: controls.join(' '),
  });
}

export function invoiceActionsAllowed(item, action, attemptId) {
  if (!paymentReady() || !item || item.status !== 'Pendiente') return false;
  const expected = invoicePaymentAction(item);
  return expected.action === action && expected.attempt === attemptId;
}
export function invoiceActions(item) {
  const real = runtime.mode === 'phantom';
  const downloadLabel = 'Descargar<span class="invoice-download-detail"> factura</span>';
  const download = real && !item.downloadAvailable
    ? `<button type="button" class="text-action" disabled title="La descarga de esta factura no está disponible">${icon('download')}<span>${downloadLabel}</span></button>`
    : action(`<span>${downloadLabel}</span>`, 'download-invoice', item.id, 'download');
  const showPayment = real ? invoiceVisibleStatus(item).label !== 'Pagada' && item.status === 'Pendiente' : item.status !== 'Pagada';
  return `<div class="invoice-actions">${action('Ver factura', 'invoice', item.id, 'file-text')}${download}${showPayment ? invoicePayButton(item) : ''}</div>`;
}
export function invoiceTable(items, full = false, promotion = '') {
  if (!items.length) return `<p class="muted">${runtime.warnings.includes('INVOICES_UNAVAILABLE') ? 'Facturas no disponibles en este momento.' : 'No hay facturas para mostrar.'}</p>${promotion}`;
  // Keep the original array in server order for pagination and latest-invoice downloads.
  const priority = item => ['Pendiente', 'En verificación'].includes(invoiceVisibleStatus(item).label);
  const pending = full ? items.filter(priority) : [];
  const displayItems = pending.length ? [...pending, ...items.filter(item => !priority(item))] : items;
  const rows = displayItems.map((item, index) => {
    const visible = invoiceVisibleStatus(item);
    const focused = runtime.paymentFocus;
    const returning = focused?.fromReturn && runtime.paymentItems.some(a =>
      a.attempt_id === focused.attemptId && a.idt === item.id && a.state === 'CONFIRMED');
    const hint = full && !returning ? escapeHTML(visible.hint) : '';
    return `<div class="invoice-row" role="row">
      <span class="invoice-period" role="cell">${escapeHTML(item.period)}</span>
      <span class="invoice-amount" role="cell">${money(item.amount)}</span>
      ${full ? `<span class="invoice-due" role="cell">${item.due ? `<span class="mobile-only">Vence el </span>${escapeHTML(item.due)}` : 'Vencimiento no informado'}</span>` : ''}
      <span class="invoice-status" role="cell">${status(visible.label)}${hint ? `<small>${hint}</small>` : ''}</span>
      ${full ? `<div class="invoice-action-cell" role="cell">${hint ? `<p class="invoice-mobile-hint">${hint}</p>` : ''}${invoiceActions(item)}</div>` : ''}
    </div>${index === Math.max(0, pending.length - 1) ? promotion : ''}`;
  }).join('');
  return `<div class="invoice-table ${full ? 'invoice-table-full' : 'invoice-table-preview'}" role="table" aria-label="${full ? 'Facturas y comprobantes' : 'Últimas facturas'}"><div class="invoice-head" role="row"><span role="columnheader">Período</span><span role="columnheader">Importe</span>${full ? '<span role="columnheader">Vencimiento</span>' : ''}<span role="columnheader">Estado</span>${full ? '<span role="columnheader">Acciones</span>' : ''}</div>${rows}</div>`;
}
export const sectionLink = (label, actionName, symbol = 'chevron-right') => `<button type="button" class="list-link" data-action="${actionName}"><span>${label}</span>${icon(symbol)}</button>`;
