import { request } from './api.js';
import { debitInput, validateDebit } from './debit-validation.js';
import { escapeHTML as e, operationAlert, icon } from './components.js';

const panel = document.querySelector('#flow');
const service = document.querySelector('#service');
const cases = document.querySelector('#cases');
const back = document.querySelector('#return');
const labels = { VS: 'Visa crédito', MC: 'Mastercard crédito', DD: 'CBU' };
const reasons = {
  DEBIT_DEBIT: 'Ingresá una tarjeta de crédito bancaria.',
  DEBIT_PREPAID: 'Las tarjetas prepagas no sirven para esta adhesión.',
  DEBIT_NONBANK: 'Necesitás una tarjeta de crédito emitida por un banco.',
  DEBIT_UNKNOWN: 'No pudimos confirmar el tipo de tarjeta.',
  DEBIT_BRAND: 'Elegí una Visa o Mastercard de crédito emitida por un banco.',
  DEBIT_CBU: 'Revisá los números del CBU.',
};
let lab = false, sample = '', nonce = '', offline = false, busy = false;
let number = '', preview = null, startPreview = false;
let methods = [];
let lastLookup = 0;
let departed = false;
const route = name => lab || preview ? name + '?case=' + sample : name;
const button = (label, id, disabled = false) =>
  `<button type="button" class="button" id="${id}" ${disabled ? 'disabled' : ''}>${label}</button>`;
function show(html) {
  panel.innerHTML = html;
  panel.focus({ preventScroll: true });
}
function lock(value) {
  busy = value;
  cases.querySelectorAll('button').forEach(node => { node.disabled = value; });
}
function result({ state, type, last, date, cancelNonce }) {
  number = ''; nonce = '';
  const detail = typeof last === 'string' && /^\d{4}$/.test(last) && labels[type]
    ? `${labels[type]} ${type === 'DD' ? 'terminado' : 'terminada'} en ${last}` : '';
  const status = {
    registered: ['success', offline ? 'Simulación completada' : 'Adhesión registrada',
      `${detail}. ${lab ? (offline ? 'El CBU de ejemplo quedó en esta PC.' : 'Roela confirmó que sigue vigente.') : 'SIRO confirmó que el débito automático está vigente para este servicio.'}`],
    review: ['warning', 'Tu adhesión necesita revisión', 'Contactanos antes de hacer otra solicitud.'],
    pending: ['info', 'Todavía no pudimos confirmar la adhesión.', 'Volvé a consultar más tarde. No hace falta enviarla otra vez.'],
    rejected: ['warning', 'No se pudo registrar la adhesión', 'Contactanos para revisar el medio de pago.'],
    cancelled: ['success','Débito automático dado de baja','SIRO confirmó la baja para este servicio.'],
    cancel_unconfirmed: ['info','Baja sin confirmar','Volvé a consultar el estado antes de continuar.'],
    readonly: ['info', 'Sin adhesión registrada', 'La consulta está en modo de solo lectura.'],
  }[state] || ['info', 'No pudimos verificar el estado', 'Volvé a consultar antes de hacer otra solicitud.'];
  const proof = lab && date && state === 'registered'
    ? `<p class="debit-note">${offline ? 'Simulación local' : 'Alta informada por SIRO'} · ${e(date.replace('T', ' '))}</p>` : '';
  show(operationAlert(...status) + proof + button('Volver a consultar', 'refresh') +
    (cancelNonce ? '<button type="button" class="debit-link" id="cancel">Dar de baja el débito automático</button>' : ''));
  if (cancelNonce) panel.querySelector('#cancel').onclick = () => {
    show('<p class="debit-title">¿Querés dar de baja el débito automático?</p>' +
      '<p class="debit-note">' + e(service.textContent + ' · ' + detail) + '</p>' +
      button('Mantener el débito', 'keep') + button('Confirmar baja', 'confirm-cancel'));
    panel.querySelector('#keep').onclick = () => result({ state, type, last, date, cancelNonce });
    panel.querySelector('#confirm-cancel').onclick = async () => {
      if (busy) return;
      lock(true);
      show('<p role="status">Consultando la baja en SIRO…</p>');
      try { result(await request('debit-cancel', {nonce:cancelNonce, consent:true})); }
      catch (error) {
        if (error.code === 'DEBIT_EXPIRED') await recheckDebit('expired');
        else if (!staleValidation(error)) result({state:'cancel_unconfirmed'});
      }
      finally { lock(false); }
    };
  };
  panel.querySelector('#refresh').onclick = () => {
    if (state === 'registered' && Date.now() - lastLookup < 2100) return;
    void load();
  };
}

