import { runtime, customer, addressLabel } from './data.js';
import { escapeHTML as e, icon, operationAlert } from './components.js';
import { request } from './api.js';
import { validateDebit } from './debit-validation.js';
import { createDebitDemo } from './debit-demo.js';

const lab = () => runtime.debitLab && runtime.mode === 'demo' && !runtime.backend &&
  ['127.0.0.1', 'localhost'].includes(location.hostname);
const enabled = () => runtime.debitEnrollment || lab() || (runtime.mode === 'phantom' && runtime.backend && runtime.debitRequests);
const customerStates = { pending: 'Adhesión en curso', active: 'Débito automático activo', rejected: 'No pudimos adherirte', requested: 'Solicitud recibida' };
const labStates = { pending: 'Prueba en revisión', active: 'Simulación aprobada', rejected: 'Simulación rechazada', requested: 'Solicitud recibida' };
const demo = createDebitDemo(globalThis.location?.search);

export function debitBanner() {
  if (!enabled() || customer.serviceStatus?.trim().toLowerCase() === 'suspendido') return '';
  const state = lab() && demo.read();
  const states = lab() && demo.controls ? labStates : customerStates;
  const prefix = lab() && demo.controls ? `Prueba · ID ${demo.id} · ` : '';
  // The current enrollment is only known after opening the standalone page.
  const action = state ? 'Ver estado' : runtime.debitEnrollment ? 'Ver' : lab() ? 'Adherirme' : 'Solicitar';
  return `<button class="debit-entry" type="button" data-action="debit-open">
    <span class="debit-mark">${icon('repeat')}</span>
    <span><strong>Débito automático</strong><small>${prefix}${state ? e(states[state]) : 'Pagá cada mes con tarjeta de crédito o CBU.'}</small></span>
    <b>${action}${icon('chevron-right')}</b>
  </button>`;
}

