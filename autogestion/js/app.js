import { requestTracking } from './service-view.js';
import { openDebit } from './debit.js';
import { request, invoicePdf, paymentReceiptPdf } from './api.js';
import { customer, invoices, ticket, money, cents, debt, updateBalance, runtime, initialize, clearData, applyOverview, appendInvoices, planLabel, addressLabel } from './data.js';
import { shell, contractLabel, routes, status, icon, button, input, invoicePayButton, invoiceVisibleStatus, invoiceActionsAllowed, invoiceAlreadyPaid, operationAlert, escapeHTML as e } from './components.js';
import { login, home, directInvoice, directCandidate, billing, service, support, account } from './views.js';
import { downloadDocument } from './documents.js';
import { configureCentralChatIdentity, resetCentralChatIdentity, openCentralChat, closeCentralChat, cancelPendingChat } from './central-chat.js?v=20261105-mi-chat-profile';
import { WIFI_SSID_PREFIX, validateWifiSsid, validateWifiPassword } from './wifi-input.js';
import { canReopenReturned } from './payment-view.js';
import { paymentReturnAttempt, resolvePaymentFlow, validPaymentAttempt, readReturns, saveReturns, pendingReturn } from './payment-flow.js';
import { renderPush, setPushEnabled } from './push.js';

const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const toastElement = document.querySelector('#toast');
const githubPagesDemo = location.hostname.endsWith('.github.io');
const views = { inicio: home, facturas: billing, servicio: service, soporte: support, cuenta: account };
const entryUrl = new URL(location.href);
const pushRoute = entryUrl.searchParams.get('notificacion');
let notificationRoute = ['inicio', 'facturas', 'servicio', 'cuenta'].includes(pushRoute) ? pushRoute :
  ['#/servicio', '#/soporte', '#/cuenta'].includes(entryUrl.hash) ? entryUrl.hash.slice(2) : null;
if (entryUrl.searchParams.has('notificacion')) {
  entryUrl.searchParams.delete('notificacion');
  history.replaceState(history.state, '', entryUrl);
}
let resumeBilling = location.hash === '#/facturas';
let authenticated = false;
let paymentBusy = false;
let openingCheckout = false;
let checkoutNavigation = 0;
let dialogIntent = 0;
let needsBootstrap = false;
runtime.returnedIds = readReturns();
let paymentRefresh = 0;
let retryTimer;
let returnListRetries = 0;
let historyLoading = null;
let serviceBusy = false;
let failedSelection = null;
let resyncingService = false;
let repaintOnClose = false;
// Navigation hint only; authorization and all outcome checks remain on the server.
runtime.returnAttempt = paymentReturnAttempt(location.hash) ||
  (resumeBilling && /^[a-f0-9]{32}$/.test(history.state?.paymentReturn) ? history.state.paymentReturn : null);
if (runtime.returnAttempt) {
  runtime.billingView = 'invoices';
  history.replaceState({ ...history.state, paymentReturn: runtime.returnAttempt }, '', '#/facturas');
}
function applyServices(data) {
  failedSelection = null;
  if (typeof data.debit_enrollment === 'boolean') runtime.debitEnrollment = data.debit_enrollment;
  runtime.debitSandbox = data.debit_sandbox === true && data.mode === 'demo' && location.host === '127.0.0.1:4197';
  if (typeof data.payments_enabled === 'boolean') runtime.paymentsEnabled = data.payments_enabled;
  if (typeof data.phantom_posting_enabled === 'boolean') runtime.phantomPostingEnabled = data.phantom_posting_enabled;
  if (typeof data.payment_history_enabled === 'boolean') runtime.paymentHistoryEnabled = data.payment_history_enabled;
  runtime.paymentHistoryUnavailable = data.payment_history_unavailable === true;
  runtime.services = data.services || [];
  runtime.selectedServiceId = data.selectedServiceId || null;
  runtime.servicesUnavailable = data.servicesUnavailable === true;
}
let dataGeneration = 0;
let wifiPreparation = null;
let connectionRevision = 0;
const readDelays = new Map();
function readKey(action) {
  return action === 'connection-refresh' ? action + ':' + runtime.selectedServiceId : action;
}
function delayRead(action, ms) {
  const key = readKey(action);
  clearTimeout(readDelays.get(key));
  readDelays.set(key, setTimeout(() => {
    readDelays.delete(key);
    if (key !== readKey(action) || (action === 'connection-refresh' ? runtime.connectionRefreshing : runtime.requestRefreshing)) return;
    app.querySelectorAll('[data-action="' + action + '"]').forEach(control => { control.disabled = false; });
  }, ms));
}
function applyReadDelays() {
  for (const action of ['connection-refresh','request-refresh']) {
    if (readDelays.has(readKey(action))) {
      app.querySelectorAll('[data-action="' + action + '"]').forEach(control => { control.disabled = true; });
    }
  }
}

let speedTimer;

let toastTimer;
let lastTrigger;
let activeRoute;

function toast(message) {
  clearTimeout(toastTimer);
  if (dialog.open && dialog.dataset.invoiceId) {
    let notice = dialog.querySelector('[data-detail-notice]');
    if (!notice) {
      notice = document.createElement('p');
      notice.dataset.detailNotice = '';
      notice.setAttribute('role', 'alert');
      dialog.append(notice);
    }
    notice.textContent = message;
    return;
  }
  toastElement.textContent = message;
  toastElement.classList.add('visible');
  toastTimer = setTimeout(() => toastElement.classList.remove('visible'), 4500);
}
// Only the latest requested dialog on the same route may open.
function beginDialogRequest() {
  const intent = ++dialogIntent, generation = dataGeneration, hash = location.hash;
  return () => intent === dialogIntent && generation === dataGeneration && authenticated && location.hash === hash;
}
function openDialog(title, content, trigger = document.activeElement) {
  ++dialogIntent;
  delete dialog.dataset.invoiceId;
  if (!dialog.open) lastTrigger = trigger;
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">${title}</h2><button type="button" class="close-dialog" data-action="close" aria-label="Cerrar">${icon('x')}</button></div>${content}`;
  if (runtime.mode === 'phantom') dialog.querySelectorAll('[data-action]').forEach(control => {
    if (unavailable.includes(control.dataset.action)) { control.disabled = true; control.title = 'Todavía no disponible en esta etapa'; }
  });
  if (!dialog.open) dialog.showModal();
  dialog.querySelector('.close-dialog').focus();
}
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  ++dialogIntent;
  const invoiceId = dialog.dataset.invoiceId;
  delete dialog.dataset.invoiceId;
  dialog.innerHTML = '';
  if (repaintOnClose && authenticated) render();
  repaintOnClose = false;
  if (invoiceId) app.querySelector(`[data-action="invoice"][data-id="${CSS.escape(invoiceId)}"]`)?.focus({preventScroll:true});
  else if (lastTrigger?.isConnected) lastTrigger.focus();
});
dialog.addEventListener('click', event => { if (event.target === dialog) { const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close(); } });
document.addEventListener('toggle', event => {
  const item = event.target;
  if (!(item instanceof HTMLDetailsElement) || !item.matches('.faq-item')) return;
  if (item.open) document.querySelectorAll('.faq-item[open]').forEach(other => { if (other !== item) other.open = false; });
  item.querySelector('summary')?.setAttribute('aria-expanded', String(item.open));
}, true);
const unavailable = ['wifi', 'speedtest', 'ticket', 'download-receipt', 'receipt'];
function render() {
  const demoStrip = document.querySelector('.demo-strip');
  demoStrip.textContent = runtime.mode === 'demo' ? 'Vista de prueba · Datos de ejemplo' : '';
  demoStrip.hidden = runtime.mode !== 'demo';
  clearInterval(speedTimer);
  if (dialog.open) dialog.close();
  let route = location.hash.replace('#/', '') || 'login';
  if (!authenticated) route = 'login';
  else if (route === 'login' || !views[route]) route = 'inicio';
  if (location.hash !== `#/${route}`) history.replaceState(null, '', `#/${route}`);
  const changed = activeRoute !== route;
  if (changed) {
    ++checkoutNavigation;
    ++dialogIntent;
    cancelPendingChat();
    if (route === 'facturas' && runtime.billingView === 'movements') runtime.movementPage = 0;
  }
  activeRoute = route;
  if (changed && route === 'facturas' && runtime.paymentFocus?.fromReturn) schedulePaymentCheck();
  const otherWarnings = runtime.warnings.some(code => code !== 'ACCOUNT_RECONCILIATION' &&
    code !== 'BALANCE_UNAVAILABLE');
  const notice = otherWarnings ? '<p class="demo-notice" role="status">Parte de la información no está disponible o requiere revisión.</p>' : '';
  if (route === 'facturas' && runtime.returnAttempt && history.state?.paymentReturn !== runtime.returnAttempt) {
    history.replaceState({ ...history.state, paymentReturn: runtime.returnAttempt }, '');
  }
  const content = runtime.loading ? '<h1 tabindex="-1">Cargando tu información…</h1><p role="status">Un momento, por favor.</p>' : runtime.error ? `<h1 tabindex="-1">Información no disponible</h1><p role="alert">${e(runtime.error)}</p><div class="dialog-actions">${button('Volver a intentar', 'retry')}${button('Cerrar sesión', 'logout', { secondary: true })}</div>` : notice + views[route]?.();
  app.innerHTML = route === 'login' ? login() : shell(route, content);
  renderPush();
  if (route === 'inicio' && !runtime.loading && !runtime.error) void checkDirectInvoice();
  applyReadDelays();
  if (runtime.mode === 'phantom') {
    app.querySelectorAll('[data-action]').forEach(control => {
      if (unavailable.includes(control.dataset.action)) { control.disabled = true; control.title = 'Todavía no disponible en esta etapa'; }
      if (paymentBusy && ['pay', 'payment-resume', 'payment-check', 'billing-refresh', 'download-payment-receipt'].includes(control.dataset.action)) control.disabled = true;
      if (openingCheckout && control.dataset.action === 'choose-service') control.disabled = true;
    });
  }
  document.title = `Mi USITTEL · ${routes.find(([id]) => id === route)?.[1] || 'Ingresar'}`;
  const returning = history.state?.debitReturn;
  if (returning && authenticated && !runtime.loading && !runtime.error && returning.id === runtime.selectedServiceId) {
    const state = {...history.state};
    delete state.debitReturn;
    history.replaceState(state, '');
    window.scrollTo(0, returning.y);
    app.querySelector('[data-action="debit-open"]')?.focus({preventScroll:true});
  } else if (changed) { window.scrollTo(0, 0); app.querySelector('h1')?.focus({ preventScroll: true }); }
}
function getInvoice(id) { return invoices.find(item => item.id === id); }
function invoiceDetail(item) {
  const visible = invoiceVisibleStatus(item);
  return `<div class="document-summary"><h3>${e(item.period)}</h3><p class="amount">${money(item.amount)}</p>${status(visible.label)}${visible.hint ? `<p class="field-hint">${e(visible.hint)}</p>` : ''}</div><dl class="dialog-details">${[['Comprobante', item.number], ['Tipo', item.type], ['Primer vencimiento', item.due], ['Segundo vencimiento', item.secondDue]].filter(([, value]) => value != null && String(value).trim()).map(([key, value]) => `<div><dt>${key}</dt><dd>${e(value)}</dd></div>`).join('')}</dl><p class="field-hint">Importe total de la factura. El saldo de tu cuenta se muestra en Facturas.</p><div class="dialog-actions">${item.status === 'Pendiente' && visible.label !== 'Pagada' ? invoicePayButton(item) : ''}${button('Descargar factura','download-invoice',{secondary:true,attrs:`data-id="${e(item.id)}" ${item.downloadAvailable ? '' : 'disabled'}`})}</div>`;
}

