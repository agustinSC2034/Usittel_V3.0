import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { runtime, clearData, applyOverview, localDateTime, money, cents } from '../js/data.js';
import { invoiceActionsAllowed, invoicePayButton, invoiceVisibleStatus } from '../js/components.js';
import { paymentPanel, paymentStatusBanner, canReopenReturned } from '../js/payment-view.js';
import { home, billing } from '../js/views.js';
import { invoicePdf, paymentReceiptPdf } from '../js/api.js';
import { requestTracking } from '../js/service-view.js';
import { debitBanner } from '../js/debit.js';
import { resolvePaymentFlow, validPaymentAttempt, readReturns, saveReturns, pendingReturn } from '../js/payment-flow.js';

const invoice = { id: '123', status: 'Pendiente', amount: 2200 };
const attempt = { attempt_id: 'a'.repeat(32), idt: '123', amount: 2200, state: 'CONFIRMED',
  created_at: '2026-12-26T01:15:00Z', accreditation_state: 'WAITING', siro_payment_confirmed: true };
const checkout = /data-action="(?:pay|payment-resume)"/;
function setupInvoices(items = [invoice]) {
  applyOverview({ customer:{}, invoices:{ items, endReached:true, nextOffset:null },
    account:{ debt: 2200, credit:0 }, warnings:[] });
}
beforeEach(() => {
  clearData();
  Object.assign(runtime, { mode:'phantom', paymentsEnabled:true, paymentHistoryEnabled:true,
    selectedServiceId:'1', services:[{id:'1'}, {id:'5'}], billingView:'invoices', paymentHistoryUnavailable:false,
    paymentFocus:null, returnAttempt:null, paymentSync:'ready', billingRefreshing:false });
  setupInvoices();
});

test('no se puede pagar ni retomar hasta obtener una lista válida', () => {
  for (const sync of ['idle', 'loading', 'error']) {
    runtime.paymentSync = sync;
    runtime.paymentError = sync === 'error' ? 'No vuelvas a pagar.' : '';
    for (const items of [[], [{...attempt, state:'PENDING', can_resume:true}]]) {
      runtime.paymentItems = items;
      assert.doesNotMatch(invoicePayButton(invoice) + billing(), checkout);
      assert.equal(invoiceActionsAllowed(invoice, 'pay'), false);
      assert.equal(invoiceActionsAllowed(invoice, 'payment-resume', attempt.attempt_id), false);
    }
  }
  runtime.paymentSync = 'ready'; runtime.paymentError = ''; runtime.paymentItems = [];
  assert.equal(invoiceActionsAllowed(invoice, 'pay'), true);
  runtime.paymentItems = [attempt];
  assert.equal(invoiceActionsAllowed(invoice, 'pay'), false);
  assert.doesNotMatch(invoicePayButton(invoice), checkout);
});

test('inicio y facturas distinguen importes en acreditación sin alterar el saldo', () => {
  runtime.paymentItems = [attempt];
  assert.match(home(), /1 pago en acreditación/);
  assert.equal(invoicePayButton(invoice),'');
  assert.doesNotMatch(home(), /factura pendiente|Estás al día/);
  setupInvoices([invoice, {...invoice, id:'456'}]);
  for (const html of [home(), billing()]) assert.match(html, /1 factura pendiente\. 1 pago en acreditación\./);
  assert.match(billing(), /\$2\.200/);
  runtime.paymentItems = [{...attempt, accreditation_state:'SETTLED'}];
  assert.equal(invoiceVisibleStatus(invoice).label, 'Pagada');
  assert.doesNotMatch(home(), /pago en acreditación|Estás al día/);
});

test('referencia sin coincidencia no autoriza cobros ni se atribuye a otro contrato', () => {
  runtime.returnAttempt = 'b'.repeat(32);
  runtime.paymentItems = [{...attempt, state:'PENDING', can_resume:true}];
  const html = billing();
  assert.doesNotMatch(html, checkout);
  assert.match(html, /No pudimos verificar tu pago/);
  assert.match(html, /Cambiar servicio/);
  assert.match(html, /Pedir ayuda/);
  assert.doesNotMatch(html, new RegExp(runtime.returnAttempt));
  assert.match(home(), /Revisá el estado del pago/);
});