function staleValidation(error) {
  const expired = error.code === 'DEBIT_EXPIRED';
  const changed = error.code === 'SERVICE_CHANGED';
  if (!expired && !changed && error.status !== 401 && error.code !== 'CSRF') return false;
  number = ''; nonce = '';
  if (expired) {
    show(operationAlert('info', 'Venció la consulta', 'Volvé a consultar tu adhesión para continuar.') +
      button('Volver a consultar', 'refresh'));
    panel.querySelector('#refresh').onclick = load;
  } else {
    service.textContent = '';
    document.querySelector('#billing-background')?.replaceChildren();
    show(operationAlert('info', changed ? 'Cambió el servicio seleccionado' : 'Tu sesión cambió',
      'Consultá el servicio actual desde Facturas.'));
    back.className = 'button';
    back.onclick = event => { event.preventDefault(); location.replace(back.href); };
  }
  return true;
}
function confirm(type, last) {
  const kind = type === 'DD' ? 'account' : 'card';
  const submit = lab ? (offline ? 'Confirmar simulación' : 'Confirmar alta de prueba') : 'Confirmar adhesión';
  show(`<p class="debit-title">${e(labels[type])} · •••• ${e(last)}</p>
    <p class="debit-note">Esta adhesión no paga las facturas que ya vencieron.</p>
    <label class="debit-consent"><input type="checkbox" id="consent">
      <span>${lab ? 'Autorizo esta prueba con datos ficticios y sin cobros.' : 'Autorizo el débito automático de mis próximas facturas de este servicio.' + (kind === 'card' ? ' Confirmo que mi tarjeta es de crédito.' : '')}</span></label>
    ${button(submit, 'submit', true)}
    ${lab ? '' : `<button type="button" id="edit" class="debit-link">${kind === 'account' ? 'Editar CBU' : 'Editar tarjeta'}</button>
      ${methods.length > 1 ? '<button type="button" id="switch-method" class="debit-link">Cambiar medio de pago</button>' : ''}`}`);
  const check = panel.querySelector('#consent');
  const submitButton = panel.querySelector('#submit');
  check.onchange = () => { submitButton.disabled = !check.checked; };
  if (!lab) {
    panel.querySelector('#edit').onclick = () => choose(kind, number);
    const change = panel.querySelector('#switch-method');
    if (change) change.onclick = () => choose(methods.find(item => item !== kind));
  }
  submitButton.onclick = async () => {
    if (busy || !check.checked || !nonce) return;
    lock(true);
    const data = { nonce, consent: true };
    if (preview && !preview[kind].some(([, item]) => item === number)) {
      lock(false); result({ state: 'review' }); return;
    }
    if (!lab) Object.assign(data, { method: kind, number });
    number = ''; nonce = '';
    show('<p role="status">Verificando la adhesión…</p>');
    try {
      const response = request(route('debit-enroll'), data);
      delete data.number;
      const enrollment = await response;
      if (enrollment.state === 'pending' && !lab && !preview) await recheckDebit('enrollment');
      else result(enrollment);
    } catch (error) {
      if (staleValidation(error)) return;
      if (error.status && error.status < 500) {
        show(operationAlert('warning', 'No pudimos completar la solicitud',
          reasons[error.code] || 'Volvé a entrar desde Facturas y verificá tu servicio.'));
      } else await recheckDebit('enrollment');
    } finally { lock(false); }
  };
}

