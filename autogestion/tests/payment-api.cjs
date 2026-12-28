module.exports=async({jar,scenario,check,login,assert,fs,path,dir,clearRate,config,settings,sleep,base})=>{
  const displayed=cents=>({headers:{'X-Displayed-Cents':String(cents)}});
  const physical=route=>{const [name,query]=route.split('?',2);const params=new URLSearchParams(query||'');params.set('route',name);return base.replace(/\/api\/$/,'/api.php')+'?'+params.toString();};
  const configured=(idle=900)=>settings('phantom',idle).replace("'mode'=>'phantom'","'mode'=>'phantom','siro'=>['enabled'=>true,'user'=>'fixture-user','password'=>'fixture-password','return_base'=>'http://127.0.0.1:4174/autogestion','receipt_start'=>70000,'receipt_end'=>70020]");
  fs.writeFileSync(config,configured());clearRate();scenario('normal');
  const u=jar();const signedIn=await login(u);await u.call('invoices');
  check('login de servicio único habilita SIRO configurado',()=>assert.equal(signedIn.data.payments_enabled,true));
  check('login mantiene imputación deshabilitada por configuración',()=>assert.equal(signedIn.data.phantom_posting_enabled,false));
  for(const [name,expected] of [['history-single','1000'],['history-two',null]]) {
    scenario(name);await u.call('overview');
    const hint=await u.call('direct-invoice');
    const hidden=await u.call('invoice?id=990');
    check(name+' verifica todas las páginas sin habilitar detalles no cargados',()=>{
      assert.equal(hint.status,200);assert.deepEqual(hint.data,{id:expected});assert.equal(hidden.status,404);
    });
  }
  scenario('normal');await u.call('overview');
  const balance=await u.call('balance-check');
  check('reconsulta de saldo sin restar el pago',()=>assert.equal(balance.data.debt,12500.75));
  const restored=await u.call('bootstrap');check('bootstrap conserva habilitación SIRO',()=>assert.equal(restored.data.payments_enabled,true));
  for(const b of [{idt:'123',Importe:1},{idt:'123',IDA:5},{idt:'123',URL_OK:'https://evil.invalid'},{idt:123}]) {
    const r=await u.call('payment-create',b);check('pago rechaza campos/control cliente',()=>assert.equal(r.status,400));
  }
  let r=await u.call('payment-create',{idt:'123'},{noCsrf:true});check('pago exige CSRF',()=>assert.equal(r.status,403));
  r=await u.call('payment-create',{idt:'999'});check('pago rechaza factura fuera de sesión',()=>assert.equal(r.status,404));
  scenario('lab-debt');r=await u.call('payment-create',{idt:'123'});check('pago rechaza PAGADA',()=>assert.equal(r.status,409));
  scenario('foreign-invoice');r=await u.call('payment-create',{idt:'123'});check('pago rechaza factura ajena reconsultada',()=>assert.equal(r.status,503));
  scenario('invalid-invoice');r=await u.call('payment-create',{idt:'123'});check('pago rechaza estado/importes no confirmados',()=>assert.equal(r.status,409));
  scenario('balance-error');
  r=await u.call('payment-create',{idt:'123'},displayed(2000025));
  check('saldo inaccesible antes de iniciar SIRO',()=>{
    assert.equal(r.status,503);
    assert.equal(r.data.error.code,'PAYMENT_START_BALANCE_UNAVAILABLE');
    assert.equal(r.data.checkout_url,undefined);
  });
  for (const balance of ['zero','credit']) {
    scenario(balance);
    const blocked=await u.call('payment-create',{idt:'123'},displayed(2000025));
    check('sin cobro cuando no hay deuda: '+balance,()=>assert.equal(blocked.data.error.code,'PAYMENT_BALANCE'));
  }
  fs.writeFileSync(path.join(dir,'payment-invoice-total'),'12500.75');
  scenario('normal');
  for (const stale of [undefined, 910050, 1250074, 1250076, '12500.75', -1]) {
    const changed=await u.call('payment-create',{idt:'123'},stale===undefined?{}:displayed(stale));
    check('importe no coincide o no está disponible, nunca se reserva ni se envía '+stale,()=>{
      assert.equal(changed.status,409,changed.text);
      assert.equal(changed.data.error.code,stale===undefined?'PAYMENT_REFRESH_REQUIRED':'PAYMENT_INVOICE_CHANGED');
      assert.equal(fs.existsSync(path.join(dir,'siro-fixture-request.json')),false);
    });
  }
  scenario('lower-balance');
  const shownBalance=await u.call('balance-check');
  const wrongTotal=await u.call('payment-create',{idt:'123'},displayed(1249849));
  check('el saldo no sustituye el importe de factura',()=>{
    assert.equal(shownBalance.data.debt,12498.49);
    assert.equal(wrongTotal.data.error.code,'PAYMENT_INVOICE_CHANGED');
    assert.equal(fs.existsSync(path.join(dir,'siro-fixture-request.json')),false);
  });
  const [a,b]=await Promise.all([u.call('payment-create',{idt:'123'},displayed(1250075)),u.call('payment-create',{idt:'123'},displayed(1250075))]);
  check('dos requests devuelven un único intento y checkout oficial',()=>{
    assert.equal(a.status,200);assert.equal(a.data.attempt_id,b.data.attempt_id);assert.equal(a.data.state,'PENDING');
    assert.match(a.data.checkout_url,/^https:\/\/siropagos\.bancoroela\.com\.ar\/Home\/Pago\/[a-f0-9]{64}$/);
    assert.equal(a.data.phantom_payment_posted,false);assert.doesNotMatch(a.text,/fixture-password|fixture-token|nro_comprobante|reference|cpe/);
  });
  check('deuda positiva menor por 2,26 permite pagar únicamente el total mostrado',()=>{
    const sent=JSON.parse(fs.readFileSync(path.join(dir,'siro-fixture-request.json'),'utf8'));
    assert.equal(sent.Importe,12500.75);
    assert.equal(a.data.amount,12500.75);
  });
  scenario('normal');
  const ret=await fetch(physical('payment-return?result=ok&attempt='+a.data.attempt_id+'&IdResultado=forged&IdReferenciaOperacion=forged'),{redirect:'manual'});
  check('retorno descarta query y conserva solo attempt_id',()=>{assert.equal(ret.status,303);assert.equal(ret.headers.get('location'),'/autogestion/#/facturas?attempt='+a.data.attempt_id);});
  const errorRet=await fetch(physical('payment-return?result=error&attempt='+a.data.attempt_id+'&Estado=RECHAZADA&Importe=1&IDA=5'),{redirect:'manual'});
  check('retorno ERROR falsificado no modifica resultado',()=>{assert.equal(errorRet.status,303);assert.equal(errorRet.headers.get('location'),'/autogestion/#/facturas?attempt='+a.data.attempt_id);});
  const rootRet=await fetch(physical('payment-return?result=ok&attempt='+a.data.attempt_id+'&IdResultado=forged').replace('/autogestion/api.php','/api.php'),{redirect:'manual'});
  check('retorno físico del subdominio raíz conserva solo attempt_id',()=>{assert.equal(rootRet.status,303);assert.equal(rootRet.headers.get('location'),'/#/facturas?attempt='+a.data.attempt_id);});
  r=await u.call('payments');check('lista privada mantiene pendiente tras retorno falso',()=>{assert.equal(r.data.items[0].state,'PENDING');assert.equal(r.data.items[0].checkout_url,undefined);});
  // The duplicate create now checks SIRO too. Advance only this fixture's query
  // cache instead of weakening the production five-second query throttle.
  const attemptFile=path.join(dir,'siro-attempts.json');
  const fixtureState=JSON.parse(fs.readFileSync(attemptFile,'utf8'));
  fixtureState.attempts[a.data.attempt_id].checked_at=0;fs.writeFileSync(attemptFile,JSON.stringify(fixtureState));
  scenario('cancelled');r=await u.call('payment-reconcile',{attempt_id:a.data.attempt_id});check('cancelación real se consulta backend',()=>assert.equal(r.data.state,'CANCELLED'));
  scenario('normal');r=await u.call('payment-create',{idt:'123'},displayed(1250075));const second=r.data;
  check('cancelación permite intento nuevo',()=>assert.notEqual(second.attempt_id,a.data.attempt_id));
  await u.call('logout',{});const recovered=jar();clearRate();await login(recovered);scenario('confirmed');
  r=await recovered.call('payment-reconcile',{attempt_id:second.attempt_id});
  check('nueva sesión recupera y confirma SIRO sin tocar Phantom',()=>{assert.equal(r.data.state,'CONFIRMED');assert.equal(r.data.siro_payment_confirmed,true);assert.equal(r.data.phantom_payment_posted,false);});
  const postingConfigured=()=>configured().replace("'mode'=>'phantom'","'mode'=>'phantom','phantom_posting'=>['enabled'=>true,'lab_ida'=>1,'crm_url'=>'https://fixture.invalid/PHANTOM/Includes/CRM/API_CRM.php','origin'=>'SIRO Mi USITTEL']");
  fs.writeFileSync(config,postingConfigured());
  const fresh=jar();clearRate();const freshLogin=await login(fresh);
  check('login habilita consulta de imputación sin necesitar recargar',()=>assert.equal(freshLogin.data.phantom_posting_enabled,false));
  const freshBootstrap=await fresh.call('bootstrap');
  check('login y recarga conservan las mismas habilitaciones',()=>{assert.equal(freshLogin.data.phantom_posting_enabled,freshBootstrap.data.phantom_posting_enabled);assert.equal(freshLogin.data.payments_enabled,freshBootstrap.data.payments_enabled);});
  await fresh.call('logout',{});const signedOut=await fresh.call('bootstrap');
  check('logout elimina ambas habilitaciones',()=>{assert.equal(signedOut.data.phantom_posting_enabled,false);assert.equal(signedOut.data.payments_enabled,false);});
  r=await recovered.call('bootstrap');check('bootstrap habilita escritura Phantom sólo con compuerta explícita',()=>assert.equal(r.data.phantom_posting_enabled,false));
  await recovered.call('invoices');
  r=await recovered.call('payment-post',{attempt_id:second.attempt_id},{noCsrf:true});check('imputación exige CSRF',()=>assert.equal(r.status,403));
  const [postA,postB]=await Promise.all([recovered.call('payment-post',{attempt_id:second.attempt_id}),recovered.call('payment-post',{attempt_id:second.attempt_id})]);
  r=postA;
  check('pestañas antiguas y requests simultáneos no pueden imputar',()=>{assert.equal(postA.status,409);assert.equal(postB.status,409);assert.equal(postA.data.error.code,'PHANTOM_POSTING_DISABLED');assert.equal(fs.existsSync(path.join(dir,'phantom-post-calls')),false);});
  r=await recovered.call('payments');check('confirmado espera rendición sin atribuir imputación',()=>{const p=r.data.items.find(p=>p.attempt_id===second.attempt_id);assert.equal(p.state,'CONFIRMED');assert.equal(p.accreditation_state,'WAITING');assert.equal(p.can_post_to_phantom,false);});
  r=await recovered.call('payment-create',{idt:'123'},displayed(1250075));check('no permite otro cobro mientras espera rendición',()=>{assert.equal(r.status,200);assert.equal(r.data.attempt_id,second.attempt_id);assert.equal(r.data.checkout_url,undefined);});
  // External native settlement, no call to the portal's writer.
  fs.writeFileSync(path.join(dir,'phantom-posted'),'native');
  const durable=JSON.parse(fs.readFileSync(attemptFile,'utf8'));durable.attempts[second.attempt_id].accreditation_checked_at=0;fs.writeFileSync(attemptFile,JSON.stringify(durable));
  r=await recovered.call('payments');check('rendición nativa salda factura mediante lectura sin segundo recibo',()=>{const p=r.data.items.find(p=>p.attempt_id===second.attempt_id);assert.equal(p.accreditation_state,'SETTLED');assert.equal(p.phantom_payment_posted,false);assert.equal(fs.existsSync(path.join(dir,'phantom-post-calls')),false);});
  r=await recovered.call('payment-create',{idt:'123'},displayed(1250075));check('factura saldada no vuelve a cobrarse',()=>assert.equal(r.status,409));
  r=await recovered.call('overview');check('saldo permanece exactamente como lo informa Phantom',()=>{assert.equal(r.data.account.debt,12500.75);assert.equal(r.data.invoices.items[0].status,'Pagada');});
  await recovered.call('logout',{});r=await recovered.call('payments');check('logout bloquea lectura de intentos',()=>assert.equal(r.status,401));
  fs.writeFileSync(config,configured(1));clearRate();const expired=jar();await login(expired);await sleep(1100);r=await expired.call('payment-create',{idt:'123'});
  check('sesión vencida no inicia pago',()=>assert.ok([401,403].includes(r.status)));
  fs.writeFileSync(config,postingConfigured());scenario('services-two');clearRate();const multi=jar();r=await login(multi);
  check('multicontrato habilita SIRO y posting aunque lab_ida no coincida al seleccionar otro contrato',()=>{
    assert.equal(r.data.payments_enabled,true);assert.equal(r.data.phantom_posting_enabled,false);
  });
  await multi.call('invoices');
  r=await multi.call('payment-create',{idt:'500'});check('factura de servicio propio pero no seleccionado rechazada',()=>assert.equal(r.status,404));
  const staleRevision=multi.serviceRevision;
  const same=await multi.call('select-service',{serviceId:'1'});
  const stillLoaded=await multi.call('invoice?id=100',undefined,{headers:{'X-Service-Revision':staleRevision}});
  check('volver a elegir el mismo contrato conserva revisión e historial',()=>{
    assert.equal(same.data.serviceRevision,staleRevision);assert.equal(stillLoaded.status,200);
  });
  r=await multi.call('select-service',{serviceId:'5'});
  check('cambio de servicio recalcula pagos e imputación',()=>{assert.equal(r.status,200);assert.equal(r.data.payments_enabled,true);assert.equal(r.data.phantom_posting_enabled,false);assert.equal(r.data.selectedServiceId,'5');});
  r=await multi.call('payment-create',{idt:'500'},{headers:{'X-Service-Revision':staleRevision}});
  check('revisión anterior no inicia pago del nuevo contrato',()=>assert.equal(r.status,409));
  r=await multi.call('payment-create',{idt:'100'});check('factura del contrato anterior rechazada',()=>assert.equal(r.status,404));
  r=await multi.call('payment-create',{idt:'999'});check('factura externa rechazada',()=>assert.equal(r.status,404));
  for(const body of [{idt:'500',IDA:1},{idt:'500',Importe:1}]) {
    r=await multi.call('payment-create',body);check('IDA e importe del navegador rechazados en multicontrato',()=>assert.equal(r.status,400));
  }
  await multi.call('invoices');
  const [multiA,multiB]=await Promise.all([multi.call('payment-create',{idt:'500'},displayed(1000)),multi.call('payment-create',{idt:'500'},displayed(1000))]);
  check('contrato seleccionado crea un solo intento con importe backend',()=>{
    assert.equal(multiA.status,200,multiA.text);assert.equal(multiB.status,200,multiB.text);
    assert.equal(multiA.data.attempt_id,multiB.data.attempt_id);assert.equal(multiA.data.amount,10);
    const request=JSON.parse(fs.readFileSync(path.join(dir,'siro-fixture-request.json'),'utf8'));
    assert.equal(request.Importe,10);assert.equal(request.nro_cliente_empresa,'5555555555555555555');
  });
  r=await multi.call('payment-resume',{attempt_id:multiA.data.attempt_id},{noCsrf:true});check('continuar pago exige CSRF',()=>assert.equal(r.status,403));
  r=await multi.call('payment-resume',{attempt_id:second.attempt_id});check('no permite retomar intento de otro contrato',()=>assert.equal(r.status,404));
  r=await multi.call('payment-resume',{attempt_id:multiA.data.attempt_id},displayed(999));
  check('no se reabre checkout con un importe distinto al mostrado',()=>{assert.equal(r.status,409);assert.equal(r.data.error.code,'PAYMENT_INVOICE_CHANGED');assert.equal(r.data.checkout_url,undefined);});
  const [resumeA,resumeB]=await Promise.all([multi.call('payment-resume',{attempt_id:multiA.data.attempt_id},displayed(1000)),multi.call('payment-resume',{attempt_id:multiA.data.attempt_id},displayed(1000))]);
  check('cerrar checkout y retomarlo conserva intento y enlace, sin segundo create',()=>{
    assert.equal(resumeA.status,200,resumeA.text);assert.equal(resumeB.status,200,resumeB.text);
    assert.equal(resumeA.data.attempt_id,multiA.data.attempt_id);assert.equal(resumeB.data.attempt_id,multiA.data.attempt_id);
    assert.equal(resumeA.data.checkout_url,multiA.data.checkout_url);assert.equal(resumeB.data.checkout_url,multiA.data.checkout_url);
  });
  fs.writeFileSync(path.join(dir,'siro-scenario'),'query-timeout');r=await multi.call('payment-resume',{attempt_id:multiA.data.attempt_id},displayed(1000));
  check('consulta fallida conserva Pagar con el mismo checkout, nunca otro intento',()=>{assert.equal(r.data.state,'UNCONFIRMED');assert.equal(r.data.can_resume,true);assert.equal(r.data.checkout_url,multiA.data.checkout_url);});
  fs.writeFileSync(path.join(dir,'siro-scenario'),'empty');
  r=await multi.call('payment-reconcile',{attempt_id:multiA.data.attempt_id});
  check('consulta vacía no significa pago ni cancelación: conserva recuperación',()=>{assert.equal(r.data.state,'UNCONFIRMED');assert.equal(r.data.can_resume,true);assert.equal(r.data.can_post_to_phantom,false);});
  const reopened=jar();await login(reopened);await reopened.call('select-service',{serviceId:'5'});await reopened.call('invoices');
  r=await reopened.call('payments');check('cerrar y volver a ingresar recupera Pagar automáticamente',()=>{assert.equal(r.data.items[0].can_resume,true);assert.equal(r.data.items[0].attempt_id,multiA.data.attempt_id);assert.equal(r.data.items[0].checkout_url,undefined);});
  const [unknownA,unknownB]=await Promise.all([reopened.call('payment-resume',{attempt_id:multiA.data.attempt_id},displayed(1000)),multi.call('payment-resume',{attempt_id:multiA.data.attempt_id},displayed(1000))]);
  check('dos sesiones retoman UNCONFIRMED con un único intento y enlace',()=>{for(const response of [unknownA,unknownB]) {assert.equal(response.status,200,response.text);assert.equal(response.data.attempt_id,multiA.data.attempt_id);assert.equal(response.data.checkout_url,multiA.data.checkout_url);}});
  const savedAttempts=JSON.parse(fs.readFileSync(path.join(dir,'siro-attempts.json'),'utf8'));
  check('recuperación no reserva otro comprobante ni crea otro intento SIRO',()=>assert.equal(Object.values(savedAttempts.attempts).filter(a=>a.ida===5 && a.idt==='500').length,1));
  fs.writeFileSync(path.join(dir,'siro-scenario'),'cancel-next-check');
  r=await multi.call('payment-resume',{attempt_id:multiA.data.attempt_id},{noCsrf:true});
  check('renovar un enlace también exige CSRF',()=>assert.equal(r.status,403));
  const [renewA,renewB]=await Promise.all([reopened.call('payment-resume',{attempt_id:multiA.data.attempt_id},displayed(1000)),multi.call('payment-resume',{attempt_id:multiA.data.attempt_id},displayed(1000))]);
  check('cancelación detectada al tocar Pagar renueva una sola vez, incluso desde dos sesiones',()=>{
    assert.equal(renewA.status,200,renewA.text);assert.equal(renewB.status,200,renewB.text);
    assert.notEqual(renewA.data.attempt_id,multiA.data.attempt_id);assert.equal(renewA.data.attempt_id,renewB.data.attempt_id);
    assert.notEqual(renewA.data.checkout_url,multiA.data.checkout_url);assert.equal(renewA.data.checkout_url,renewB.data.checkout_url);
    const attempts=Object.values(JSON.parse(fs.readFileSync(path.join(dir,'siro-attempts.json'),'utf8')).attempts).filter(a=>a.ida===5 && a.idt==='500');
    assert.equal(attempts.length,2);assert.equal(attempts.filter(a=>a.state==='CANCELLED').length,1);
  });
  await reopened.call('logout',{});
  fs.unlinkSync(path.join(dir,'siro-scenario'));
  scenario('normal');
  r=await multi.call('payments');check('solo aparecen intentos del contrato seleccionado',()=>{assert.equal(r.status,200);assert.deepEqual(r.data.items.map(a=>a.idt),['500','500']);assert.doesNotMatch(r.text,/check_reason|CONSULT_|RESULT_/);});
  r=await multi.call('payment-reconcile',{attempt_id:second.attempt_id});check('intento del otro contrato no se puede consultar',()=>assert.equal(r.status,404));
  r=await multi.call('payment-post',{attempt_id:second.attempt_id});check('imputación siempre bloqueada también en otro contrato',()=>assert.equal(r.status,409));
  r=await multi.call('select-service',{serviceId:'1'});check('volver al contrato inicial mantiene habilitación',()=>{assert.equal(r.data.payments_enabled,true);assert.equal(r.data.phantom_posting_enabled,false);});
  r=await multi.call('payments');check('intento de B no aparece en A',()=>{assert.equal(r.status,200);assert.ok(r.data.items.every(a=>a.idt!=='500'));});
  await multi.call('logout',{});
  fs.unlinkSync(path.join(dir,'phantom-posted'));
  fs.writeFileSync(path.join(dir,'payment-invoice-total'),'12500.75');
  clearRate();scenario('history-many');
  const original=jar();await login(original);await original.call('overview');await original.call('invoices?offset=10');
  const started=await original.call('payment-create',{idt:'990'},displayed(1250075));
  check('pago simulado de página dos',()=>assert.equal(started.status,200));
  await original.call('logout',{});
  clearRate();const retry=jar();await login(retry);await retry.call('overview');
  const attempt={attempt_id:started.data.attempt_id};
  const checked=await retry.call('payment-reconcile',attempt);
  const resumed=await retry.call('payment-resume',attempt,displayed(1250075));
  check('tras ingresar de nuevo se retoma el mismo intento sin cargar la segunda página',()=>{
    assert.equal(checked.data.recoveryInvoice.id,'990');assert.equal(checked.data.recoveryInvoice.status,'Pendiente');
    assert.equal(resumed.status,200);assert.ok(resumed.data.checkout_url);
    assert.equal(resumed.data.attempt_id,attempt.attempt_id);assert.equal(resumed.data.checkout_url,started.data.checkout_url);
  });
  await retry.call('logout',{});
  fs.writeFileSync(config,settings());scenario('normal');
};