test('al volver de SIRO solo una recuperación explícita puede retomar el mismo intento', () => {
  const pending = {...attempt, state:'PENDING', can_resume:true};
  runtime.paymentItems = [pending];
  runtime.paymentFocus = {serviceId:'1', attemptId:attempt.attempt_id, fromReturn:true};
  assert.equal(canReopenReturned(pending),true);
  assert.match(paymentStatusBanner(), /data-recovery="true"/);
  assert.doesNotMatch(invoicePayButton(invoice),checkout);
  runtime.paymentItems.push({...attempt, attempt_id:'c'.repeat(32)});
  assert.equal(canReopenReturned(pending),false);
  assert.doesNotMatch(paymentStatusBanner(),checkout);
  assert.equal(invoiceVisibleStatus(invoice).label,'Pago confirmado');
});

test('una respuesta de otra factura nunca actualiza el intento seleccionado', async () => {
  await assert.rejects(resolvePaymentFlow([{...attempt,state:'PENDING'}],{request:async()=>({...attempt,idt:'987'})}));
});

test('igual monto y medio no identifican un comprobante y no ocultan el intento', () => {
  runtime.paymentItems = [{...attempt,phantom_payment_posted:true,accreditation_state:'SETTLED'}];
  runtime.paymentHistoryItems = [{id:'789',period:'2026-06',date:'2026-06-18',amount:2200,method:'SIRO MI USITTEL',downloadAvailable:true}];
  runtime.paymentHistoryState = 'ready';
  const html = paymentPanel();
  assert.match(html,/Comprobante 789/); assert.match(html,/Factura 123/);
  assert.match(html,/data-payment-id="789"/);
  assert.equal((html.match(/class="commercial-option"/g)||[]).length,2);
  assert.doesNotMatch(html,/Intento SIRO/);
  assert.match(html,/25\/12\/2026.*22:15[\s\S]*<summary>Ver detalle<\/summary>SIRO · Ref\. a{10}/);
  assert.match(html,/18\/06\/2026/);
  assert.equal(localDateTime('invalid'),'');
});

test('el historial distingue demora, error, vacío y datos parciales', () => {
  runtime.paymentHistoryState = 'loading';
  assert.match(paymentPanel(),/Consultando movimientos/);
  assert.doesNotMatch(paymentPanel(),/no hay movimientos/);
  runtime.paymentHistoryState = 'error'; runtime.paymentHistoryError = 'No pudimos actualizar los comprobantes.';
  assert.match(paymentPanel(),/movements-retry/);
  assert.doesNotMatch(paymentPanel(),/no hay movimientos/);
  runtime.paymentItems = [attempt];
  assert.match(paymentPanel(),/Factura 123/);
  runtime.paymentHistoryState = 'ready'; runtime.paymentHistoryError = ''; runtime.paymentItems = [];
  assert.match(paymentPanel(),/no hay movimientos/);
});

test('PDF válidos, respuestas HTML, desconexión, tiempo de espera y errores de sesión',async t => {
  const fetch = t.mock.method(globalThis,'fetch');
  for (const [download,label] of [[invoicePdf,'factura'],[paymentReceiptPdf,'comprobante']]) {
    const fail = new RegExp('No pudimos descargar (la|el) '+label+'\\. Volvé a intentar');
    const pdf = {headers:{'Content-Type':'application/pdf'}};
    for (const bad of [
      () => new Response('<html>upstream</html>',{status:502,headers:{'Content-Type':'text/html'}}),
      () => new Response('<html>bad</html>',pdf),
      () => new Response('malformed',{status:500,headers:{'Content-Type':'application/json'}}),
      () => {throw new Error('Network failure')},
      () => {throw new DOMException('Timeout','AbortError')},
    ]) {
      fetch.mock.mockImplementationOnce(bad);
      await assert.rejects(download('123'),fail);
    }
    fetch.mock.mockImplementationOnce(()=>new Response('Expired',{status:401}));
    await assert.rejects(download('123'),{status:401,message:'Tu sesión venció. Volvé a ingresar.'});
    fetch.mock.mockImplementationOnce(()=>Response.json({error:{code:'SERVICE_CHANGED',message:'Servicio cambiado'}},{status:409}));
    await assert.rejects(download('123'),{status:409,code:'SERVICE_CHANGED'});
    fetch.mock.mockImplementationOnce(()=>new Response('%PDF-1.4 - fixture',pdf));
    assert.equal((await download('123')).type,'application/pdf');
  }
});