export async function openDebit(dialog, openDialog) {
  if (!enabled()) return;
  if (runtime.debitEnrollment) {
    const target = new URL('api.php?route=debit-page', location.href);
    if (runtime.debitSandbox) target.searchParams.set('prueba', demo.id);
    // Used only to detect changed service selection after navigation.
    else target.hash = String(runtime.selectedServiceId);
    try { sessionStorage.setItem('debit-navigation', JSON.stringify({id:String(runtime.selectedServiceId),time:Date.now(),y:scrollY})); } catch {}
    history.replaceState({...history.state, debitReturn: {y: scrollY, id: runtime.selectedServiceId}}, '');
    location.assign(target);
    return;
  }
  const simulation = lab();
  const serviceId = runtime.selectedServiceId;
  openDialog('Débito automático', '<div class="debit-box" tabindex="-1"><p role="status">Consultando…</p></div>');
  const box = dialog.querySelector('.debit-box');
  const current = () => dialog.open && box.isConnected && serviceId === runtime.selectedServiceId;
  const locationLabel = [serviceId && 'ID ' + serviceId, addressLabel(customer.address)].filter(Boolean).join(' · ');
  const testing = simulation && demo.controls;
  const states = testing ? labStates : customerStates;
  const context = () => testing
    ? `<div class="debit-demo-header"><p class="debit-address">${icon('home')}Validador · ID ${demo.id}</p>
      ${testing ? `<button class="debit-link" type="button" data-debit="switch-id">Cambiar a ID ${demo.id === '1' ? '5' : '1'}</button>` : ''}</div>`
    : `<p class="debit-address">${icon('home')}${e(locationLabel || 'Tu servicio')}</p>`;
  const control = (text, action, secondary = false) => `<button type="button" class="button ${secondary ? 'button-secondary' : ''}" data-debit="${action}">${text}</button>`;
  const actions = (...items) => `<div class="dialog-actions">${items.join('')}</div>`;
  const assisted = !simulation;
  let method = 'card', checked = null, samples, selected = demo.exampleIndex('card'), busy = false;
  function show(content) {
    if (!current()) return;
    box.innerHTML = context() + content;
    box.focus({ preventScroll: true });
    dialog.scrollTop = 0;
  }
  function refreshBanner() {
    document.querySelectorAll('.debit-entry').forEach(node => { node.outerHTML = debitBanner(); });
  }
  function choose() {
    checked = null;
    const card = method === 'card';
    const choice = (key, name, symbol) => `<button type="button" aria-pressed="${key === method}" data-debit="${key}">${icon(symbol)}${name}</button>`;
    show(`<p class="debit-title">¿Cómo querés pagar?</p>
      <div class="debit-choice" role="group" aria-label="Medio de pago">
      ${choice('card', 'Crédito', 'credit-card')}${choice('account', 'CBU', 'briefcase')}</div>
      <p class="debit-note">${card ? 'Visa o Mastercard de crédito emitida por un banco.' : 'Usá el CBU de 22 dígitos de tu cuenta bancaria.'}</p>
      ${assisted ? '<p class="debit-info">Te vamos a contactar para completar la adhesión. No te pedimos datos bancarios por acá.</p>' :
        `<div class="debit-lab">${testing ? `<label for="debit-example">Elegí un caso de prueba</label>
        <select id="debit-example">${samples.examples[method].map(([name], i) => `<option value="${i}" ${selected === i ? 'selected' : ''}>${e(name)}</option>`).join('')}</select>` :
          '<p class="debit-sample">Medio de pago</p>'}
        <div role="status" id="debit-feedback"></div></div>`}
      ${actions(control('Continuar', 'next'))}
      ${testing && runtime.proofLab ? '<button type="button" class="debit-link" data-debit="proof">Verificar alta Visa en Roela</button>' : ''}`);
    if (!assisted) validateExample();
  }
  function validateExample() {
    const number = samples.examples[method][selected][1];
    checked = validateDebit(method, number, samples.sampleIssuers);
    box.querySelector('#debit-feedback').innerHTML = checked.ok
      ? `<span>${icon('check-circle')}${e(checked.label)} •••• ${e(checked.last)}</span>`
      : `<strong>${e(checked.message)}</strong>`;
    box.querySelector('[data-debit="next"]').disabled = !checked.ok;
  }
  function review() {
    if (!assisted && !checked?.ok) return;
    const medium = assisted ? (method === 'card' ? 'Tarjeta de crédito' : 'CBU bancario') : checked.label + ' •••• ' + checked.last;
    show(`<p class="debit-title">${e(medium)}</p><p class="debit-info">${assisted ?
      'Esta solicitud inicia el contacto. El débito queda pendiente hasta que completes la adhesión.' :
      testing ? 'Es una prueba. No se va a realizar ningún cobro ni se enviarán datos al banco.' : 'Vas a poder consultar el estado de tu adhesión en Facturas.'}</p>
      <label class="debit-consent"><input type="checkbox" id="debit-agree">${assisted ? 'Quiero que USITTEL me contacte para adherirme.' : testing ? 'Quiero simular el débito de mis próximas facturas.' : 'Autorizo el débito automático de mis próximas facturas.'}</label>
      ${actions(control(assisted ? 'Solicitar contacto' : testing ? 'Simular adhesión' : 'Confirmar adhesión', 'confirm'), control('Volver', 'back', true))}`);
    box.querySelector('[data-debit="confirm"]').disabled = true;
  }
  function result(state) {
    const text = {
      requested: 'Te vamos a contactar para completar la adhesión. Mientras tanto, seguí pagando como siempre.',
      pending: testing ? 'Elegí una respuesta para completar esta prueba local.' : 'Estamos verificando tu adhesión. Por ahora, seguí pagando como siempre.',
      active: testing ? 'La prueba terminó. No se generó una adhesión en SIRO ni se hizo ningún cobro.' : 'Tu adhesión fue confirmada. Revisá en Facturas desde qué mes se aplica.',
      rejected: 'Revisá los datos o probá con otro medio de pago.',
    };
    show(`${operationAlert(state === 'rejected' ? 'error' : state === 'pending' ? 'info' : 'success', states[state], text[state])}
      ${testing && state === 'pending' ? `<div class="debit-lab">Simular respuesta del banco${actions(control('Aceptar', 'active'), control('Rechazar', 'rejected', true))}</div>` : ''}
      ${actions(control('Listo', 'close'))}
      ${testing ? '<button type="button" class="debit-link" data-debit="reset">Reiniciar prueba</button>' : ''}`);
  }
  function unavailable() {
    show(operationAlert('warning', 'No pudimos verificar tu solicitud', 'Cerrá y volvé a consultar el estado antes de hacer otro pedido.') + actions(control('Cerrar', 'close')));
  }
  box.addEventListener('change', event => {
    if (testing && event.target.id === 'debit-example') { selected = Number(event.target.value); validateExample(); }
    if (event.target.id === 'debit-agree') box.querySelector('[data-debit="confirm"]').disabled = !event.target.checked;
  });
  box.addEventListener('click', async event => {
    const action = event.target.closest('[data-debit]')?.dataset.debit;
    if (!current() || !action || busy) return;
    if (action === 'close') { dialog.close(); document.querySelector('.debit-entry')?.focus(); return; }
    if (action === 'card' || action === 'account') {
      method = action; selected = demo.exampleIndex(method); choose(); box.querySelector(`[data-debit="${method}"]`).focus(); return;
    }
    if (action === 'proof' && testing && runtime.proofLab) {
      busy = true;
      show('<p role="status">Consultando dos veces la adhesión de prueba en Roela…</p>');
      try {
        const res = await fetch('roela-prueba', { method:'POST', cache:'no-store', headers:{ 'X-Laboratorio':'consulta' } });
        const proof = await res.json();
        if (!res.ok || !proof.verified) throw new Error();
        const date = proof.createdAt.split('T')[0].split('-').reverse().join('/');
        const hour = new Date(proof.checkedAt).toLocaleTimeString('es-AR',{timeZone:'America/Argentina/Buenos_Aires',hour12:false});
        show(operationAlert('success','Visa vigente en homologación',`Roela confirmó dos veces la adhesión del ${date}. Consulta de las ${hour} hs.`)
          + '<p class="debit-note">Corresponde a la Visa ficticia del banco, independiente del ID de la pantalla. No se hizo un cobro ni una nueva adhesión.</p>'
          + actions(control('Volver', 'back')));
      } catch {
        show(operationAlert('warning','No se pudo confirmar la vigencia','La prueba quedó sin verificar. No se solicitó otra alta.') + actions(control('Volver','back')));
      } finally { busy = false; }
      return;
    }
    if (action === 'switch-id' && testing) {
      const url = new URL(location.href);
      url.searchParams.set('prueba', demo.switchId());
      history.replaceState(history.state, '', url);
      method = 'card'; selected = demo.exampleIndex(method); checked = null;
      refreshBanner();
      if (demo.read()) result(demo.read()); else choose();
      return;
    }
    if (action === 'next') { review(); return; }
    if (action === 'back') { choose(); return; }
    if (simulation && action === 'reset') { demo.reset(); refreshBanner(); choose(); return; }
    if (testing && demo.read() === 'pending' && ['active', 'rejected'].includes(action)) {
      const state = demo.respond(action);
      refreshBanner(); result(state); return;
    }
    const consent = box.querySelector('#debit-agree')?.checked;
    if (action !== 'confirm' || !consent) return;
    if (simulation) {
      const state = demo.submit(checked, consent);
      if (state) { refreshBanner(); result(state); }
      return;
    }
    busy = true;
    show('<p role="status">Registrando solicitud…</p>');
    try {
      const data = await request('debit-request', { method, consent: true });
      if (data.state !== 'requested') throw new Error();
      result(data.state);
    } catch { unavailable(); }
  });
  try {
    if (simulation) {
      samples = await import('./debit-examples.js');
      if (!current()) return;
      if (demo.read()) result(demo.read()); else choose();
    } else {
      const data = await request('debit-status');
      if (data.state === 'requested') result(data.state);
      else if (data.state === 'none') choose();
      else unavailable();
    }
  } catch { unavailable(); }
}