function choose(method, previous = '') {
  number = '';
  const isCard = method === 'card';
  const option = (key, label, symbol) => `<button type="button" data-method="${key}"
    aria-pressed="${key === method}">${icon(symbol)}${label}</button>`;
  show(`<p class="debit-title">Sin débito automático adherido</p><p>¿Cómo querés pagar?</p>
    <div class="debit-choice" role="group" aria-label="Medio de pago">
      ${methods.includes('card') ? option('card', 'Tarjeta de crédito', 'credit-card') : ''}${methods.includes('account') ? option('account', 'CBU', 'briefcase') : ''}</div>
    <p class="debit-note">${isCard ? 'Solo Visa o Mastercard de crédito bancarias. Si tenés una tarjeta de débito, elegí CBU.' : 'Usá una cuenta bancaria a tu nombre.'}</p>
    <label for="instrument">${isCard ? 'Número de tarjeta de crédito (16 dígitos)' : 'CBU de 22 dígitos'}</label>
    <input id="instrument" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" spellcheck="false" aria-describedby="feedback">
    <p class="debit-error" role="alert" id="feedback"></p>${button('Continuar', 'next', true)}`);
  const input = panel.querySelector('#instrument');
  const next = panel.querySelector('#next');
  const feedback = panel.querySelector('#feedback');
  const choices = panel.querySelectorAll('[data-method]');
  choices.forEach(node => { node.onclick = () => { if (!busy && method !== node.dataset.method) choose(node.dataset.method); }; });
  if (preview) {
    input.readOnly = true;
    input.value = preview[method][isCard && sample === 'cliente5' ? 1 : 0][1];
    next.disabled = false;
  }
  if (previous && !preview) {
    input.value = previous;
    next.disabled = false;
    input.focus();
  }
  let lastValid = input.value;
  input.oninput = () => {
    const { displayed, rejected, length, complete } = debitInput(method, input.value, lastValid);
    input.value = lastValid = displayed;
    next.disabled = !complete;
    feedback.textContent = rejected ? `Ingresá solo los ${length} dígitos.` : '';
  };
  input.onkeydown = event => { if (event.key === 'Enter') next.click(); };
  next.onclick = async () => {
    if (busy || next.disabled) return;
    const digits = input.value.replace(/[ -]/g, '');
    const shape = validateDebit(method, input.value);
    if (!shape.ok && shape.code !== 'UNKNOWN') { feedback.textContent = shape.message; input.focus(); return; }
    input.readOnly = true; next.disabled = true; lock(true);
    try {
      const type = isCard ? (await request(route('debit-issuer'), { prefix: digits.slice(0, 8) })).type : 'DD';
      if (!(isCard ? ['VS', 'MC'] : ['DD']).includes(type)) throw new Error();
      input.value = '';
      number = digits;
      confirm(type, digits.slice(-4));
    } catch (err) {
      if (staleValidation(err)) return;
      feedback.textContent = reasons[err.code] || 'No pudimos verificar la tarjeta.';
      input.readOnly = !!preview; next.disabled = false; input.focus();
    } finally { lock(false); }
  };
}

// A lost response is not proof of enrollment. Read once without replaying
// either write, respecting the two-second interval on debit-info.
async function recheckDebit(reason) {
  const expired = reason === 'expired';
  const notice = expired ? 'La consulta venció. No se envió la baja.' : '';
  show('<p role="status">' + (notice ? notice + ' ' : '') + 'Consultando tu adhesión…</p>');
  const delay = lastLookup + 2100 - Date.now();
  if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
  if (departed) return;
  try {
    lastLookup = Date.now();
    const info = await request(route('debit-info'), {});
    if (departed) return;
    if (['registered','pending','review','rejected','cancelled'].includes(info.state)) {
      result(info);
      if (notice) panel.insertAdjacentHTML('afterbegin', '<p class="debit-note">' + notice + '</p>');
      return;
    }
  } catch (error) {
    if (departed || staleValidation(error)) return;
  }
  show(operationAlert('info', notice || 'No pudimos confirmar la adhesión.',
    'Consultá el estado antes de volver a intentarlo.') + button('Volver a consultar', 'refresh'));
  panel.querySelector('#refresh').onclick = load;
}

// Across quick reopens retain only timing, never account details or authorization nonces.
async function readEnrollment() {
  const endpoint = route('debit-info');
  if (lab || preview) {
    lastLookup = Date.now();
    return request(endpoint, startPreview ? { newPreview: true } : {});
  }
  const key = 'debit-read:' + location.hash.slice(1);
  let previous = lastLookup;
  try { previous = Math.max(previous, Number(sessionStorage.getItem(key)) || 0); } catch {}
  for (let attempt = 0; ; attempt++) {
    const remaining = Math.min(2100, previous + 2100 - Date.now());
    if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
    if (departed) return;
    lastLookup = Date.now();
    try { sessionStorage.setItem(key, String(lastLookup)); } catch {}
    try { return await request(endpoint, {}); }
    catch (error) {
      if (attempt || error.code !== 'SERVICE_RATE_LIMIT') throw error;
      previous = Date.now();
    }
  }
}

async function load() {
  if (busy) return;
  lock(true); number = ''; nonce = '';
  show('<p role="status">Consultando tu adhesión…</p>');
  try {
    const info = await readEnrollment();
    if (departed) return;
    startPreview = false;
    if (preview && info.source !== 'simulacion') { result({ state: 'review' }); return; }
    if (lab && (info.source !== (offline ? 'simulacion' : 'homologacion') || info.type !== sample)) {
      result({ state: 'review' }); return;
    }
    if (info.state !== 'none' || !info.nonce) { result(info); return; }
    nonce = info.nonce;
    if (lab) confirm(info.type, info.last);
    else {
      methods = preview ? ['card','account'] : (info.methods || []);
      if (methods.length) choose(methods[0]);
      else show('<p>La adhesión todavía no está disponible para este servicio.</p>');
    }
  } catch (err) {
    if (departed) return;
    if (err.code === 'DEBIT_SERVICE') {
      show('<p>El débito automático requiere un servicio activo.</p><a class="debit-link" href="./#/soporte">Ir a Soporte</a>');
    } else if (!staleValidation(err)) result({});
  } finally { lock(false); }
}