test('un estado no verificable y una factura saldada no ofrecen volver a pagar', () => {
  for (const invalid of [null, {}, {...attempt, idt:123}, {...attempt, state:'OTHER'}, {...attempt, amount:0}]) {
    assert.equal(validPaymentAttempt(invalid), false);
  }
  const pending = {...attempt, state:'UNCONFIRMED', can_resume:false};
  runtime.paymentItems = [pending];
  assert.match(home(), /pago en verificación/);
  assert.doesNotMatch(billing(),checkout);
  runtime.paymentFocus = {serviceId:'1', attemptId:attempt.attempt_id, fromReturn:true};
  pending.can_resume = true;
  setupInvoices([{...invoice, status:'Pagada'}]);
  assert.equal(canReopenReturned(pending), false);
  assert.match(paymentStatusBanner(), /Factura saldada/);
  assert.doesNotMatch(billing() + paymentPanel(), /Retomar pago|Volver a SIRO|Enlace de pago disponible/);
});

test('el seguimiento de solicitudes de Wi-Fi depende del servicio y permite reintentar', () => {
  assert.equal(requestTracking(),'');
  runtime.serviceRequestsUnavailable = true;
  assert.match(requestTracking(),/requests-retry/);
  runtime.serviceRequestsUnavailable = false;
  const item = { id:'e'.repeat(32), state:'RECEIVED', name:'Asistencia de Wi-Fi',
    createdAt:'2026-12-26T01:00:00Z', checkedAt:'2026-12-26T04:00:00Z' };
  runtime.serviceRequests = [item];
  const html = requestTracking();
  for (const pattern of [/Mis solicitudes/, /Recibida/, /Ref\. e{10}/, /25\/12\/2026/, /26\/12\/2026/, /request-refresh/, /technical-support/]) {
    assert.match(html,pattern);
  }
  runtime.requestRefreshing = item.id;
  assert.match(requestTracking(),/Consultando…/);
  runtime.requestRefreshing = null;
  item.state = 'READY';
  assert.match(requestTracking(),/Resuelta/);
  assert.doesNotMatch(requestTracking(),/request-refresh/);
  item.state = 'UNKNOWN';
  assert.match(requestTracking(),/Sin confirmar/);
  clearData();
  assert.equal(requestTracking(),'');
});

test('el acceso a débito admite consultar una adhesión existente', () => {
  runtime.debitEnrollment = true;
  assert.match(debitBanner(), /<b>Ver</);
  assert.doesNotMatch(debitBanner(), /Adherirme/);
  runtime.debitEnrollment = false;
});

test('pago directo en un toque con importe en centavos como condición, jamás como precio', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ok:true}));
  const {request} = await import('../js/api.js');
  for (const [value, expected] of [[9100.5,910050], [0.29,29], [12500.75,1250075]]) {
    assert.equal(cents(value),expected);
  }
  assert.equal(money(9100.5),'$9.100,50');
  assert.equal(money(0),'$0,00');
  assert.equal(cents(null),null);
  assert.equal(cents(10.001),null);
  assert.match(invoicePayButton(invoice),/data-action="pay"[^>]*data-cents="220000"/);
  assert.doesNotMatch(invoicePayButton(invoice),/confirm/i);
  for (const [route, body] of [['payment-create',{idt:'123'}],['payment-resume',{attempt_id:attempt.attempt_id}]]) {
    await assert.rejects(request(route,body),{code:'PAYMENT_INVOICE_CHANGED'});
    await request(route,body,220000);
    const init = fetch.mock.calls.at(-1).arguments[1];
    assert.equal(init.headers['X-Displayed-Cents'],'220000');
    assert.deepEqual(JSON.parse(init.body),body);
  }
  assert.equal(fetch.mock.callCount(),2);
});

test('Inicio solo ofrece pagar la única factura por la deuda exacta y sin conflictos', () => {
  const ready = {...invoice,period:'Diciembre',downloadAvailable:true};
  setupInvoices([ready]);
  assert.match(home(), /data-action="pay"[^>]*data-id="123"[^>]*data-cents="220000"/);
  assert.match(home(), /Descargar última factura/);
  assert.equal(home().match(/Necesito ayuda/g).length,1);
  runtime.endReached = false;
  assert.doesNotMatch(home(), checkout);
  setupInvoices([ready, {...invoice,id:'456'}]);
  assert.doesNotMatch(home(), checkout);
  setupInvoices([ready]);
  for (const state of ['PENDING','UNCONFIRMED','CONFIRMED','CREATING']) {
    runtime.paymentItems = [{...attempt,state,idt:'456'}];
    assert.doesNotMatch(home(), checkout);
  }
  runtime.paymentItems = [];
  runtime.paymentSync = 'error';
  assert.doesNotMatch(home(), checkout);
});

