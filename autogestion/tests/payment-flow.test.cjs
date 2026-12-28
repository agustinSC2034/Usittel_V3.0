const assert=require('node:assert/strict');
(async()=>{
 const {resolvePaymentFlow,canRecoverPosting}=await import('../js/payment-flow.js');
 const {runtime,applyOverview}=await import('../js/data.js');
 const {invoiceVisibleStatus,invoicePayButton}=await import('../js/components.js');
 const {paymentStatusBanner,paymentPanel}=await import('../js/payment-view.js');
 const id='a'.repeat(32);let count=0;
 const attempt=(state='CONFIRMED',extra={})=>({attempt_id:id,idt:'123',state,amount:121,siro_payment_confirmed:state==='CONFIRMED',phantom_posting_state:'NOT_POSTED',accreditation_state:'WAITING',...extra});
 for(const legacy of ['NOT_POSTED','POSTING','POST_UNCONFIRMED','POSTED','NEEDS_REVIEW']){
   const calls=[];await resolvePaymentFlow([attempt('CONFIRMED',{phantom_posting_state:legacy,can_post_to_phantom:true})],{postingEnabled:true,selectedServiceId:'1',request:async r=>{calls.push(r);throw Error(r);}});
   assert.deepEqual(calls,[]);assert.equal(canRecoverPosting(attempt(),true),false);count++;
 }
 const calls=[];let updates=0;
 await resolvePaymentFlow([attempt('PENDING')],{targetAttemptId:id,request:async r=>{calls.push(r);return attempt();},onUpdate:()=>updates++});
 assert.deepEqual(calls,['payment-reconcile']);assert.equal(updates,1);count++;
 await assert.rejects(resolvePaymentFlow([attempt('PENDING')],{request:async()=>attempt('CONFIRMED',{attempt_id:'b'.repeat(32)})}));count++;
 let current=true;updates=0;await resolvePaymentFlow([attempt('PENDING')],{request:async()=>{current=false;return attempt();},isCurrent:()=>current,onUpdate:()=>updates++});assert.equal(updates,0);count++;
 runtime.mode='phantom';runtime.paymentsEnabled=true;runtime.paymentSync='ready';runtime.selectedServiceId='1';runtime.paymentFocus={attemptId:id,serviceId:'1'};runtime.paymentHistoryItems=[];
 runtime.paymentItems=[attempt()];
 assert.match(paymentStatusBanner(),/Pago confirmado/);assert.match(paymentStatusBanner(),/121.*1 y 2 días hábiles/);assert.match(paymentPanel(),/Pago confirmado[\s\S]*1 y 2 días hábiles/);
 assert.match(invoicePayButton({id:'123'}),/disabled/);assert.match(invoiceVisibleStatus({id:'123',status:'Pendiente'}).hint,/Acreditación en proceso/);count++;
 runtime.paymentFocus=null;assert.match(paymentPanel(),/Pago confirmado[\s\S]*1 y 2 días hábiles/);count++;
 runtime.paymentItems=[attempt('CONFIRMED',{accreditation_state:'SETTLED'})];runtime.paymentFocus={attemptId:id,serviceId:'1'};
 assert.match(paymentStatusBanner(),/Factura saldada/);assert.equal(invoiceVisibleStatus({id:'123',status:'Pendiente'}).label,'Pagada');count++;
 // Legacy direct posting is not evidence that the current invoice is still settled.
 runtime.paymentItems=[attempt('CONFIRMED',{phantom_payment_posted:true,phantom_posting_state:'POSTED'})];
 assert.equal(invoiceVisibleStatus({id:'123',status:'Pendiente'}).label,'Pago confirmado');assert.match(paymentStatusBanner(),/Pago confirmado/);count++;
 const invoice={id:'123',status:'Pendiente',amount:121};
 applyOverview({customer:{},invoices:{items:[invoice],nextOffset:null,endReached:true},account:{debt:121,credit:0},warnings:[]});
 runtime.paymentItems=[attempt('PENDING',{can_resume:true})];
 runtime.paymentFocus={attemptId:id,serviceId:'1',fromReturn:true,checking:true};
 assert.match(paymentStatusBanner(),/Verificando tu pago/);
 assert.match(paymentStatusBanner(), /<details[^>]*><summary>Opciones de pago<\/summary>/);
 assert.doesNotMatch(paymentStatusBanner(), /Saliste de SIRO sin pagar/);
 assert.match(invoicePayButton(invoice),/disabled/);
 assert.equal(invoiceVisibleStatus(invoice).label,'En verificación');
 assert.match(invoicePayButton({id:'456',status:'Pendiente',amount:99}),/>Pagar</);
 runtime.paymentFocus.checking=false;
 for(const state of ['PENDING','UNCONFIRMED']) {
   runtime.paymentItems=[attempt(state,{can_resume:true})];
   assert.match(invoicePayButton(invoice),/Consultar estado/);
   assert.equal(invoiceVisibleStatus(invoice).label,'En verificación');
   assert.doesNotMatch(paymentStatusBanner()+paymentPanel()+invoicePayButton(invoice),/retomar|Pago confirmado|payment-create/i);
   assert.doesNotMatch(paymentPanel()+invoicePayButton(invoice),/payment-resume/);
   assert.match(paymentStatusBanner(),new RegExp(`data-action="payment-resume"[^>]*data-attempt="${id}"`));
   runtime.paymentFocus.fromReturn=false;
   assert.match(invoicePayButton(invoice),/Retomar pago/);
   assert.match(invoicePayButton(invoice),/data-action="payment-resume"/);
   assert.match(invoicePayButton(invoice),new RegExp(`data-attempt="${id}"`));
   assert.equal(invoiceVisibleStatus(invoice).label,'Pendiente');
   for(const view of [paymentStatusBanner(),paymentPanel()]) {
     assert.match(view,/Si ya pagaste, no vuelvas a pagar\. El pago puede demorar en aparecer en tu estado de cuenta\./);
   }
   runtime.paymentFocus.fromReturn=true;
 }
 runtime.paymentItems=[attempt('UNCONFIRMED',{can_resume:false})];
 assert.equal(invoiceVisibleStatus(invoice).label,'En verificación');
 assert.match(invoicePayButton(invoice),/Consultar estado/);
 assert.match(paymentStatusBanner(),/Todavía no pudimos confirmar/);
 assert.doesNotMatch(paymentStatusBanner(),/payment-resume/);
 for(const state of ['REJECTED','CANCELLED']) {
   runtime.paymentItems=[attempt(state)];
   assert.match(invoicePayButton(invoice),/>Pagar</);
 }
 runtime.paymentItems=[attempt('CONFIRMED')];
 assert.doesNotMatch(paymentStatusBanner(),/payment-resume/);
 assert.equal(invoiceVisibleStatus(invoice).label,'Pago confirmado');
 assert.match(paymentStatusBanner(),/Pago confirmado/);
 count++;
 for(const state of ['WAITING','UNKNOWN','SETTLED']) {
   runtime.paymentItems=[attempt('CONFIRMED',{accreditation_state:state})];
   await resolvePaymentFlow(runtime.paymentItems,{targetAttemptId:id,request:()=>assert.fail('No volver a consultar un pago confirmado')});
   assert.match(paymentStatusBanner(), /Pago confirmado/);
   assert.match(paymentStatusBanner(), state==='SETTLED' ? /ya figura pagada/ : /1 y 2 días hábiles/);
   assert.doesNotMatch(paymentStatusBanner(),/Verificando|Volver a SIRO|No pudimos/);
   count++;
 }
 runtime.selectedServiceId='2';assert.equal(paymentStatusBanner(),'');count++;
 applyOverview({customer:{},invoices:{items:[],nextOffset:null,endReached:true},account:{debt:121,credit:2.35},warnings:[]});
 const data=await import('../js/data.js');assert.equal(data.debt,121);assert.equal(data.credit,2.35);count++;
 console.log('native settlement flow: '+count+' regression checks');
})().catch(e=>{console.error(e);process.exitCode=1;});
