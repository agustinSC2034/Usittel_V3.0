import { debitBanner } from './debit.js';
import { servicePage, SPEEDTEST_URL } from './service-view.js';
import { homeAccount, homeConnection, invoiceSummary } from './home-presentation.js';
import { paymentPanel, paymentStatusBanner } from './payment-view.js';
import { customer, invoices, ticket, money, cents, debt, credit, runtime, planLabel, addressLabel } from './data.js';
import { logo, status, button, input, invoiceTable, paymentReady, invoicePaymentAction, invoicePayButton, invoiceActionsAllowed, icon, escapeHTML as e } from './components.js';
function attentionButton() {
  return '<button type="button" class="button" data-action="chat" data-chat-topic="technical-support">Abrir chat</button>';
}

export function login() {
  return `<header class="login-header">${logo()}</header><main id="main" class="login-main"><h1 tabindex="-1">Mi USITTEL</h1><form id="login-form">${input('Usuario', 'username', { value: runtime.mode === 'demo' ? 'agustin.demo' : '', autocomplete: 'username' })}${input('Contraseña', 'password', { type: 'password', value: runtime.mode === 'demo' ? 'usittel-demo' : '', autocomplete: 'current-password' })}${button('Ingresar', '', { type: 'submit' })}${runtime.mode === 'demo' ? '<p class="login-note">Acceso de demostración. Usá los datos precargados.</p>' : ''}</form><section class="attention-login-help" aria-label="Ayuda para ingresar"><p>Tu usuario y contraseña están en tu factura de USITTEL.</p><button type="button" class="recovery-link" data-action="show-login-help" aria-haspopup="dialog">Ver dónde encontrarlos</button><p class="login-contact">¿No los encontrás? <button type="button" class="login-contact-action" data-action="chat" data-chat-topic="access-help">Contactanos</button></p></section></main>`;
}
export function directCandidate() {
  // Only bypass the list when it is complete and the whole debt is unambiguous.
  if (runtime.mode !== 'phantom' || !paymentReady() ||
      runtime.warnings.length || !runtime.selectedServiceId || runtime.servicesUnavailable || credit > 0 ||
      runtime.paymentItems.some(a => !['CANCELLED','REJECTED'].includes(a.state) &&
        !(a.state === 'CONFIRMED' && a.accreditation_state === 'SETTLED'))) return null;
  const open = invoices.filter(item => item.status !== 'Pagada');
  const item = open[0];
  return open.length === 1 && cents(debt) > 0 && cents(item.amount) === cents(debt) &&
    invoiceActionsAllowed(item, 'pay') ? item : null;
}

export function directInvoice() {
  const item = directCandidate();
  return (runtime.endReached && runtime.nextOffset === null) || runtime.directInvoiceId === item?.id ? item : null;
}
function debitAccess() {
  const banner = debitBanner();
  // SIRO needs a code from an invoice. A temporary outage does not prove the list is empty.
  if (banner && runtime.debitEnrollment && !invoices.length && runtime.endReached &&
      !runtime.warnings.includes('INVOICES_UNAVAILABLE')) {
    return '<p class="field-hint">Podrás consultar el débito automático cuando tengas tu primera factura.</p>';
  }
  return banner;
}