test('Inicio no ofrece pago directo si la deuda es diferente del total', () => {
  for (const debt of [0, 100]) {
    applyOverview({customer:{},invoices:{items:[invoice],endReached:true,nextOffset:null},
      account:{debt,credit:debt ? 0 : 150.50},warnings:debt ? [] : ['ACCOUNT_RECONCILIATION']});
    assert.doesNotMatch(home(), /billing-note|data-action="pay"|saldo es cero/);
    if (!debt) assert.doesNotMatch(billing(),checkout);
    assert.match(home(), debt ? /100,00 pendientes/ : /150,50 a favor/);
    if (!debt) assert.match(billing(), /No tenés deuda/);
  }
});

test('movimientos ordena por fecha y agrupa cancelaciones por referencia', () => {
  runtime.paymentHistoryItems = [{id:'1',amount:2200,date:'2026-01-01'}];
  const cancelled = {...attempt, state:'CANCELLED'};
  runtime.paymentItems = [cancelled,cancelled,{...attempt,attempt_id:'b'.repeat(32)}];
  const panel = paymentPanel();
  assert.match(panel, /Ref\. b{10}[\s\S]*Comprobante 1[\s\S]*<details[\s\S]*rechazados \(1\)[\s\S]*Ref\. a{10}/);
});

test('confirmado reciente queda visible antes de paginar recibos anteriores', () => {
  runtime.paymentHistoryItems = Array.from({length:16},(_,i)=>({id:String(i+1),amount:2200,date:'2026-12-12'}));
  runtime.paymentItems = [attempt];
  const html = paymentPanel();
  assert.match(html,/Pago confirmado[\s\S]*Comprobante 1/);
  assert.doesNotMatch(html,/Comprobante 10/);
});

test('saldo menor: factura completa, sin duplicar intentos ni ofrecer pagos confirmados', () => {
  const item = {...invoice, amount:34999};
  applyOverview({customer:{},invoices:{items:[item],endReached:true,nextOffset:null},account:{debt:34996.74,credit:0},warnings:[]});
  assert.match(billing(), /class="invoice-status" role="cell"><span class="status status-pending">Pendiente<\/span><\/span>/);
  assert.doesNotMatch(billing(), /supera tu deuda|Se paga el total/);
  assert.match(invoicePayButton(item),/data-cents="3499900"/);
  assert.match(invoicePayButton(item), /Pagar<\/button>$/);
  const pending = {...attempt,amount:item.amount,state:'PENDING',can_resume:true};
  runtime.paymentItems = [pending];
  assert.match(billing(),/data-action="payment-resume"/);
  assert.doesNotMatch(billing(),/data-action="pay"/);
  runtime.paymentFocus = {serviceId:'1',attemptId:attempt.attempt_id,fromReturn:true};
  assert.equal(canReopenReturned(pending),true);
  assert.match(paymentStatusBanner(), /Volver a SIRO/);
  runtime.paymentItems = [{...pending,state:'CONFIRMED',can_resume:false}];
  assert.doesNotMatch(billing(),checkout);
});

test('saldo cero no ofrece crear, retomar ni recuperar el enlace', () => {
  for (const debt of [0]) {
    applyOverview({customer:{},invoices:{items:[invoice],endReached:true,nextOffset:null},account:{debt,credit:0},warnings:[]});
    runtime.paymentItems = [];
    assert.doesNotMatch(billing(),checkout);
    const pending = {...attempt,state:'PENDING',can_resume:true};
    runtime.paymentItems = [pending];
    assert.doesNotMatch(billing(),checkout);
    runtime.paymentFocus = {serviceId:'1',attemptId:attempt.attempt_id,fromReturn:true};
    assert.equal(canReopenReturned(pending),false);
    assert.doesNotMatch(billing(),checkout);
    runtime.paymentFocus = null;
  }
});