const modal = document.querySelector('dialog.debit-card');
modal.showModal();
let originView = null;
try {
  const saved = JSON.parse(sessionStorage.getItem('debit-navigation'));
  sessionStorage.removeItem('debit-navigation');
  if (saved?.id === location.hash.slice(1) && Date.now()-saved.time < 60000) originView = saved;
} catch {}
const fromPortal = history.length > 1 && Boolean(originView);
function closeForm() {
  if (fromPortal) history.back();
  else location.assign(back.href);
}
document.querySelector('#debit-close').onclick = closeForm;
modal.oncancel = event => { event.preventDefault(); closeForm(); };
back.onclick = event => { if (fromPortal) { event.preventDefault(); closeForm(); } };

async function renderBillingBackground(session) {
  if (!matchMedia('(min-width: 761px)').matches) return;
  const [{shell}, {billing}, data] = await Promise.all([
    import('./components.js'), import('./views.js'), import('./data.js')
  ]);
  await data.initialize(session.mode);
  Object.assign(data.runtime, {services:session.services || [], selectedServiceId:session.selectedServiceId,
    paymentsEnabled:session.payments_enabled, debitEnrollment:true});
  data.applyOverview(await request('overview'));
  document.querySelector('#billing-background').innerHTML = shell('facturas',billing());
  if (originView) window.scrollTo(0,originView.y);
}

async function boot() {
  try {
    const session = await request('bootstrap');
    lab = location.host === '127.0.0.1:4197' && session.debit_sandbox === true && session.mode === 'demo' && session.backend === false;
    if (!session.authenticated || !session.debit_enrollment) throw new Error();
    const params = new URLSearchParams(location.search);
    if (lab && params.get('vista') === 'cliente') {
      const id = params.get('prueba') === '5' ? '5' : '1';
      lab = false;
      sample = 'cliente' + id;
      preview = (await import('./debit-examples.js')).examples;
      startPreview = true;
      service.textContent = 'Servicio ' + id + ' · Ejemplo local sin cobros';
      back.href = './?prueba=' + id + '#/facturas';
      await load();
      return;
    }
    if (lab) {
      const select = type => {
        if (busy) return;
        sample = type;
        offline = type === 'DD' && session.debit_cbu_offline;
        const id = session.debit_cases[type];
        service.textContent = (offline ? 'Simulación local' : 'Homologación SIRO') + ' · ID de ejemplo ' + id;
        back.href = './?prueba=' + id + '#/facturas';
        cases.hidden = false;
        cases.innerHTML = `<p class="debit-info">${offline ? 'Este ejemplo no se envía al banco.' : 'Datos ficticios de Roela. Sin cobros.'}</p>
          <div class="debit-choice" role="group" aria-label="Prueba">
          ${['VS','MC','DD'].map((code, i) => `<button type="button" data-case="${code}" aria-pressed="${type === code}">${['Visa','Mastercard','CBU'][i]}</button>`).join('')}</div>`;
        cases.insertAdjacentHTML('beforeend', `<a class="debit-link" href="api.php?route=debit-page&amp;vista=cliente&amp;prueba=${id}">Probar la vista del cliente</a>`);
        cases.querySelectorAll('button').forEach(node => { node.onclick = () => select(node.dataset.case); });
        load();
      };
      select(new URLSearchParams(location.search).get('prueba') === '5' ? 'MC' : 'VS');
    } else {
      if (location.protocol !== 'https:' || session.mode !== 'phantom' || !session.selectedServiceId ||
        session.selectedServiceId !== location.hash.slice(1)) throw new Error();
      service.textContent = 'Servicio ' + session.selectedServiceId;
      void renderBillingBackground(session).catch(() => {});
      await load();
    }
  } catch {
    show(operationAlert('info', 'Elegí tu servicio', 'Ingresá desde Facturas para consultar el débito automático.'));
  }
}
window.addEventListener('storage', event => {
  if (event.key !== 'mi-usittel.logout') return;
  number = ''; nonce = '';
  panel.replaceChildren();
  service.textContent = '';
  document.querySelector('#billing-background')?.replaceChildren();
  location.replace('./#/login');
});
window.addEventListener('pagehide', () => { departed = true; number = ''; nonce = ''; panel.replaceChildren(); });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
boot();