// A payment response may arrive while an invoice or an unrelated form is open.
// Update the invoice in place. Never discard an unfinished Wi-Fi form.
function paintBilling() {
  if (!authenticated || !['inicio', 'facturas'].includes(activeRoute)) return;
  checkSettledBalance();
  if (!dialog.open) {
    const tab = document.activeElement?.closest('.billing-tabs [role="tab"]')?.id;
    render();
    if (tab) document.getElementById(tab)?.focus({ preventScroll: true });
    return;
  }
  const item = getInvoice(dialog.dataset.invoiceId);
  const content = dialog.querySelector('#invoice-content');
  repaintOnClose = true;
  if (!item || !content) return;
  const activeAction = content.contains(document.activeElement) && document.activeElement.dataset.action;
  content.innerHTML = invoiceDetail(item);
  if (activeAction) {
    const action = content.querySelector(`[data-action="${CSS.escape(activeAction)}"]:not(:disabled)`);
    (action || dialog.querySelector('.close-dialog')).focus({ preventScroll: true });
  }
}

function invoiceDialog(item, receipt = false) {
  if (!item || (receipt && item.status !== 'Pagada')) return;
  if (runtime.mode === 'phantom') {
    openDialog('Detalle de factura', '<div id="invoice-content" aria-live="polite">' + invoiceDetail(item) + '</div>');
    dialog.dataset.invoiceId = item.id;
    repaintOnClose = true;
    return;
  }
  openDialog(receipt ? 'Comprobante de pago' : 'Detalle de factura', `<p class="demo-caption">Documento de ejemplo · Sin validez fiscal</p><div class="document-summary"><h3>${item.period}</h3><p class="amount">${money(item.amount)}</p>${status(item.status)}</div><dl class="dialog-details"><div><dt>Servicio</dt><dd>${e(planLabel(customer.plan))}</dd></div><div><dt>Domicilio</dt><dd>${e(addressLabel(customer.address))}</dd></div><div><dt>Vencimiento</dt><dd>${item.due}</dd></div>${receipt ? `<div><dt>Fecha de pago de ejemplo</dt><dd>${item.paidAt}</dd></div>` : '<div><dt>Concepto</dt><dd>Abono mensual</dd></div>'}</dl><div class="dialog-actions">${!receipt && item.status !== 'Pagada' ? button('Pagar', 'pay', { iconName: 'external-link', attrs: `data-id="${item.id}"` }) : ''}${button(receipt ? 'Descargar comprobante' : 'Descargar factura', receipt ? 'download-receipt' : 'download-invoice', { secondary: !receipt && item.status !== 'Pagada', iconName: 'download', attrs: `data-id="${item.id}"` })}</div>`);
}
function wifiForm(requestId,dualBand) {
  const field=(label,name,type)=>`${input(label,name,{type,autocomplete:'new-password',extra:`autocapitalize="off" spellcheck="false" aria-describedby="wifi-password-rules ${name}-error"`})}<p class="wifi-field-error" id="${name}-error" role="alert" hidden></p>`;
  const ssidField=(label,name)=>`<div class="field"><label for="${name}">${label}</label><div class="wifi-ssid-input"><span id="${name}-prefix">${WIFI_SSID_PREFIX}</span><input id="${name}" name="${name}" type="text" required autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="${name}-prefix ${name}-error ${name}-preview"></div></div><p class="wifi-field-error" id="${name}-error" role="alert" hidden></p><p class="wifi-ssid-preview field-hint" id="${name}-preview" hidden></p>`;
  return `<form id="wifi-live-form" novalidate data-request-id="${e(requestId)}" data-generation="${dataGeneration}">
    <p class="field-hint">Ingresá los nuevos datos de tu red.</p>
    ${ssidField('Nombre de red 2,4 GHz','ssid')}
    ${dualBand?ssidField('Nombre de red 5 GHz','ssid5'):''}
    ${field('Nueva contraseña','wifi-new-password','password')}
    <p id="wifi-password-rules" class="field-hint">Usá entre 8 y 20 caracteres, sin espacios ni tildes.</p>
    ${field('Repetí la contraseña','wifi-repeat','password')}
    <label class="wifi-confirm"><input type="checkbox" name="confirmed" required> Entiendo que mis dispositivos se desconectarán y tendré que volver a conectarlos.</label>
    <div role="status" aria-live="polite" id="wifi-result"></div>
    ${button('Guardar cambios','',{type:'submit'})}</form>`;
}
function wifiFieldResult(form,name) {
  const field = form.elements[name];
  // The prefix is stripped once on input, never again during submission.
  const value=field.value;
  const validation=name.startsWith('ssid')?validateWifiSsid(WIFI_SSID_PREFIX+value):validateWifiPassword(value);
  const error = name === 'wifi-repeat'
    ? (value !== form.elements['wifi-new-password'].value ? 'Las contraseñas de Wi-Fi no coinciden.' : null)
    : validation.error;
  const message=form.querySelector(`[id="${name}-error"]`);
  message.textContent=error||'';message.hidden=!error;
  if(error) form.elements[name].setAttribute('aria-invalid','true');
  else form.elements[name].removeAttribute('aria-invalid');
  if(name.startsWith('ssid')) {
    const preview=form.querySelector(`[id="${name}-preview"]`);
    preview.hidden=!!error || !validation.changed;
    preview.textContent=preview.hidden?'':`Nombre que se aplicará: ${validation.value}`;
  }
  return error?null:validation.value;
}
function paintTracking() {
  const host = document.getElementById('request-tracking');
  if (host) host.innerHTML = requestTracking();
  applyReadDelays();
}
function rememberRequest(item) {
  runtime.serviceRequests = [item, ...runtime.serviceRequests.filter(r => r.id !== item.id)];
  runtime.requestError = '';
  paintTracking();
}
async function refreshRequest(id) {
  if (runtime.mode !== 'phantom' || !authenticated || runtime.requestRefreshing) return;
  if (id && (!runtime.serviceRequests.some(r => r.id === id) || readDelays.has('request-refresh'))) return;
  if (id) delayRead('request-refresh', 5000);
  const generation = dataGeneration;
  runtime.requestRefreshing = id || 'list';
  runtime.requestError = '';
  paintTracking();
  try {
    const data = id ? await request('request-refresh', { requestId: id }) : await request('service-requests');
    if (generation !== dataGeneration || !authenticated) return;
    if (id) {
      if (data.id !== id) throw new Error();
      runtime.serviceRequests = runtime.serviceRequests.map(r => r.id === id ? data : r);
    } else {
      if (!Array.isArray(data.items)) throw new Error();
      runtime.serviceRequests = data.items;
      runtime.serviceRequestsUnavailable = false;
      if (!data.items.length) toast('No hay solicitudes para este servicio.');
    }
  } catch (error) {
    if (generation !== dataGeneration || !authenticated) return;
    if (isSessionError(error)) return handleError(error);
    runtime.requestError = error.code === 'SERVICE_RATE_LIMIT' ? error.message
      : 'No pudimos actualizar el estado. Volvé a intentar o consultá con Soporte.';
  } finally {
    if (generation === dataGeneration) {
      runtime.requestRefreshing = null;
      paintTracking();
    }
  }
}
function showRequests() {
  dialog.close();
  const focus = () => document.getElementById('requests-title')?.focus();
  if (activeRoute === 'servicio') focus();
  else {
    window.addEventListener('hashchange', focus, {once:true});
    location.hash = '/servicio';
  }
}
async function submitWifi(form,data) {
  const submit=form.querySelector('[type="submit"]');if(submit.disabled)return;
  const result=form.querySelector('#wifi-result');
  const names=['ssid',...(form.elements.ssid5?['ssid5']:[]),'wifi-new-password','wifi-repeat'];
  const values={};let firstInvalid=null;
  for(const name of names) {values[name]=wifiFieldResult(form,name);if(values[name]===null && firstInvalid===null) firstInvalid=form.elements[name];}
  if(firstInvalid) {result.textContent='';firstInvalid.focus();return;}
  if(data.get('confirmed')!=='on') {result.innerHTML=operationAlert('error','Confirmá que tendrás que volver a conectar tus dispositivos.');form.elements.confirmed.focus();return;}
  submit.disabled=true;const generation=Number(form.dataset.generation);
  const fields = Array.from(form.elements);
  for (const control of fields) control.disabled=true;
  const finish = () => {
    if (!form.isConnected) return;
    form.replaceWith(result);
    result.classList.add('dialog-actions');
    result.insertAdjacentHTML('beforeend', button('Cerrar','close',{secondary:true}));
    result.tabIndex = -1;
    result.focus();
  };
  wifiPreparation = null;
  result.innerHTML=operationAlert('info','Aplicando cambios…');
  try {
    const response=await request('wifi-change',{requestId:form.dataset.requestId,ssid:values.ssid,ssid5:values.ssid5||'',password:values['wifi-new-password'],confirmed:true});
    if(generation!==dataGeneration||!authenticated)return;
    if(response.assistance) rememberRequest(response.assistance);
    if (!form.isConnected || !dialog.open) {
      toast(response.state === 'APPLIED'
        ? 'Wi-Fi actualizado. Volvé a conectar tus dispositivos.'
        : 'Verificá si tu red Wi-Fi cambió antes de volver a intentarlo.');
      return;
    }
    form.reset();
    for(const preview of form.querySelectorAll('.wifi-ssid-preview')) {preview.textContent='';preview.hidden=true;}
    result.innerHTML=response.state==='APPLIED'
      ? operationAlert('success','Wi-Fi actualizado correctamente.','Los nuevos datos se aplicaron. Volvé a conectar tus dispositivos con el nuevo nombre y contraseña.')
      : operationAlert('warning','No pudimos confirmar el resultado del cambio.','Antes de volver a intentarlo, verificá si tu red Wi-Fi ya cambió.');
    if(response.assistance) {
      result.insertAdjacentHTML('beforeend', '<p class="field-hint">Podés seguir la solicitud de ayuda en Mi servicio.</p>' +
        button('Ver solicitud', 'show-requests', {secondary:true}));
    } else if (response.state !== 'APPLIED') {
      result.insertAdjacentHTML('beforeend', button('Consultar con Soporte','chat',{secondary:true,attrs:'data-chat-topic="technical-support"'}));
    }
    finish();
  } catch(error) {
    if(generation!==dataGeneration || !authenticated)return;
    // Only a documented pre-write rejection can be shown as an error here.
    // A transport/server failure after submission has an uncertain outcome.
    const rejectedBeforeWrite=['WIFI_INPUT','WIFI_UNAVAILABLE','WIFI_EXPIRED','WIFI_RATE_LIMIT','CSRF','SERVICE_CHANGED'].includes(error.code);
    if (!form.isConnected || !dialog.open) {
      toast(rejectedBeforeWrite ? 'No se aplicó el cambio de Wi-Fi.' : 'Verificá si tu red Wi-Fi cambió antes de volver a intentarlo.');
      return;
    }
    result.innerHTML=error.code==='WIFI_INPUT'
      ? operationAlert('error','Revisá los datos de Wi-Fi.',error.message)
      : rejectedBeforeWrite
        ? operationAlert('error','No pudimos realizar el cambio de Wi-Fi.',error.code==='WIFI_UNAVAILABLE'?'Este equipo todavía no está habilitado para el cambio desde Mi USITTEL. Contactanos para recibir ayuda.':error.message)
        : operationAlert('warning','No pudimos confirmar el resultado del cambio.','Antes de volver a intentarlo, verificá si tu red Wi-Fi ya cambió.');
    if (error.code==='WIFI_INPUT') {
      for (const control of fields) control.disabled=false;
    } else if (isSessionError(error)) {
      await handleError(error);
    } else {
      if (error.code==='WIFI_EXPIRED') result.insertAdjacentHTML('beforeend', button('Volver a configurar','wifi-settings'));
      else if (!rejectedBeforeWrite || error.code==='WIFI_UNAVAILABLE') result.insertAdjacentHTML('beforeend', button('Consultar con Soporte','chat',{secondary:true,attrs:'data-chat-topic="technical-support"'}));
      finish();
    }
  } finally {
    for(const key of ['wifi-new-password','wifi-repeat']) {data.delete(key);if(form.elements[key])form.elements[key].value='';}
  }
}
document.addEventListener('click', async event => {
  if (event.target.closest('a[href="#/facturas"]') && !event.defaultPrevented &&
      !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.button === 0) {
    runtime.billingView = 'invoices';
    if (location.hash === '#/facturas') render();
  }
  if (event.target.closest('.skip-link')) {
    event.preventDefault();
    const main = document.querySelector('#main');
    main.setAttribute('tabindex', '-1');
    main.focus();
    return;
  }
  const target = event.target.closest('[data-action]');
  if (!target || target.disabled) return;
  const action = target.dataset.action;
  const originRoute = activeRoute;
  if (action === 'debit-open') return openDebit(dialog, openDialog);
  if (action === 'show-requests') return showRequests();
  if (action === 'request-refresh') return refreshRequest(target.dataset.id);
  if (action === 'requests-retry') return refreshRequest(null);
  if (action === 'chat-launcher') {
    const success = target.getAttribute('aria-expanded') === 'true' ? await closeCentralChat() : await openCentralChat();
    if (!success && activeRoute === originRoute) toast('El chat no está disponible en este momento. Volvé a intentar más tarde.');
    return;
  }
  if (action === 'chat' || action === 'sales') {
    if (dialog.open) dialog.close();
    if (!await openCentralChat(target.dataset.chatTopic) && activeRoute === originRoute) toast('El chat no está disponible en este momento. Volvé a intentar más tarde.');
    return;
  }
  if (action === 'show-login-help') {
    openDialog('Dónde encontrar tus datos de acceso', `<div class="login-invoice-guide"><p>En tu factura, buscá tu usuario y contraseña en <strong>Información para el cliente</strong>.</p><a class="login-invoice-example" href="assets/factura-ejemplo-acceso.png" target="_blank" rel="noopener noreferrer" aria-label="Ver imagen de ejemplo completa"><svg viewBox="0 600 230 82" role="img" aria-label="Ejemplo del recuadro de la factura con Usuario y Contraseña"><image href="assets/factura-ejemplo-acceso.png" width="551" height="705"></image></svg><span>Ver imagen de ejemplo completa</span></a><p class="field-hint">Los datos de la imagen son solo de ejemplo.</p><div class="dialog-actions">${button('Contactanos', 'chat', { secondary: true, attrs: 'data-chat-topic="access-help"' })}</div></div>`);
    return;
  }
  const item = getInvoice(target.dataset.id);
  if (action === 'connection-refresh') {
    if(runtime.connectionRefreshing || readDelays.has(readKey(action)))return;
    if(runtime.mode!=='phantom')return toast('Vista de demostración: no consulta un equipo real.');
    delayRead(action, 10000);
    const generation=dataGeneration, revision=++connectionRevision;
    runtime.connectionRefreshing=true;runtime.connectionError='';render();
    try {
      const result=await request('service-connection',{});
      if(generation===dataGeneration && authenticated && revision===connectionRevision) runtime.connectionDetails=result;
    } catch(error) {
      if (generation===dataGeneration && isSessionError(error)) await handleError(error);
      else if(generation===dataGeneration && revision===connectionRevision && error.code!=='SERVICE_RATE_LIMIT'){
        runtime.connectionError='No pudimos actualizar el estado. El dato anterior puede estar desactualizado.';
        await handleError(error);
      }
    }
    finally {
      if(generation===dataGeneration) {
        runtime.connectionRefreshing=false;
        if (dialog.open) repaintOnClose = true;
        else if (['servicio', 'inicio'].includes(activeRoute)) render();
      }
    }
    return;
  }
  if(action==='wifi-settings') {
    if(runtime.mode!=='phantom')return toast('La configuración real requiere iniciar sesión en tu cuenta.');
    target.disabled=true;const current=beginDialogRequest();
    try {
      // Reopening an unsubmitted form within the server's read interval needs no second call.
      if (wifiPreparation?.generation !== dataGeneration || wifiPreparation.until <= Date.now()) {
        const pending = { generation: dataGeneration, until: Infinity, promise: request('wifi-prepare', {}) };
        wifiPreparation = pending;
        pending.promise.then(() => { pending.until = Date.now() + 10000; }, () => {
          if (wifiPreparation === pending) wifiPreparation = null;
        });
      }
      const preparation = await wifiPreparation.promise;
      if(!current())return;
      clearTimeout(toastTimer);
      toastElement.classList.remove('visible');
      toastElement.textContent = '';
      openDialog('Configurar Wi-Fi',wifiForm(preparation.requestId,preparation.dualBand===true), target);
    } catch(error) {
      if (current()) {
        if (error.code === 'WIFI_UNAVAILABLE') {
          openDialog('Configurar Wi-Fi', '<p>Este equipo necesita asistencia para cambiar el Wi-Fi.</p>' +
            button('Consultar con Soporte', 'chat', { attrs: 'data-chat-topic="technical-support"' }), target);
          return;
        }
        if (dialog.open && !isSessionError(error)) dialog.close();
        await handleError(error);
      }
    }
    finally {if(target.isConnected)target.disabled=false;}
    return;
  }
  if (action === 'choose-service') {
    if (serviceBusy || openingCheckout || runtime.services.length < 2) return;
    openDialog('Elegí un servicio', `<div class="service-options">${runtime.services.map(s => `<button type="button" class="service-option" data-action="select-service" data-id="${e(s.id)}" aria-pressed="${s.id === runtime.selectedServiceId}"><strong>${s.id === runtime.selectedServiceId ? '&#10003; ' : ''}${contractLabel(s)}</strong></button>`).join('')}</div>`);
    return;
  }
  const retrySelection = action === 'retry' && failedSelection?.generation === dataGeneration;
  if (action === 'select-service' || retrySelection) {
    if (serviceBusy || openingCheckout) return;
    const serviceId = retrySelection ? failedSelection.id : target.dataset.id;
    if (serviceId === String(runtime.selectedServiceId) && !failedSelection) return dialog.close();
    failedSelection = null;
    // An unmatched SIRO return can belong to a different service. Keep looking
    // only in the service the customer explicitly chooses.
    history.replaceState({ ...history.state, paymentReturn: runtime.returnAttempt }, '');
    runtime.paymentFocus = null;
    returnListRetries = 0;
    resyncingService = false;
    serviceBusy = true; ++dataGeneration; clearData(); runtime.loading = true; runtime.error = ''; render();
    const generation = dataGeneration;
    try {
      const selected = await request('select-service', { serviceId });
      if (generation !== dataGeneration || !authenticated) return;
      if (String(selected.selectedServiceId) !== serviceId) throw new Error('No pudimos cambiar de servicio.');
      applyServices(selected);
      await loadOverview();
    } catch (error) {
      if (generation !== dataGeneration) return;
      runtime.loading = false;
      if (isSessionError(error)) return await handleError(error);
      failedSelection = { id: serviceId, generation };
      runtime.error = 'No pudimos cambiar al servicio ' + serviceId + '.';
      render();
    }
    finally { serviceBusy = false; }
    return;
  }
  if (runtime.mode === 'phantom' && unavailable.includes(action)) return toast('Esta función todavía no está disponible.');
  if (action === 'payment-invoices') {
    runtime.billingView = 'invoices';
    if (activeRoute === 'facturas') render();
    else location.hash = '/facturas';
    return;
  }
  if (action === 'movements-retry') {
    if (runtime.paymentError) await refreshPayments();
    else await loadPaymentHistory();
    return;
  }
  if (action === 'billing-refresh') return updateBilling(true);
  if (action === 'billing-tab') {
    if (!['invoices', 'movements'].includes(target.dataset.view)) return;
    if (runtime.billingView !== target.dataset.view) {
      ++dialogIntent;
      cancelPendingChat();
      if (target.dataset.view === 'movements') runtime.movementPage = 0;
    }
    if (runtime.billingView !== target.dataset.view) ++checkoutNavigation;
    runtime.billingView = target.dataset.view;
    render();
    if (runtime.billingView === 'movements') void loadPaymentHistory();
    document.querySelector(`[data-action="billing-tab"][data-view="${runtime.billingView}"]`)?.focus();
    return;
  }
  if (runtime.mode === 'phantom' && (action === 'pay' || action === 'payment-resume' || action === 'payment-check')) {
    if (!runtime.paymentsEnabled || paymentBusy) return;
    if (action !== 'payment-check') {
      const attempt = runtime.paymentItems.find(a => a.attempt_id === target.dataset.attempt);
      const allowed = action === 'payment-resume' && target.dataset.recovery === 'true'
        ? canReopenReturned(attempt)
        : invoiceActionsAllowed(item, action, target.dataset.attempt);
      if (!allowed || (target.dataset.homePay && directInvoice()?.id !== target.dataset.id)) {
        paintBilling();
        return toast('El estado de pago cambió. Revisá la factura antes de continuar.');
      }
    }
    paymentBusy = true; target.disabled = true; const generation = dataGeneration;
    openingCheckout = action !== 'payment-check';
    if (openingCheckout) app.querySelectorAll('[data-action="choose-service"]').forEach(node => { node.disabled = true; });
    ++paymentRefresh;
    let leaving = false;
    target.textContent = action === 'pay' ? 'Preparando pago...' : 'Consultando...';
    try {
      if (action === 'payment-check') {
        const attemptId = target.dataset.attempt;
        if (!runtime.paymentItems.some(a => a.attempt_id === attemptId)) return;
        if (runtime.paymentFocus?.attemptId !== attemptId) {
          const fromReturn = runtime.returnedIds.has(attemptId);
          runtime.paymentFocus = { attemptId, serviceId: String(runtime.selectedServiceId), fromReturn };
          if (fromReturn && activeRoute === 'facturas') history.replaceState({ ...history.state, paymentReturn: attemptId }, '');
        }
        await refreshPayments({ targetAttemptId: target.dataset.attempt });
        return;
      }
      const navigation = checkoutNavigation;
      const originHash = location.hash;
      const fromDetail = dialog.open;
      const originIntent = dialogIntent;
      const displayed = Number(target.dataset.cents);
      const result = action === 'pay'
        ? await request('payment-create', { idt: target.dataset.id }, displayed)
        : await request('payment-resume', { attempt_id: target.dataset.attempt }, displayed);
      if (generation !== dataGeneration || !authenticated) return;
      const expectedInvoice = action === 'pay' ? target.dataset.id
        : runtime.paymentItems.find(a => a.attempt_id === target.dataset.attempt)?.idt;
      if (!validPaymentAttempt(result) || result.idt !== expectedInvoice || cents(result.amount) !== displayed) {
        throw new Error('No pudimos verificar el intento. Consultá Movimientos antes de volver a pagar.');
      }
      const { checkout_url, ...attempt } = result;
      runtime.paymentItems = [attempt, ...runtime.paymentItems.filter(item => item.attempt_id !== attempt.attempt_id)];
      if (navigation !== checkoutNavigation || originHash !== location.hash ||
          (fromDetail && (!dialog.open || originIntent !== dialogIntent)) || (!fromDetail && dialog.open)) {
        schedulePaymentCheck();
        return;
      }
      runtime.paymentFocus = { attemptId: attempt.attempt_id, serviceId: String(runtime.selectedServiceId), fromReturn: true };
      if (checkout_url && attempt.can_resume === true && !invoiceAlreadyPaid(attempt) && ['PENDING', 'UNCONFIRMED'].includes(attempt.state)) {
        if (!/^https:\/\/siropagos\.bancoroela\.com\.ar\/Home\/Pago\/[a-f0-9]{64}$/.test(checkout_url)) throw new Error('No pudimos validar el portal de pagos.');
        runtime.returnedIds.add(attempt.attempt_id);
        saveReturns(runtime.returnedIds);
        window.location.assign(checkout_url);
        leaving = true;
        return;
      }
      runtime.billingView = 'invoices';
      location.hash = '/facturas';
      schedulePaymentCheck();
    } catch (error) { if (generation === dataGeneration) {
      if (['PAYMENT_NOT_UNPAID', 'PAYMENT_INVOICE_CHANGED', 'INVOICE_HISTORY_CHANGED', 'INVOICE_NOT_FOUND', 'PAYMENT_BALANCE'].includes(error.code)) await loadOverview();
      else if (error.code === 'PAYMENT_START_BALANCE_UNAVAILABLE') {
        error.message = 'No pudimos iniciar el pago. Probá de nuevo en unos minutos.';
      } else if (!isSessionError(error) && (!error.code || error.status >= 500)) {
        error.message = 'No pudimos verificar el pago. Revisá Movimientos antes de volver a pagar.';
        void refreshPayments();
      }
      if (isSessionError(error)) {
        resumeBilling = true;
        location.hash = '/facturas';
      }
      await handleError(error);
    } }
    finally {
      if (!leaving) {
        paymentBusy = false;
        openingCheckout = false;
        app.querySelectorAll('[data-action="choose-service"]').forEach(node => { node.disabled = false; });
        if (authenticated) paintBilling();
      }
    }
    return;
  }
  if (action === 'boot-retry') return boot();
  if (action === 'retry') {
    if (resyncingService) { resyncingService = false; return boot(); }
    return loadOverview();
  }
  if (action === 'more-invoices') {
    if (runtime.invoicesLoading || runtime.billingRefreshing || runtime.nextOffset === null) return;
    const generation = dataGeneration; const offset = runtime.nextOffset;
    runtime.invoicesLoading = true; render();
    try { const page = await request(`invoices?offset=${offset}`); if (generation === dataGeneration && authenticated) appendInvoices(page); }
    catch(error) { if (generation === dataGeneration) await handleError(error); }
    finally { if (generation === dataGeneration) { runtime.invoicesLoading = false; paintBilling(); } }
    return;
  }
  if (action === 'close') return dialog.close();
  if (action === 'toggle-password') {
    const field = document.getElementById(target.dataset.input);
    const show = field.type === 'password';
    field.type = show ? 'text' : 'password';
    target.setAttribute('aria-pressed', String(show));
    target.setAttribute('aria-label', `${show ? 'Ocultar' : 'Mostrar'} contraseña`);
    return;
  }
  if (action === 'invoice') {
    if (!item) return;
    if (runtime.mode === 'demo') return invoiceDialog(item);
    const current = beginDialogRequest(); target.disabled = true;
    try {
      const result = await request(`invoice?id=${encodeURIComponent(item.id)}`);
      if (!current() || result.item?.id !== item.id) return;
      const latest = getInvoice(item.id);
      if (!latest) return;
      // A refresh may have replaced the row while the detail was in flight.
      // Never copy an older amount or status over a more recent overview.
      if (latest === item) Object.assign(latest, result.item);
      invoiceDialog(latest);
      checkSettledBalance();
    } catch(error) { if (current()) await handleError(error); }
    finally { target.disabled = false; }
    return;
  }
  if (action === 'download-payment-receipt') {
    const id = target.dataset.paymentId;
    if (!runtime.paymentHistoryEnabled || !/^\d{1,20}$/.test(id || '')) return;
    const generation = dataGeneration; target.disabled = true;
    try {
      const blob = await paymentReceiptPdf(id);
      if (generation !== dataGeneration || !authenticated) return;
      const url = URL.createObjectURL(blob); const link = document.createElement('a');
      link.href = url; link.download = `comprobante-pago-${id}.pdf`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch(error) {
      if (generation === dataGeneration && !historyExpired(error)) await handleError(error);
    } finally { target.disabled = false; }
    return;
  }
  if (action === 'movement-page') {
    const page = Number(target.dataset.page);
    if (!Number.isInteger(page) || page < 0) return;
    runtime.movementPage = page;
    render();
    document.querySelector('.movement-heading')?.scrollIntoView({ block: 'start' });
    return;
  }
  if (action === 'receipt') return invoiceDialog(item, true);
  if (action === 'download-invoice' || action === 'download-receipt') {
    if (!item || (action === 'download-receipt' && item.status !== 'Pagada')) return;
    if (runtime.mode === 'phantom') {
      if (!item.downloadAvailable || action !== 'download-invoice') return;
      const generation = dataGeneration; target.disabled = true;
      try {
        const blob = await invoicePdf(item.id);
        if (generation !== dataGeneration || !authenticated) return;
        const url = URL.createObjectURL(blob); const link = document.createElement('a');
        link.href = url; link.download = `factura-${item.id}.pdf`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch(error) { if (generation === dataGeneration) await handleError(error); }
      finally { target.disabled = false; }
      return;
    }
    downloadDocument(item, action === 'download-receipt');
    return toast('Descargaste un PDF de ejemplo, sin validez fiscal.');
  }
  if (action === 'pay') {
    if (!item || item.status === 'Pagada') return;
    return openDialog('Pagar factura', `<p>No ingresás datos de tu tarjeta en Mi USITTEL.</p><div class="document-summary"><h3>${item.period}</h3><p class="amount">${money(item.amount)}</p><p class="muted">Vencimiento ${item.due}</p></div><p class="demo-notice">Esta es una vista de prueba: no se abrirá SIRO ni se realizará ningún cobro.</p><div class="dialog-actions">${button('Pagar', '', { iconName: 'external-link', attrs: 'disabled aria-describedby="payment-note"' })}${button('Cerrar', 'close', { secondary: true })}</div><p id="payment-note" class="field-hint">El enlace de pago todavía no está habilitado.</p>`);
  }
  if (action === 'wifi') return openDialog('Configurar Wi-Fi', `<form id="wifi-form">${input('Nombre de la red', 'network', { value: customer.network, extra: 'maxlength="32"' })}${input('Nueva contraseña de Wi-Fi', 'wifi-password', { type: 'password', autocomplete: 'new-password', extra: 'minlength="8" maxlength="63"', hint: 'Usá entre 8 y 63 caracteres.' })}<p class="demo-notice">En el servicio real, tus dispositivos podrían desconectarse al cambiar estos datos. En esta prueba no se modifica ningún equipo.</p>${button('Guardar cambios de prueba', '', { type: 'submit' })}</form>`);
  if (action === 'logout') {
    resetCentralChatIdentity({ broadcast: true, suspend: true });
    const generation = ++dataGeneration;
    target.disabled = true;
    try {
      if (runtime.backend) await request('logout', {});
      if (generation !== dataGeneration) return;
      const historyLogin = target.dataset.historyLogin === 'true';
      clearSession(historyLogin);
      announceLogout();
      await boot();
    } catch(error) {
      if (generation !== dataGeneration) return;
      if (error.status === 401 || error.code === 'CSRF') {
        clearSession();
        await boot();
        if (authenticated) toast('La sesión cambió. Volvé a cerrar sesión.');
      } else {
        // A lost logout response can mean either session state. Rebuild only from reads.
        await boot({ verifyLogout: true });
      }
    }
    return;
  }
  if (action === 'ticket') return openDialog('Seguimiento del ticket', `<p class="eyebrow">${ticket.id} · Caso de ejemplo</p><h3>${ticket.title}</h3>${status(ticket.status)}<ol class="ticket-timeline"><li><time>15/09/2026 · 10:30</time><strong>Consulta recibida</strong><p>La conexión Wi-Fi se interrumpe por momentos.</p></li><li><time>16/09/2026 · 09:15</time><strong>En revisión</strong><p>El equipo de soporte está revisando tu consulta.</p></li></ol>${button('Consultar por este ticket', 'chat', { iconName: 'message-circle' })}`);
  if (action === 'speedtest') {
    clearInterval(speedTimer);
    const progress = document.querySelector('#speed-progress');
    const label = document.querySelector('#speed-status');
    for (const name of ['down', 'up', 'ping']) document.querySelector(`#speed-${name}`).textContent = '—';
    progress.hidden = false; progress.value = 0;
    target.disabled = true;
    label.textContent = 'Simulando descarga…';
    let step = 0;
    speedTimer = setInterval(() => {
      step += 1; progress.value = step * 10;
      if (step === 4) { document.querySelector('#speed-down').textContent = '287'; label.textContent = 'Simulando subida…'; }
      if (step === 8) { document.querySelector('#speed-up').textContent = '292'; label.textContent = 'Simulando latencia…'; }
      if (step === 10) {
        document.querySelector('#speed-ping').textContent = '8';
        label.textContent = 'Ejemplo finalizado. Estos valores no son una medición real.';
        target.disabled = false; clearInterval(speedTimer);
      }
    }, 300);
  }
});
document.addEventListener('input', event => {
  const form=event.target.closest('form');
  if(form?.id!=='wifi-live-form' || !['ssid','ssid5','wifi-new-password','wifi-repeat'].includes(event.target.name)) return;
  const name = event.target.name;
  if (name.startsWith('ssid')) {
    if (event.target.value.startsWith(WIFI_SSID_PREFIX) && (!event.inputType || event.data === event.target.value || event.inputType === 'insertFromPaste' ||
        event.inputType === 'insertReplacementText' || event.target.value === WIFI_SSID_PREFIX)) {
      event.target.value = event.target.value.slice(WIFI_SSID_PREFIX.length);
    }
    wifiFieldResult(form,name);
  }
  else {
    for (const key of name === 'wifi-repeat' ? [name] : [name,'wifi-repeat']) {
      form.elements[key].removeAttribute('aria-invalid');
      form.querySelector('#' + key + '-error').hidden = true;
    }
  }
  form.querySelector('#wifi-result').textContent='';
});
document.addEventListener('focusout', event => {
  const field = event.target;
  if (field.form?.id === 'wifi-live-form' && field.value && ['wifi-new-password','wifi-repeat'].includes(field.name)) {
    wifiFieldResult(field.form, field.name);
  }
});
document.addEventListener('submit', async event => {
  const form = event.target;
  event.preventDefault();
  const data = new FormData(form);
  if(form.id==='wifi-live-form') {await submitWifi(form,data);return;}
  if (runtime.mode === 'phantom' && form.id !== 'login-form') return toast('Esta función todavía no está disponible.');
  if (form.id === 'login-form') {
    const submit = form.querySelector('[type="submit"]'); submit.disabled = true;
    try {
      if (runtime.backend) {
        const generation = dataGeneration;
        if (needsBootstrap) {
          const info = await request('bootstrap');
          if (generation !== dataGeneration) return;
          needsBootstrap = false;
          if (info.authenticated) return boot();
        }
        const username = data.get('username');
        const session = await request('login', { username: /^\d+$/.test(username.trim()) ? username.trim() : username, password: data.get('password') });
        if (generation !== dataGeneration) return;
        applyServices(session);
        setPushEnabled(session.push_enabled, toast);
      }
      else if (runtime.mode !== 'demo' || data.get('username') !== 'agustin.demo' || data.get('password') !== 'usittel-demo') throw new Error('Para esta prueba usá agustin.demo y usittel-demo.');
      resetCentralChatIdentity({ broadcast: true });
      form.reset(); authenticated = true; location.hash = runtime.returnAttempt || resumeBilling ? '/facturas' : '/' + (notificationRoute || 'inicio');
      resumeBilling = false;
      notificationRoute = null;
      if (runtime.mode === 'phantom') await loadOverview(); else render();
    } catch(error) { if (error.code === 'CSRF') await handleError(error); else toast(error.message); }
    finally {
      data.delete('password');
      form.elements.password.value = '';
      form.elements.password.type = 'password';
      const toggle = form.querySelector('[data-input="password"]');
      toggle.setAttribute('aria-pressed', 'false');
      toggle.setAttribute('aria-label', 'Mostrar contraseña');
      submit.disabled = false;
    }
  } else if (form.id === 'wifi-form') {
    const name = String(data.get('network')).trim();
    if (!name) { form.elements.network.setCustomValidity('Ingresá un nombre de red.'); form.elements.network.reportValidity(); form.elements.network.setCustomValidity(''); return; }
    customer.network = name; form.reset(); dialog.close(); render(); toast('Nombre de red de ejemplo actualizado. No se modificó tu Wi-Fi.');
  } else if (form.id === 'chat-form') {
    const message = String(data.get('message')).trim();
    if (!message) return;
    const messages = document.querySelector('#chat-messages');
    messages.insertAdjacentHTML('beforeend', `<p class="chat-message mine">${e(message)}</p><p class="chat-message">Mensaje de prueba recibido. En esta demostración no hay un agente conectado.</p>`);
    form.reset(); messages.scrollTop = messages.scrollHeight;
  }
});
function clearSession(historyLogin = false) {
  notificationRoute = null;
  ++dataGeneration; ++paymentRefresh;
  clearTimeout(retryTimer);
  clearTimeout(toastTimer);
  toastElement.classList.remove('visible');
  toastElement.textContent = '';
  resetCentralChatIdentity({suspend:true});
  setPushEnabled(false);
  authenticated = false;
  paymentBusy = openingCheckout = runtime.billingRefreshing = false;
  runtime.returnedIds.clear();
  saveReturns(runtime.returnedIds);
  runtime.returnAttempt = runtime.paymentFocus = null;
  resumeBilling = historyLogin;
  runtime.billingView = historyLogin ? 'movements' : 'invoices';
  applyServices({payments_enabled:false, phantom_posting_enabled:false, payment_history_enabled:false, debit_enrollment:false});
  clearData();
  runtime.loading = false; runtime.error = '';
  history.replaceState(null, '', '#/login');
  render();
  needsBootstrap = true;
}
function announceLogout() {
  // Same-origin notification without any customer or session data.
  try { localStorage.setItem('mi-usittel.logout', String(Date.now())); } catch { /* storage disabled */ }
}
window.addEventListener('storage', event => {
  if (event.key !== 'mi-usittel.logout') return;
  clearSession();
  resetCentralChatIdentity();
});
const isSessionError = error => error.status === 401 || ['SERVICE_CHANGED', 'CSRF'].includes(error.code);
async function handleError(error) {
  const message=error.code==='WIFI_UNAVAILABLE'
    ? 'El cambio de Wi-Fi todavía no está habilitado para este equipo. Contactanos para recibir ayuda.'
    : error.message;
  if (error.status === 401 && activeRoute === 'facturas') resumeBilling = true;
  if (error.status === 401 && ['servicio','soporte','cuenta'].includes(activeRoute)) notificationRoute = activeRoute;
  // Reload session metadata only. Never replay a payment after a stale session.
  if (error.code === 'SERVICE_CHANGED' || error.code === 'CSRF') {
    ++dataGeneration;
    clearTimeout(retryTimer);
    if (dialog.open) dialog.close();
    // Known returns can be restored by matching the next private list. A
    // different service should not be blocked by the previous one's payment.
    runtime.paymentFocus = null;
    clearData();
    if (resyncingService) {
      // A second concurrent switch must not start an endless bootstrap loop.
      runtime.loading = false;
      runtime.error = 'La sesión volvió a cambiar. Actualizá los datos para continuar.';
      render();
      return;
    }
    resyncingService = true;
    await boot();
    if (authenticated && !runtime.error) {
      toast(error.code === 'SERVICE_CHANGED' ? 'Servicio actualizado. Verificá el contrato seleccionado.' : 'Actualizamos tu sesión. Revisá los datos antes de continuar.');
    }
    return;
  }
  if (error.status === 401) {
    resetCentralChatIdentity({ broadcast: true });
    dataGeneration++;
    clearTimeout(retryTimer);
    if (dialog.open) dialog.close();
    if (runtime.paymentFocus?.fromReturn) runtime.returnAttempt = runtime.paymentFocus.attemptId;
    runtime.paymentFocus = null;
    authenticated = false; setPushEnabled(false); applyServices({ payments_enabled: false, phantom_posting_enabled: false, payment_history_enabled: false }); clearData(); runtime.error = ''; location.hash = '/login';
    try { const session = await request('bootstrap'); runtime.backend = session.backend !== false; }
    catch { await boot(); return; }
    render(); toast(message);
  } else toast(message);
}
async function updateBilling(keepPages = false) {
  if (!authenticated || runtime.mode !== 'phantom' || paymentBusy || runtime.billingRefreshing || runtime.invoicesLoading || runtime.loading) return;
  paymentBusy = true; runtime.billingRefreshing = true; paintBilling();
  const generation = dataGeneration;
  try {
    await refreshPayments();
    if (generation !== dataGeneration || !authenticated) return;
    await refreshOverviewSnapshot(generation, keepPages);
  } catch (error) { if (generation === dataGeneration) await handleError(error); }
  finally { paymentBusy = false; runtime.billingRefreshing = false; paintBilling(); }
}
async function refreshOverviewSnapshot(generation, keepPages) {
  const connectionAtStart = connectionRevision;
  const target = keepPages ? invoices.length : 0;
  const overview = await request('overview');
  const current = () => generation === dataGeneration && authenticated;
  let page = overview.invoices;
  let restarted = false;
  let failure;
  while (current() && page.items.length < target && page.nextOffset === page.items.length && page.nextOffset > 0) {
    try {
      const next = await request(`invoices?offset=${page.nextOffset}`);
      if (next.offset !== page.nextOffset || !Array.isArray(next.items)) throw new Error('No pudimos actualizar el historial.');
      page = { ...next, items: [...page.items, ...next.items] };
    } catch (error) {
      if (isSessionError(error)) throw error;
      if (!restarted && ['INVOICE_HISTORY_CHANGED','INVOICE_PAGE_SEQUENCE'].includes(error.code) && current()) {
        restarted = true;
        try { page = await request('invoices?offset=0'); continue; }
        catch (retryError) { if (isSessionError(retryError)) throw retryError; failure = retryError; }
      }
      failure ||= error;
      break;
    }
  }
  if (!current()) return;
  // Commit a single snapshot, even if a later page failed.
  const keepConnection = connectionAtStart !== connectionRevision;
  if (!keepConnection) ++connectionRevision;
  applyOverview({ ...overview, invoices: page }, { keepConnection });
  retryMissingBalance();
  if (dialog.open && dialog.dataset.invoiceId && !getInvoice(dialog.dataset.invoiceId)) dialog.close();
  paintBilling();
  if (failure) throw failure;
}

// Background hints never change the accounting balance locally or start a checkout.
let checkedHistory;
async function checkDirectInvoice() {
  if (runtime.endReached || !runtime.nextOffset || checkedHistory === invoices || !directCandidate()) return;
  const snapshot = checkedHistory = invoices;
  try {
    const result = await request('direct-invoice');
    if (snapshot !== invoices || !authenticated || !result.id || result.id !== directCandidate()?.id) return;
    runtime.directInvoiceId = result.id;
    if (activeRoute === 'inicio') paintBilling();
  } catch { /* Ver facturas stays available. */ }
}
async function retryMissingBalance() {
  if (!runtime.balanceRetrying) return;
  const snapshot = invoices;
  try {
    const account = await request('balance-check');
    if (snapshot === invoices && authenticated) updateBalance(account);
  } catch { /* Keep the unavailable notice and the normal manual refresh. */ }
  finally {
    if (snapshot === invoices && authenticated) {
      runtime.balanceRetrying = false;
      paintBilling();
    }
  }
}
let lastBalanceCheck;
function checkSettledBalance() {
  if (runtime.billingRefreshing || !runtime.endReached || invoices.length !== 1 || !(debt > 0)) return;
  const settled = runtime.paymentItems.find(a => a.state === 'CONFIRMED' && a.idt === invoices[0].id &&
    (a.accreditation_state === 'SETTLED' || invoices[0].status === 'Pagada'));
  const key = settled?.attempt_id || (invoices[0].status === 'Pagada' ? 'invoice-' + invoices[0].id : null);
  if (!key || lastBalanceCheck === dataGeneration + ':' + key) return;
  lastBalanceCheck = dataGeneration + ':' + key;
  const snapshot = invoices;
  const current = () => authenticated && snapshot === invoices && !runtime.billingRefreshing;
  setTimeout(async () => {
    if (!current()) return;
    try {
      const account = await request('balance-check');
      if (!current()) return;
      updateBalance(account);
      paintBilling();
    } catch { /* Keep the most recent balance returned by Phantom. */ }
  }, 1200);
}
// Cover SIRO's last-minute query gap. Never create or reopen a checkout here.
const paymentCheckDelays = [8, 12, 20, 25, 30, 45];
function schedulePaymentCheck() {
  const focus = runtime.paymentFocus;
  if (!focus?.fromReturn) return;
  clearTimeout(retryTimer);
  const attempt = runtime.paymentItems.find(item => item.attempt_id === focus.attemptId);
  const delay = paymentCheckDelays[focus.checks || 0];
  focus.checking = Boolean(delay && attempt && !['CONFIRMED', 'CANCELLED', 'REJECTED'].includes(attempt.state)
    && !invoiceAlreadyPaid(attempt));
  if (!focus.checking) return;
  retryTimer = setTimeout(() => {
    if (!authenticated || activeRoute !== 'facturas' || runtime.paymentFocus !== focus ||
        String(runtime.selectedServiceId) !== focus.serviceId) return;
    if (paymentBusy || document.hidden || runtime.paymentSync === 'loading') return schedulePaymentCheck();
    focus.checks = (focus.checks || 0) + 1;
    void refreshPayments({ targetAttemptId: focus.attemptId, automatic: true });
  }, delay * 1000);
}
async function refreshPayments({ targetAttemptId = null, automatic = false } = {}) {
  if ((!runtime.paymentsEnabled && !runtime.paymentHistoryEnabled) || !authenticated) return;
  clearTimeout(retryTimer);
  const generation = dataGeneration;
  const refresh = ++paymentRefresh;
  const serviceId = runtime.selectedServiceId;
  const previous = automatic && runtime.paymentItems.find(item => item.attempt_id === targetAttemptId);
  const wasReady = runtime.paymentSync === 'ready';
  const current = () => refresh === paymentRefresh && generation === dataGeneration && authenticated && runtime.selectedServiceId === serviceId;
  if (runtime.paymentsEnabled) {
    if (!automatic) {
      runtime.paymentSync = 'loading';
      runtime.paymentError = '';
      if (!runtime.loading) paintBilling();
    }
    try {
      // A single-attempt poll cannot repair a failed list. Fetch the whole
      // list first when the previous snapshot was not trustworthy.
      const list = automatic && wasReady ? { items: runtime.paymentItems } : await request('payments');
      if (!current()) return;
      if (!Array.isArray(list.items) || !list.items.every(validPaymentAttempt)) throw new Error('Listado de pagos incompleto.');
      runtime.paymentItems = list.items;
      const returnedId = runtime.returnAttempt;
      if (returnedId && serviceId && list.items.some(a => a.attempt_id === returnedId)) {
        runtime.returnedIds.add(returnedId);
        saveReturns(runtime.returnedIds);
        runtime.paymentFocus = { attemptId: returnedId, serviceId: String(serviceId), fromReturn: true };
        runtime.returnAttempt = null;
        returnListRetries = 0;
      }
      if (!runtime.returnAttempt && !targetAttemptId && !runtime.paymentFocus?.fromReturn && serviceId) {
        const pending = pendingReturn(list.items, runtime.returnedIds);
        if (pending) runtime.paymentFocus = {attemptId:pending.attempt_id, serviceId:String(serviceId), fromReturn:true};
      }
      const focus = runtime.paymentFocus;
      if (focus?.fromReturn && !list.items.some(a => a.attempt_id === focus.attemptId)) {
        runtime.returnAttempt = focus.attemptId;
        runtime.paymentFocus = null;
      }
      const selectedAttemptId = targetAttemptId || returnedId || (focus?.fromReturn ? focus.attemptId : null);
      if (focus?.fromReturn && !automatic && selectedAttemptId === focus.attemptId) {
        focus.checking = true;
        paintBilling();
      }
      const flow = await resolvePaymentFlow(list.items, { targetAttemptId: selectedAttemptId, request, isCurrent: current });
      if (!current()) return;
      runtime.paymentItems = flow.items;
      for (const item of flow.items) {
        if (invoiceAlreadyPaid(item) || ['REJECTED','CANCELLED'].includes(item.state)) runtime.returnedIds.delete(item.attempt_id);
      }
      saveReturns(runtime.returnedIds);
      if (history.state?.paymentReturn && !runtime.returnAttempt && !runtime.returnedIds.has(history.state.paymentReturn)) {
        history.replaceState({...history.state, paymentReturn:null}, '');
      }
      runtime.paymentSync = 'ready';
      runtime.paymentError = '';
      resyncingService = false;
    } catch (error) {
      if (!current()) return;
      runtime.paymentSync = 'error';
      runtime.paymentError = 'Si ya pagaste, no vuelvas a pagar. Consultá el estado o pedí ayuda.';
      if (isSessionError(error)) return handleError(error);
    }
  }
  if (!current()) return;
  if (runtime.returnAttempt && returnListRetries < 3) {
    const id = runtime.returnAttempt;
    retryTimer = setTimeout(() => {
      if (current() && runtime.returnAttempt === id && activeRoute === 'facturas') void refreshPayments();
    }, 10000 * ++returnListRetries);
  }
  schedulePaymentCheck();
  if (automatic && wasReady && runtime.paymentSync === 'ready' && runtime.paymentFocus?.checking) {
    // Keep the open recovery instructions and keyboard focus when a poll changes nothing.
    const updated = runtime.paymentItems.find(item => item.attempt_id === targetAttemptId);
    if (previous && updated && previous.state === updated.state && previous.can_resume === updated.can_resume &&
        JSON.stringify(previous.recoveryInvoice) === JSON.stringify(updated.recoveryInvoice)) return;
  }
  if (!automatic && runtime.billingView === 'movements') void loadPaymentHistory();
  paintBilling();
}
function historyExpired(error) {
  if (error.code !== 'PAYMENT_PORTAL_EXPIRED') return false;
  runtime.paymentHistoryState = 'expired';
  runtime.paymentHistoryError = '';
  runtime.paymentHistoryItems = [];
  paintBilling();
  return true;
}
async function loadPaymentHistory() {
  if (!runtime.paymentHistoryEnabled || runtime.paymentHistoryState === 'expired' || !authenticated || historyLoading === dataGeneration) return;
  const generation = dataGeneration;
  historyLoading = generation;
  runtime.paymentHistoryState = 'loading';
  runtime.paymentHistoryError = '';
  paintBilling();
  try {
    const list = await request('payment-history');
    if (generation !== dataGeneration || !authenticated || runtime.paymentHistoryState === 'expired') return;
    if (!Array.isArray(list.items) || !list.items.every(row => typeof row?.date === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(row.date) && /^\d{1,20}$/.test(row.id) && Number.isFinite(row.amount))) {
      throw new Error('Historial incompleto.');
    }
    runtime.paymentHistoryItems = list.items;
    runtime.paymentHistoryState = 'ready';
  } catch (error) {
    if (generation !== dataGeneration || historyExpired(error)) return;
    runtime.paymentHistoryState = 'error';
    runtime.paymentHistoryError = 'No pudimos actualizar los comprobantes.' +
      (runtime.paymentHistoryItems.length ? ' Mostramos los de la última consulta.' : '');
    if (isSessionError(error)) await handleError(error);
  } finally {
    if (historyLoading === generation) historyLoading = null;
    if (generation === dataGeneration && authenticated && runtime.billingView === 'movements') paintBilling();
  }
}
async function loadOverview() {
  const generation = ++dataGeneration;
  clearData(); runtime.loading = true; runtime.error = ''; render();
  try {
    const data = await request('overview');
    if (generation !== dataGeneration || !authenticated) return;
    applyOverview(data);
    retryMissingBalance();
    if (!runtime.paymentsEnabled) resyncingService = false;
    void refreshPayments();
  } catch (error) {
    if (generation !== dataGeneration) return;
    if (isSessionError(error)) await handleError(error);
    else runtime.error = error.message;
  } finally {
    if (generation === dataGeneration) { runtime.loading = false; render(); }
  }
}
async function boot({ verifyLogout = false } = {}) {
  const generation = ++dataGeneration;
  clearTimeout(retryTimer);
  resetCentralChatIdentity({ suspend: true });
  app.innerHTML = `<main id="main" class="page"><p role="status">${runtime.returnAttempt ? 'Verificando tu pago…' : 'Cargando Mi USITTEL.'}</p></main>`;
  try {
    const session = githubPagesDemo
      ? { mode: 'demo', backend: false, authenticated: false, payments_enabled: false, phantom_posting_enabled: false, payment_history_enabled: false }
      : await request('bootstrap');
    if (generation !== dataGeneration) return;
    needsBootstrap = false;
    runtime.backend = session.backend !== false;
    runtime.debitLab = session.debit_lab === true;
    runtime.proofLab = session.proof_lab === true;
    runtime.debitRequests = session.debit_requests === true;
    await initialize(session.mode);
    if (generation !== dataGeneration) return;
    applyServices(session); authenticated = session.authenticated;
    if (verifyLogout && !authenticated) {
      clearSession();
      announceLogout();
      return;
    }
    if (!authenticated) resyncingService = false;
    if (authenticated) {
      if (notificationRoute && !runtime.returnAttempt && !resumeBilling) {
        history.replaceState(history.state, '', '#/' + notificationRoute);
      }
      notificationRoute = null;
      resumeBilling = false;
    }
    setPushEnabled(session.push_enabled, toast);
    const demoStrip = document.querySelector('.demo-strip');
    demoStrip.textContent = session.mode === 'demo' ? 'Vista de prueba · Datos de ejemplo' : '';
    demoStrip.hidden = session.mode !== 'demo';
    if (authenticated && runtime.mode === 'phantom') await loadOverview(); else render();
    if (verifyLogout && authenticated) toast('No pudimos cerrar la sesión. Volvé a intentar.');
  } catch(error) {
    if (generation !== dataGeneration) return;
    authenticated = false; applyServices({ payments_enabled: false, phantom_posting_enabled: false, payment_history_enabled: false }); clearData();
    app.innerHTML = `<main id="main" class="page"><h1>Mi USITTEL</h1><p role="alert">${e(error.message)}</p><div class="dialog-actions">${button('Volver a intentar','boot-retry')}</div></main>`;
  } finally { resetCentralChatIdentity(); }
}
window.addEventListener('hashchange', () => { if (runtime.mode) render(); });
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  const elapsed = hiddenAt && Date.now() - hiddenAt;
  hiddenAt = 0;
  if (elapsed < 15000 || dialog.open || runtime.invoicesLoading || runtime.error ||
      !['inicio','facturas'].includes(activeRoute) || runtime.paymentSync === 'loading') return;
  void updateBilling(true);
});
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  hiddenAt = 0;
  paymentBusy = openingCheckout = runtime.billingRefreshing = false;
  ++paymentRefresh;
  if (runtime.paymentFocus?.fromReturn) runtime.returnAttempt = runtime.paymentFocus.attemptId;
  runtime.paymentFocus = null;
  boot();
});
if (!(location.hostname === '127.0.0.1' && document.querySelector('meta[name=debit-lab]'))) configureCentralChatIdentity(() => runtime.backend && runtime.mode === 'phantom'
  ? request('chat-entry', {}) : { authenticated: false, identity: 'anonymous' });
boot();