test('un regreso se restaura solo después de encontrar el intento en este servicio', t => {
  const storage = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
    setItem:(k,v)=>storage.set(k,v),getItem:k=>storage.get(k),removeItem:k=>storage.delete(k)
  }});
  t.after(() => {
    if (previous) Object.defineProperty(globalThis,'sessionStorage',previous);
    else delete globalThis.sessionStorage;
    runtime.returnedIds.clear();
  });
  const pending = {...attempt,state:'PENDING',can_resume:true};
  saveReturns(new Set([pending.attempt_id,'invalid']));
  runtime.returnedIds = readReturns();
  assert.deepEqual([...runtime.returnedIds],[pending.attempt_id]);
  assert.equal(pendingReturn([attempt],runtime.returnedIds),undefined);
  assert.equal(pendingReturn([{...pending,attempt_id:'c'.repeat(32)}],runtime.returnedIds),undefined);
  assert.equal(pendingReturn([pending],runtime.returnedIds),pending);
  runtime.paymentItems=[pending];
  assert.doesNotMatch(invoicePayButton(invoice),checkout);
  assert.equal(invoiceVisibleStatus(invoice).label,'En verificación');
  saveReturns(new Set());
  assert.equal(storage.size,0);
});

test('historial no disponible o vencido permite reingresar sin repetir el mismo error', () => {
  for (const state of ['expired','unavailable']) {
    runtime.paymentHistoryEnabled = state === 'expired';
    runtime.paymentHistoryUnavailable = !runtime.paymentHistoryEnabled;
    runtime.paymentHistoryState = state;
    assert.match(paymentPanel(),/Volver a ingresar/);
    assert.doesNotMatch(paymentPanel(),/movements-retry|Todavía no hay movimientos/);
  }
  runtime.paymentHistoryUnavailable=false;
  assert.doesNotMatch(paymentPanel(),/Volver a ingresar|Todavía no hay movimientos/);
});

test('factura pagada o acreditación incierta no se anuncia en proceso', () => {
  runtime.paymentItems = [{...attempt,accreditation_state:'UNKNOWN'}];
  assert.doesNotMatch(paymentPanel(),/Acreditación en proceso/);
  setupInvoices([{...invoice,status:'Pagada'}]);
  for(const a of [attempt,{...attempt,accreditation_state:'UNKNOWN'}]){
    runtime.paymentItems=[a];
    assert.match(paymentPanel(),/Factura saldada/);
    assert.doesNotMatch(paymentPanel()+billing(),/Acreditación en proceso|puede demorar entre 1 y 2 días hábiles|puede tardar en reflejar/);
  }
});

test('SIRO confirmado con factura desconocida mantiene un solo mensaje simple al regresar', () => {
  runtime.paymentItems = [{...attempt, accreditation_state:'UNKNOWN'}];
  runtime.paymentFocus = { serviceId:'1', fromReturn:true, attemptId:attempt.attempt_id };
  assert.match(home(), /1 pago confirmado/);
  assert.match(billing(), /Pago confirmado.*1 y 2 días hábiles/);
  assert.doesNotMatch(home() + billing(), /en acreditación|Acreditación en proceso|Verificando tu pago/);
  assert.doesNotMatch(billing(), checkout);
});

test('el retorno de otra página solo permite reabrir la factura pendiente por el importe original', () => {
  setupInvoices([]);
  const pending = {...attempt, state:'PENDING',can_resume:true};
  runtime.paymentFocus = { serviceId:'1', fromReturn:true, attemptId:attempt.attempt_id };
  runtime.paymentItems = [pending];
  for (const recoveryInvoice of [null,{...invoice,id:'987'},{...invoice,status:'Pagada'},{...invoice,amount:1},invoice]) {
    pending.recoveryInvoice = recoveryInvoice;
    assert.equal(canReopenReturned(pending), recoveryInvoice === invoice);
  }
});

test('el acceso directo con historial parcial necesita coincidencia del servidor', () => {
  runtime.endReached = false; runtime.nextOffset = 10;
  for (const id of [null,'789',invoice.id]) {
    runtime.directInvoiceId = id;
    assert.equal(home().includes('data-home-pay'), id === invoice.id);
  }
  runtime.paymentItems = [attempt];
  assert.doesNotMatch(home(), checkout);
});

