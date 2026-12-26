let csrf = '';
let serviceRevision = '';
// Send at most one fixed diagnostic on the next authenticated request.
// No stack, URL, account, document, field, or payment data are collected.
let diagnostic = '';
function markDiagnostic(category) {
  if (serviceRevision && !diagnostic) diagnostic = category;
}
if (typeof window !== 'undefined') {
  window.addEventListener('error', () => markDiagnostic('UI_ERROR'));
  window.addEventListener('unhandledrejection', () => markDiagnostic('UI_ASYNC'));
}
const apiUrl = route => {
  const [name, queryString] = route.split('?', 2);
  const params = new URLSearchParams();
  params.set('route', name);
  if (queryString) for (const [key, value] of new URLSearchParams(queryString)) params.append(key, value);
  return `api.php?${params.toString()}`;
};
const serviceHeaders = () => serviceRevision ? { 'X-Service-Revision': serviceRevision } : {};
function httpError(response, json, fallback) {
  const code = typeof json?.error?.code === 'string' ? json.error.code : undefined;
  const isSession = response.status === 401 || code === 'SERVICE_CHANGED' || code === 'CSRF';
  const message = code === 'INVALID_CREDENTIALS' ? 'Usuario o contraseña incorrectos.'
    : response.status === 401 ? 'Tu sesión venció. Volvé a ingresar.'
    : (isSession || response.status < 500) && typeof json?.error?.message === 'string'
      ? json.error.message : fallback;
  const error = new Error(message);
  error.status = response.status;
  error.code = code;
  return error;
}

async function pdf(route, failureMessage) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 65000);
  try {
    const response = await fetch(apiUrl(route), { credentials: 'same-origin', cache: 'no-store', signal: controller.signal, headers: serviceHeaders() });
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!response.ok) {
      const json = type === 'application/json' ? await response.json().catch(() => null) : null;
      throw httpError(response, json, failureMessage);
    }
    if (type !== 'application/pdf' || !response.body) throw new Error(failureMessage);
    const reader = response.body.getReader(); const chunks = []; let size = 0;
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.length;
      if (size > 10485760) { await reader.cancel(); throw new Error(failureMessage); }
      chunks.push(value);
    }
    const blob = new Blob(chunks, { type: 'application/pdf' });
    if (await blob.slice(0, 5).text() !== '%PDF-') throw new Error(failureMessage);
    return blob;
  } catch (error) {
    if (error.status) throw error;
    markDiagnostic('UI_DOCUMENT');
    throw new Error(failureMessage);
  } finally { clearTimeout(timer); }
}
export const invoicePdf = id => pdf(`invoice-document?id=${encodeURIComponent(id)}`, 'No pudimos descargar la factura. Volvé a intentar.');
export const paymentReceiptPdf = id => pdf(`payment-receipt?id=${encodeURIComponent(id)}`, 'No pudimos descargar el comprobante. Volvé a intentar.');
export async function request(route, data, displayedCents) {
  const checkout = route === 'payment-create' || route === 'payment-resume';
  if (checkout && (!Number.isSafeInteger(displayedCents) || displayedCents <= 0)) {
    throw Object.assign(new Error('Actualizá la factura antes de pagar.'), {code:'PAYMENT_INVOICE_CHANGED'});
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), route.startsWith('debit-') ? 215000 : route.startsWith('payment-') ? 110000 : 65000);
  const report = diagnostic && !['bootstrap','login','logout'].includes(route) ? diagnostic : '';
  diagnostic = '';
  const headers = { ...serviceHeaders(), ...(report ? { 'X-Portal-Event': report } : {}) };
  try {
    const response = await fetch(apiUrl(route), { credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      headers,
      ...(data === undefined ? {} : { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf,
        ...(checkout ? { 'X-Displayed-Cents': String(displayedCents) } : {}) }, body: JSON.stringify(data) }) });
    const json = await response.json().catch(() => null);
    if (!response.ok) throw httpError(response, json, 'No pudimos completar la consulta. Volvé a intentar.');
    if (!json || typeof json !== 'object') throw new Error();
    if (json.csrf) csrf = json.csrf;
    if (['bootstrap', 'login', 'select-service'].includes(route)) serviceRevision = json.serviceRevision || '';
    return json;
  } catch (error) {
    if (error.status) throw error;
    markDiagnostic(error.name === 'AbortError' ? 'UI_TIMEOUT' : 'UI_CONNECTION');
    throw new Error('No pudimos conectar con Mi USITTEL. Volvé a intentar.');
  } finally { clearTimeout(timer); }
}