export function home() {
  const connection = homeConnection(customer, runtime.connectionDetails);
  const account = homeAccount(invoices, debt, runtime.warnings, runtime.endReached);
  const serviceId = runtime.selectedServiceId;
  const direct = directInvoice();
  const latest = invoices[0];
  const download = runtime.mode === 'phantom' && latest?.downloadAvailable
    ? button('Descargar última factura','download-invoice',{secondary:true,iconName:'download',attrs:`data-id="${e(latest.id)}"`}) : '';
  const accountAction = direct ? invoicePayButton(direct, 'data-home-pay="true"')
    : `<a class="text-action" href="#/facturas">Ver facturas ${icon('arrow-right')}</a>`;
  const accountText = direct?.period ? account.text + ' · ' + direct.period : account.text;
  return `<header class="home-intro"><h1 tabindex="-1">${customer.name ? 'Hola, ' + e(customer.name) : 'Inicio'}</h1>${runtime.services.length > 1 ? '' : `<div class="home-contract"><p>${icon('map-pin')}${e(addressLabel(customer.address))}</p>${serviceId !== null && serviceId !== undefined && serviceId !== '' ? `<span>Contrato N.º ${e(serviceId)}</span>` : ''}</div>`}${runtime.servicesUnavailable ? '<p class="field-hint">No pudimos verificar otros servicios asociados.</p>' : ''}</header>
  <section class="home-hero home-hero-${connection.tone}" aria-labelledby="home-status-title"><div class="home-hero-main"><span class="home-hero-icon">${icon(connection.icon)}</span><div><p class="eyebrow">Estado del servicio</p><h2 id="home-status-title">${connection.title}</h2><p>${connection.description}</p>${customer.plan ? `<p class="home-plan">${e(planLabel(customer.plan))}</p>` : ''}</div></div><div class="home-hero-actions"><a class="text-action" href="#/servicio">Ver mi servicio</a></div></section>
  <section class="home-account" aria-labelledby="home-account-title"><div><h2 id="home-account-title">Mi cuenta</h2><p class="home-account-status home-account-${account.tone}">${icon(account.tone === 'success' ? 'check' : 'info')}${e(accountText)}</p></div>${accountAction}</section>
  ${debitAccess()}
  <nav class="home-actions" aria-label="Accesos rápidos"><h2>¿Qué necesitás hacer?</h2><div>${button('Configurar Wi-Fi','wifi-settings',{secondary:true,iconName:'wifi'})}${download}<a class="button button-secondary" href="${SPEEDTEST_URL}" target="_blank" rel="noopener noreferrer">${icon('activity')}Test de velocidad</a>${button('Necesito ayuda','chat',{secondary:true,iconName:'headphones'})}</div></nav>`;
}
export function billing() {
  const movementsAvailable = runtime.paymentsEnabled || runtime.paymentHistoryEnabled || runtime.paymentHistoryUnavailable;
  const movements = movementsAvailable && runtime.billingView === 'movements';
  const summary = invoiceSummary(invoices, runtime.endReached);
  const focusedSuccess = runtime.paymentFocus?.fromReturn && runtime.paymentItems.some(a =>
    a.attempt_id === runtime.paymentFocus.attemptId && a.state === 'CONFIRMED');
  const unpostedConfirmed = !focusedSuccess && runtime.paymentItems.some(a => a.state === 'CONFIRMED' && a.accreditation_state === 'WAITING' &&
    !invoices.some(i => i.id === a.idt && i.status === 'Pagada'));
  const canPay = paymentReady() && invoices.some(item => ['pay','payment-resume'].includes(invoicePaymentAction(item).action));
  const tabs = movementsAvailable ? `<div class="billing-tabs" role="tablist" aria-label="Facturación"><button type="button" id="billing-tab-invoices" role="tab" aria-selected="${!movements}" aria-controls="billing-panel-invoices" data-action="billing-tab" data-view="invoices">Facturas</button><button type="button" id="billing-tab-movements" role="tab" aria-selected="${movements}" aria-controls="billing-panel-movements" data-action="billing-tab" data-view="movements">Movimientos</button></div>` : '';
  const invoiceContent = `<section id="billing-panel-invoices" role="tabpanel" aria-labelledby="billing-tab-invoices"><section class="debt-strip" aria-label="Resumen de deuda"><p>${credit > 0 ? 'Saldo a favor' : 'Deuda total'}</p><p class="amount">${runtime.balanceRetrying ? 'Consultando saldo…' : money(credit > 0 ? credit : debt)}</p>${(!focusedSuccess && summary.confirmed) || summary.checking ? `<p class="billing-breakdown">${e(summary.text)}</p>` : ''}${unpostedConfirmed ? '<p class="field-hint">Tu saldo puede tardar en reflejar pagos recientes.</p>' : ''}</section>${invoiceTable(invoices, true, debitAccess())}${runtime.nextOffset !== null ? button(runtime.invoicesLoading ? 'Cargando…' : 'Cargar más', 'more-invoices', { secondary: true, attrs: runtime.invoicesLoading || runtime.billingRefreshing ? 'disabled' : '' }) : ''}${canPay ? `<p class="billing-note">${icon('external-link')} Al elegir Pagar, vas al portal de SIRO, nuestro proveedor de pagos. Si ya pagaste, consultá Movimientos antes de volver a intentar.</p>` : ''}</section>`;
  const movementContent = `<section id="billing-panel-movements" role="tabpanel" aria-labelledby="billing-tab-movements">${paymentPanel()}</section>`;
  return `<div class="billing-heading"><div><h1 tabindex="-1">Facturas</h1></div>${runtime.mode === 'phantom' ? `<button type="button" class="billing-refresh" data-action="billing-refresh" aria-label="Actualizar facturas y movimientos" title="Actualizar" ${runtime.billingRefreshing || runtime.invoicesLoading ? 'disabled aria-busy="true"' : ''}>${icon('refresh-cw')}</button>` : ''}</div>${tabs}${movements ? (runtime.returnAttempt ? paymentStatusBanner() : '') + movementContent : paymentStatusBanner() + invoiceContent}`;
}
export function service() { return servicePage(); }
export function support() {
  const faq = [
    ['internet','No tengo Internet, ¿qué puedo hacer?','Comprobá que la ONT o el router estén encendidos y revisá los cables visibles. Si ves una luz de alarma o seguís sin conexión, podemos ayudarte. No hagas un reset de fábrica.',button('Necesito ayuda','chat',{secondary:true,attrs:'data-chat-topic="technical-support"'})],
    ['wifi','El Wi-Fi anda lento o no llega bien','Internet y cobertura Wi-Fi no son lo mismo. Ubicá el router en un lugar despejado, lejos de obstáculos. La banda de 2,4 GHz suele llegar más lejos; la de 5 GHz puede rendir mejor cerca del equipo. Mesh puede ayudar a ampliar la cobertura.',button('Necesito ayuda','chat',{secondary:true,attrs:'data-chat-topic="technical-support"'})],
    ['change-wifi','¿Cómo cambio el nombre o contraseña de mi Wi-Fi?','Al guardar los cambios, vas a tener que volver a conectar tus dispositivos.',button('Configurar Wi-Fi','wifi-settings',{secondary:true})],
    ['speed','¿Cómo hago un test de velocidad?','Pausá las descargas y, para medir con más precisión, usá cable o acercate al router.',`<a class="button button-secondary" href="${SPEEDTEST_URL}" target="_blank" rel="noopener noreferrer">${icon('external-link')}Abrir test de USITTEL</a>`],
    ['invoices','¿Dónde veo mis facturas?','En Facturas podés consultar los períodos disponibles y descargar cada documento cuando esté habilitado.','<a class="button button-secondary" href="#/facturas">Ver facturas</a>'],
    ['payment','¿Cómo pago una factura?','Abrí Facturas y elegí Pagar en una factura pendiente. El pago se completa en SIRO. Al volver, revisá el estado en Facturas. Si ya pagaste, evitá repetir el pago.','<a class="button button-secondary" href="#/facturas">Ir a Facturas</a>'],
    ['symmetric','¿Qué significa Internet simétrico?','Cuando el plan es simétrico, tiene la misma velocidad nominal de subida y bajada. El rendimiento medido puede variar según el dispositivo y la conexión Wi-Fi.',''],
    ['change-service','Quiero cambiar o mejorar mi servicio','Podés consultar por mayor velocidad, TV, Set Top Box, Mesh u otros adicionales disponibles. Un operador te ayudará con la gestión.',button('Abrir chat','chat',{secondary:true,attrs:'data-chat-topic="additional-service"'})],
    ['assistance','Necesito asistencia técnica','Contanos qué sucede con tu servicio y te ayudaremos desde el chat.',button('Abrir chat','chat',{secondary:true,attrs:'data-chat-topic="technical-support"'})],
  ];
  const demoTicket = runtime.mode === 'demo' && ticket ? `<section class="ticket-summary support-demo-ticket" aria-labelledby="ticket-title"><div class="ticket-top"><span class="eyebrow">Ticket activo · ${e(ticket.id)}</span>${status(ticket.status)}</div><h2 id="ticket-title">${e(ticket.title)}</h2><p class="muted">Abierto el ${e(ticket.opened)} · Última actualización ${e(ticket.updated)}</p><button class="text-action" data-action="ticket">Ver seguimiento ${icon('arrow-right')}</button></section>` : '';
  return `<h1 tabindex="-1">Soporte</h1><section class="support-intro" aria-labelledby="chat-title"><div><h2 id="chat-title">¿Necesitás ayuda?</h2><p>Podemos ayudarte desde nuestro chat.</p></div>${attentionButton()}</section><section class="support-faq" aria-labelledby="help-title"><p class="eyebrow">Respuestas rápidas</p><h2 id="help-title">Preguntas frecuentes</h2><div class="faq-list">${faq.map(([id,title,answer,cta])=>`<details class="faq-item" name="support-faq" id="faq-${id}"><summary role="button" aria-expanded="false" aria-controls="faq-${id}-answer">${e(title)}${icon('chevron-down')}</summary><div class="faq-answer" id="faq-${id}-answer"><p>${e(answer)}</p>${cta}</div></details>`).join('')}</div></section>${demoTicket}`;
}
export function account() {
  const detail=(label,value)=>typeof value==='string' && value.trim() ? `<div><dt>${label}</dt><dd>${e(value)}</dd></div>` : '';
  const selected=runtime.selectedServiceId;
  const details=[detail('Titular',customer.name),detail('Correo electrónico',customer.email),detail('Teléfono',customer.phone),
    selected!==null && selected!==undefined && selected!=='' ? detail('Contrato seleccionado',String(selected)) : '',detail('Domicilio del servicio',addressLabel(customer.address))].join('');
  return `<h1 tabindex="-1">Mi cuenta</h1><div class="account-layout"><section class="account-profile" aria-labelledby="details-title"><h2 id="details-title">Mis datos</h2>${details?`<dl class="account-details">${details}</dl>`:'<p class="muted">Los datos de la cuenta no están disponibles en este momento.</p>'}</section><div class="account-actions"><div class="account-shortcuts">${button('Actualizar datos','chat',{attrs:'data-chat-topic="update-account"'})}${button('Ayuda con el acceso','chat',{secondary:true,attrs:'data-chat-topic="access-help"'})}</div><section class="account-help" id="push-settings" aria-labelledby="push-title" hidden><h2 id="push-title">Notificaciones</h2><p role="status"></p><button type="button" class="button button-secondary" disabled>Activar en este dispositivo</button></section><button type="button" class="logout text-action" data-action="logout">${icon('log-out')} Cerrar sesión</button></div></div>`;
}

