(() => {
  const launcher = document.getElementById('site-chat-launcher');
  const panel = document.getElementById('site-chat-panel');
  const close = document.getElementById('site-chat-close');
  const widget = panel?.querySelector('central-chat');
  const status = document.getElementById('site-chat-status');
  const message = document.getElementById('site-chat-message');
  const fallback = document.getElementById('site-chat-fallback');
  if (!launcher || !panel || !close || !widget || !status || !message || !fallback) return;

  let vendorScript, timeout, ready = false;
  function showChat() {
    ready = true;
    clearTimeout(timeout);
    widget.hidden = false;
    status.hidden = true;
  }
  function showUnavailable() {
    message.textContent = 'No pudimos cargar el chat. Podés contactarnos por WhatsApp.';
    fallback.hidden = false;
  }
  function loadChat() {
    if (ready || customElements.get('central-chat')) { showChat(); return; }
    if (vendorScript) return;
    message.textContent = 'Cargando el chat…';
    fallback.hidden = true;
    const script = document.createElement('script');
    script.src = 'https://web.central.chat/widget/core.js';
    script.async = true;
    vendorScript = script;
    timeout = setTimeout(showUnavailable, 12000);
    script.addEventListener('error', () => {
      clearTimeout(timeout);
      script.remove();
      vendorScript = undefined;
      showUnavailable();
    }, { once: true });
    script.addEventListener('load', () => {
      customElements.whenDefined('central-chat').then(showChat);
    }, { once: true });
    document.head.append(script);
  }

  const setOpen = open => {
    panel.hidden = !open;
    launcher.hidden = open;
    launcher.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('site-chat-open', open);
    if (open) {
      close.focus({ preventScroll: true });
      loadChat();
    } else launcher.focus({ preventScroll: true });
  };

  launcher.addEventListener('click', () => setOpen(true));
  close.addEventListener('click', () => setOpen(false));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) setOpen(false);
  });

  const query = new URLSearchParams(location.search);
  if (query.get('chat') === 'open') setOpen(true);
})();