test('el resumen nuevo prevalece y evita ofrecer adhesión a un suspendido', () => {
  runtime.debitEnrollment = true;
  runtime.connectionDetails = {connectionState:'online'};
  applyOverview({customer:{serviceStatus:'Suspendido',connectionState:'offline'}, invoices:{items:[invoice],endReached:true,nextOffset:null},
    account:{debt:2200,credit:0},warnings:[]});
  assert.equal(runtime.connectionDetails,null);
  assert.doesNotMatch(home()+billing(), /data-action="debit-open"/);
  assert.match(billing(),/Vencimiento no informado/);
  assert.doesNotMatch(billing(),/Vence el <\/span>No disponible/);
  runtime.debitEnrollment = false;
});

test('un fallo posterior no contradice la confirmación del mismo servicio', () => {
  runtime.paymentItems = [attempt];
  runtime.paymentFocus = {attemptId:attempt.attempt_id, serviceId:'1', fromReturn:true};
  runtime.paymentSync = 'error';
  runtime.paymentError = 'Error posterior';
  assert.match(paymentStatusBanner(), /Pago confirmado/);
  assert.doesNotMatch(billing()+home(), /No pudimos verificar|Error posterior|Revisá el estado del pago/);
  assert.doesNotMatch(billing(), checkout);
  runtime.selectedServiceId = '5';
  assert.doesNotMatch(paymentStatusBanner(), /Pago confirmado/);
  assert.match(paymentStatusBanner(), /Error posterior/);
});

test('las pendientes preceden al débito sin cambiar el orden de los datos', () => {
  const rows = [{...invoice,period:'Diciembre'}, {...invoice,id:'222',period:'Noviembre'},
    {...invoice,id:'111',period:'Octubre',status:'Pagada'}];
  setupInvoices(rows);
  runtime.paymentItems = [attempt];
  runtime.debitEnrollment = true;
  const html = billing();
  const index = html.indexOf('data-action="debit-open"');
  assert.ok(html.indexOf('Noviembre') >= 0 && html.indexOf('Noviembre') < index);
  assert.ok(index < html.indexOf('Diciembre') && index < html.indexOf('Octubre'));
  assert.equal(rows[0].id,'123');
  runtime.debitEnrollment = false;
});

test('Movimientos no invita a consultar un intento de una factura ya saldada', () => {
  runtime.paymentItems = [{...attempt,state:'PENDING',accreditation_state:'UNKNOWN'}];
  assert.match(paymentPanel(), /Consultar estado/);
  setupInvoices([{...invoice,status:'Pagada'}]);
  assert.match(paymentPanel(), /Factura saldada/);
  assert.doesNotMatch(paymentPanel(), /Consultar estado/);
});

test('la recuperación de saldo conserva avisos ajenos y no ofrece pago durante la lectura', async () => {
  const data = await import('../js/data.js');
  applyOverview({customer:{}, account:{debt:null,credit:null}, invoices:{items:[invoice],endReached:true,nextOffset:null},
    warnings:['BALANCE_UNAVAILABLE','COMMERCIAL_UNAVAILABLE']});
  assert.equal(runtime.balanceRetrying,true);
  assert.doesNotMatch(billing(), checkout);
  data.updateBalance({debt:0,credit:0});
  assert.deepEqual(runtime.warnings,['COMMERCIAL_UNAVAILABLE','ACCOUNT_RECONCILIATION']);
  assert.equal(data.debt,0);
});

test('credenciales erróneas y diagnóstico técnico sin contenido de la consulta',async t=>{
  const {request} = await import('../js/api.js');
  const fetch = t.mock.method(globalThis,'fetch',async()=>Response.json({}));
  fetch.mock.mockImplementationOnce(()=>Response.json({error:{code:'INVALID_CREDENTIALS'}},{status:401}));
  await assert.rejects(request('login',{}),{message:'Usuario o contraseña incorrectos.'});
  fetch.mock.mockImplementationOnce(()=>Response.json({serviceRevision:'rev'}));
  await request('bootstrap');
  fetch.mock.mockImplementationOnce(()=>{throw new Error('mensaje privado');});
  await assert.rejects(request('invoice?id=123'));
  await request('payments');
  const [url,init]=fetch.mock.calls.at(-1).arguments;
  assert.equal(init.headers['X-Portal-Event'],'UI_CONNECTION');
  assert.doesNotMatch(JSON.stringify([url,init]),/privado|123|invoice/);
  await request('overview');
  assert.equal(fetch.mock.calls.at(-1).arguments[1].headers['X-Portal-Event'],undefined);
});
