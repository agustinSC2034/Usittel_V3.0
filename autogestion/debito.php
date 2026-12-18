<?php
declare(strict_types=1);
// Standalone document. No chat, analytics, push scripts, third-party frames or external form targets.
header("Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; worker-src 'none'");
header('Cache-Control: private, no-store');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');
header('X-Frame-Options: DENY');
header('Content-Type: text/html; charset=utf-8');
?>
<!doctype html>
<html lang="es-AR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>Débito automático · Mi USITTEL</title>
  <link rel="icon" href="assets/favicon.png">
  <link rel="stylesheet" href="assets/app.css">
  <link rel="stylesheet" href="assets/debit.css">
  <script type="module" src="js/debit-entry.js?v=20261217-modal"></script>
</head>
<body class="debit-screen">
  <div id="billing-background" aria-hidden="true" inert></div>
  <dialog class="debit-card" aria-labelledby="debit-title">
    <button type="button" id="debit-close" aria-label="Cerrar y volver" autofocus>×</button>
    <img src="assets/usittel-logo.png" width="123" height="33" alt="USITTEL">
    <h1 id="debit-title">Débito automático</h1>
    <p class="debit-address" id="service"></p>
    <div id="cases" hidden></div>
    <div tabindex="-1" class="debit-box" id="flow" aria-live="polite">Consultando tu adhesión…</div>
    <a class="debit-back" id="return" href="./#/facturas">Volver a Facturas</a>
  </dialog>
</body>
</html>
